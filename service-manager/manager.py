"""Fixed Docker Compose operations, reachable only from the local nginx proxy."""
import json
import logging
import os
import re
import stat
import subprocess
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import MappingProxyType
from urllib.parse import urlsplit

import nav_config
import saved_maps

IDS = {"drive", "teleop", "joy", "mux", "nav", "localization", "bag_record"}
LOCALIZATION_ID = "localization"
NAV_ID = "nav"
WAYPOINTS_ID = "waypoints"
# The saved maps of lightnav (lightweight-nav-stack#134): data/maps under LIGHTNAV_DIR, which lightnav's compose mounts as /data/maps.
# lightnav's saved_maps_dir defaults to "maps" next to the active map (/data/map), the only setting the viewer supports.
MAPS_ID = "maps"
SAVED_MAPS_DIRECTORY_FROM_LIGHTNAV = ("data", "maps")
MAXIMUM_LISTED_SAVED_MAPS = 200
# Whole-map display of the viewer: the raw map.pcd and trajectory.csv of the active map (data/map) or of a saved map (data/maps/<name>), read only.
# The browser sends no path. The saved map name is checked with the same rule as above, and the file name must be one of these two (so there is no
# slash, no ".." and no percent sign), whatever the HTTP layer does with it. The files are streamed (map.pcd is tens of MB), never held in memory.
ACTIVE_MAP_ID = "active_map"
ACTIVE_MAP_DIRECTORY_FROM_LIGHTNAV = ("data", "map")
MAP_FILE_LIMITS = MappingProxyType({
    saved_maps.MAP_POINTS_FILE: (256 * 1024 * 1024, "application/octet-stream"),
    saved_maps.MAP_TRAJECTORY_FILE: (32 * 1024 * 1024, "text/csv; charset=utf-8"),
})
MAP_FILE_CHUNK_BYTES = 1024 * 1024
# The viewer writes robot.local.yaml (never robot.yaml) in the config directory of LIGHTNAV_DIR, which docker/compose.yaml mounts writable.
# lightnav reads robot.local.yaml after robot.yaml (/config/robot.yaml and /config/robot.local.yaml in the container). The browser never sends
# a path. Only the parameters of nav_config_items.json can be changed.
NAV_CONFIG_DIRECTORY = "config"
MAXIMUM_NAV_CONFIG_BYTES = 1024 * 1024
MAXIMUM_NAV_CONFIG_BODY_BYTES = 4096
# Waypoint files of the robot PC (lightweight-nav-stack data/waypoints: gamepad_<date>.yaml, record_waypoints and refine_waypoints output), Issue #39.
# The manager only reads them. The browser sends no path, only a file name, and the name must be a plain YAML file name of this shape (so it has
# no slash, no "..", no leading dot and no percent sign), whatever the HTTP layer does with it.
WAYPOINTS_DIRECTORY_FROM_LIGHTNAV = ("data", "waypoints")
WAYPOINTS_DIRECTORY_VARIABLE = "WAYPOINTS_DIR"
WAYPOINT_FILE_NAME_PATTERN = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}\.ya?ml")
MAXIMUM_WAYPOINT_FILE_BYTES = 1024 * 1024
MAXIMUM_LISTED_WAYPOINT_FILES = 200
# The parameter guide of lightnav (docs/guide/*.md under LIGHTNAV_DIR), read only, so the viewer can show it where there is no internet.
# Same rule as the waypoint files: the browser sends a file name only, and it must be a plain Markdown name of this shape (so it has no slash,
# no "..", no dot except the one of the extension and no percent sign), whatever the HTTP layer does with it.
GUIDE_ID = "guide"
GUIDE_DIRECTORY_FROM_LIGHTNAV = ("docs", "guide")
GUIDE_FILE_NAME_PATTERN = re.compile(r"[a-z0-9-]{1,95}\.md")
MAXIMUM_GUIDE_FILE_BYTES = 1024 * 1024
MAXIMUM_BACKUP_NAME_ATTEMPTS = 100
# Backups of robot.local.yaml (robot.local.yaml.bak-<UTC time>-viewer) are kept up to this number, the newest ones.
MAXIMUM_BACKUP_COUNT = 20
BACKUP_NAME_PATTERN = re.compile(r"^robot\.local\.yaml\.bak-\d{8}T\d{6}Z(-\d+)?-viewer$")
# Restarting nav stops the robot, so it is refused while the mission has a goal that is not finished (executing, which includes paused,
# accepted or canceling). The goal status topic of the mission action is read with rclpy inside the nav container. Its publisher is
# transient local, so a late subscriber gets the last status at once, but a mission that never ran a goal has published nothing:
# "the publisher is there and nothing came within the grace time" therefore means no goal. A publisher that cannot be found (the mission node
# is down or not discovered within the wait), a failing command and an output that is not exactly IDLE all refuse the restart.
MISSION_STATUS_TOPIC = "/lightnav/mission/follow_waypoints/_action/status"
MISSION_PUBLISHER_WAIT_SECONDS = 8
MISSION_STATUS_GRACE_SECONDS = 3
MISSION_PROBE_START_MARGIN_SECONDS = 20
MISSION_PUBLISHER_NOT_FOUND_EXIT_CODE = 3
# action_msgs/GoalStatus: 1 ACCEPTED, 2 EXECUTING, 3 CANCELING are not finished. 4 SUCCEEDED, 5 CANCELED, 6 ABORTED are.
MISSION_UNFINISHED_STATUSES = (1, 2, 3)
MISSION_PROBE_SCRIPT = """\
import sys, time
import rclpy
from action_msgs.msg import GoalStatusArray
from rclpy.qos import QoSDurabilityPolicy, QoSProfile, QoSReliabilityPolicy
TOPIC = "%(topic)s"
rclpy.init()
node = rclpy.create_node("viewer_mission_probe")
received = []
qos = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL, reliability=QoSReliabilityPolicy.RELIABLE)
node.create_subscription(GoalStatusArray, TOPIC, received.append, qos)
deadline = time.monotonic() + %(publisher_wait)s
while node.count_publishers(TOPIC) == 0:
    if time.monotonic() > deadline:
        sys.exit(%(not_found_code)s)
    rclpy.spin_once(node, timeout_sec=0.2)
grace_end = time.monotonic() + %(grace)s
while not received and time.monotonic() < grace_end:
    rclpy.spin_once(node, timeout_sec=0.2)
statuses = [entry.status for entry in received[-1].status_list] if received else []
unfinished = [status for status in statuses if status in %(unfinished)s]
print("ACTIVE " + " ".join(str(status) for status in unfinished) if unfinished else "IDLE")
"""
SAFETY_GATE_NODE_NAME = "safety_gate_node"
# The lifecycle nodes robot.launch.py drives to active (the safety gate is one of them unless LIGHTNAV_SAFETY_GATE is false).
NAV_LIFECYCLE_NODES = ("obstacle_monitor", "pose_adapter_node", "planner_node", "lightnav_mission", "controller_node", SAFETY_GATE_NODE_NAME)
NAV_LIFECYCLE_TIMEOUT_SECONDS = 5
# The browser never sends a path or an environment value. It sends one of these identifiers and the
# manager converts it here, so the file the container reads is always one of the fixed ones below.
# The files are mounted into the lightnav container by its compose.yaml (and compose.override.yaml on the robot PC).
LOCALIZATION_MODES = ("mapping", "localization")
LOCALIZATION_PARAMS_FILES = MappingProxyType({
    "robot": "/config/robot.yaml",  # outdoor, with GNSS
    "outdoor_nognss": "/config/localization_outdoor_nognss.yaml",  # outdoor, without GNSS
    "indoor": "/config/localization_indoor.yaml",  # indoor
})
LOCALIZATION_MODE_VARIABLE = "LIGHTNAV_LOCALIZATION_MODE"
LOCALIZATION_PARAMS_VARIABLE = "LIGHTNAV_LOCALIZATION_PARAMS"
MODE_ARGUMENT_PREFIX = "mode:="
PARAMS_ARGUMENT_PREFIX = "params_file:="
MAXIMUM_REQUEST_BODY_BYTES = 256
# Saving a map with loop closures (lightnav `~/save_map`) takes minutes: about 3 minutes for a 37-minute run on a Mac, and the robot PC
# may be slower. nginx cuts a request after 180 s, so the save runs in a background thread and the browser reads its result from GET /services.
SAVE_MAP_SERVICE_NAME = "/localization_node/save_map"
SAVE_MAP_SERVICE_TYPE = "std_srvs/srv/Trigger"
# The same save with a name or overwrite (lightnav_msgs/srv/SaveMap). The viewer always sends the options; a request without a body keeps the Trigger.
SAVE_MAP_WITH_OPTIONS_SERVICE_NAME = "/localization_node/save_map_with_options"
SAVE_MAP_WITH_OPTIONS_SERVICE_TYPE = "lightnav_msgs/srv/SaveMap"
# "Use this map" (lightnav_msgs/srv/UseMap): copies a saved map into data/map and reloads it. Localization mode only.
USE_MAP_SERVICE_NAME = "/localization_node/use_map"
USE_MAP_SERVICE_TYPE = "lightnav_msgs/srv/UseMap"
# The request waits for the answer, so the whole call (service wait + this + margin) ends before nginx cuts it at 180 s.
USE_MAP_TIMEOUT_SECONDS = 120
# Upper limit of the wait for the response. When it is exceeded the call is killed inside the container, but the node may keep saving.
SAVE_MAP_TIMEOUT_SECONDS = 900
# `ros2 service call` waits for a service that does not exist forever (a node that failed to configure, an old image), so the call is only
# made after the service was seen within this time. Without it the stop would be refused for the whole SAVE_MAP_TIMEOUT_SECONDS.
SAVE_MAP_SERVICE_WAIT_SECONDS = 10
# The outer subprocess timeout is longer than the limits inside the container, so the inner ones fire first and their exit codes tell why.
SAVE_MAP_OUTER_MARGIN_SECONDS = 30
# Exit codes of the script that runs in the container. They are the script's own, so an exit of `docker compose exec` itself
# (for example 137 when the container is killed from outside) is never taken for a time-out.
SERVICE_NOT_FOUND_EXIT_CODE = 3
RESPONSE_TIMED_OUT_EXIT_CODE = 124
LOOP_CLOSURES_PATTERN = re.compile(r"loop closures: (off|\d+)")
# Fixed list of recorded topics (Issue #12). Only topics whose message types exist in the drivers image:
# lightnav_msgs (status topics) and velodyne_msgs (/velodyne_packets) are not in it.
# A topic that nobody publishes yet is recorded from the moment it appears (ros2 bag record discovery).
TOPICS = (
    "/tf", "/tf_static",
    # tsukuchalle_drivers publishes /wheel/odom (there is no /odom) and the raw motor feedback (/wheel/motor_states).
    # /joint_states comes from tsukuchalle_description.
    "/wheel/odom", "/wheel/motor_states", "/joint_states",
    "/joy", "/cmd_vel", "/cmd_vel_teleop", "/cmd_vel_mux",
    "/velodyne_points",
    # datagnss-ma10p-ros2: the receiver's own solution, raw NMEA, and the RTKLIB solution.
    "/fix", "/fix_all", "/nmea", "/rtk/fix", "/rtk/fix_all",
    # spresense-imu-ros2.
    "/imu/data_raw", "/imu/data", "/imu/odom", "/imu/localization/odom", "/imu/stationary", "/imu/temperature",
    "/diagnostics", "/system/low_battery",
    # lightweight-nav-stack (standard message types only).
    "/lightnav/localization/odom", "/lightnav/localization/map_cloud", "/lightnav/localization/path",
    "/lightnav/pose", "/lightnav/local_grid",
)
ACTION_LOCK = threading.Lock()
STATUS_LOCK = threading.Lock()


class InvalidRequestError(ValueError):
    """The request is malformed or asks for a value outside the allowlist (HTTP 400)."""


class ConflictError(ValueError):
    """The request is valid but the current state does not allow it (HTTP 409)."""


class NotFoundError(ConflictError):
    """The named file does not exist (HTTP 404 where the API says so). It is a ConflictError, so a handler that does not tell it apart answers 409."""


class ServiceCallError(Exception):
    """A ROS service inside the container could not be called or did not answer (HTTP 502)."""

    def __init__(self, message, *, is_timeout=False):
        super().__init__(message)
        self.is_timeout = is_timeout


def service_probe_script(service_name, service_type):
    """Python that exits 0 when the service is seen within SAVE_MAP_SERVICE_WAIT_SECONDS, SERVICE_NOT_FOUND_EXIT_CODE otherwise.

    It looks for the service with its own type: a client of another type does not find it.
    """
    package, _, type_name = service_type.split("/")
    return (
        f"import sys, rclpy; from {package}.srv import {type_name}; rclpy.init(); node = rclpy.create_node(\"viewer_service_probe\"); "
        f"client = node.create_client({type_name}, \"{service_name}\"); "
        f"sys.exit(0 if client.wait_for_service(timeout_sec={SAVE_MAP_SERVICE_WAIT_SECONDS}) else {SERVICE_NOT_FOUND_EXIT_CODE})"
    )


@dataclass(frozen=True)
class LocalizationSelection:
    mode: str
    params: str


@dataclass(frozen=True)
class SaveMapState:
    state: str = "idle"  # idle / running / succeeded / failed
    message: str | None = None
    # "off" when the node did not close loops, the number of closures as text, None when the message does not say.
    loop_closures: str | None = None
    is_timeout: bool = False
    # Where lightnav says the map is (save_map_with_options only). None when it did not say.
    saved_directory: str | None = None
    started_at: float | None = None
    finished_at: float | None = None
    # StartedAt of the container the call was made to. A result of another (restarted) container does not count.
    container_started_at: str | None = None


@dataclass(frozen=True)
class SaveMapResult:
    is_success: bool
    message: str
    loop_closures: str | None = None
    is_timeout: bool = False
    saved_directory: str | None = None


@dataclass(frozen=True)
class SaveMapOptions:
    """The request of save_map_with_options. An empty name saves under the time (map-YYYYMMDD-HHMM); a name and overwrite never go together."""
    name: str
    should_overwrite: bool

    def __post_init__(self):
        if not isinstance(self.should_overwrite, bool):
            raise InvalidRequestError("overwrite must be true or false")
        if self.name != "" and not saved_maps.is_valid_saved_map_name(self.name):
            raise InvalidRequestError("name must be 1 to 64 letters, digits, '-' or '_'")
        if self.name != "" and self.should_overwrite:
            raise InvalidRequestError("name must be empty when overwrite is true")

    def to_request(self):
        """The request as `ros2 service call` reads it. The name is quoted so that 123 or yes stays a string (it was checked above)."""
        return f"{{name: '{self.name}', overwrite: {'true' if self.should_overwrite else 'false'}}}"


def parse_save_map_options(body):
    """Validate the optional body of POST /services/localization/save_map: exactly `{"name": string, "overwrite": true | false}`."""
    data = parse_json_object(body)
    if set(data) != {"name", "overwrite"} or not isinstance(data["name"], str):
        raise InvalidRequestError("body must have exactly name (a string) and overwrite (true or false)")
    return SaveMapOptions(name=data["name"], should_overwrite=data["overwrite"])


def parse_use_map_request(body):
    """Validate the body of POST /services/localization/use_map: exactly `{"name": string}` with a saved map name."""
    data = parse_json_object(body)
    if set(data) != {"name"} or not saved_maps.is_valid_saved_map_name(data["name"]):
        raise InvalidRequestError("body must have exactly name (1 to 64 letters, digits, '-' or '_')")
    return data["name"]


def parse_json_object(body):
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        raise InvalidRequestError("body must be a JSON object") from None
    if not isinstance(data, dict):
        raise InvalidRequestError("body must be a JSON object")
    return data


def parse_save_map_output(output):
    """Read the response `ros2 service call` prints for save_map (Trigger) or save_map_with_options (SaveMap, with saved_directory)."""
    response = saved_maps.parse_service_response(output)
    if response is None:
        return SaveMapResult(is_success=False, message="unexpected response from save_map")
    loop_closures_match = LOOP_CLOSURES_PATTERN.search(response.message)
    loop_closures = loop_closures_match.group(1) if loop_closures_match else None
    return SaveMapResult(
        is_success=response.is_success, message=response.message, loop_closures=loop_closures,
        saved_directory=response.fields.get("saved_directory") or None,
    )


class SaveMapJob:
    """The state of the one save_map call. Every change replaces the whole state under the lock."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.current = SaveMapState()
        # Counts the calls and the resets. A call that outlives its container (stopped from outside) must not write into a newer state.
        self.generation = 0

    def try_begin(self, container_started_at=None):
        """Return the generation of the new call, or None when a call is already running."""
        with self.lock:
            if self.current.state == "running":
                return None
            self.generation += 1
            self.current = SaveMapState(state="running", started_at=self.clock(), container_started_at=container_started_at)
            return self.generation

    def finish(self, generation, result):
        with self.lock:
            if generation != self.generation:
                return
            self.current = SaveMapState(
                state="succeeded" if result.is_success else "failed", message=result.message,
                loop_closures=result.loop_closures, is_timeout=result.is_timeout, saved_directory=result.saved_directory,
                started_at=self.current.started_at, finished_at=self.clock(),
                container_started_at=self.current.container_started_at,
            )

    def reset(self):
        with self.lock:
            self.generation += 1
            self.current = SaveMapState()

    def forget_other_container(self, container_started_at):
        """Drop the state of a container that was restarted from outside (for example `docker compose up` in a terminal)."""
        with self.lock:
            recorded = self.current.container_started_at
            if recorded is None or recorded == container_started_at:
                return
            self.generation += 1
            self.current = SaveMapState()

    def is_running(self):
        with self.lock:
            return self.current.state == "running"

    def snapshot(self):
        with self.lock:
            current = self.current
        elapsed_seconds = None
        if current.started_at is not None:
            elapsed_seconds = int((current.finished_at if current.finished_at is not None else self.clock()) - current.started_at)
        return {
            "state": current.state, "message": current.message, "loop_closures": current.loop_closures,
            "timed_out": current.is_timeout, "elapsed_seconds": elapsed_seconds, "saved_directory": current.saved_directory,
        }


def parse_stop_options(body):
    """Validate the optional body of POST /services/localization/stop: `{"without_loop_closure": true | false}` only."""
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        raise InvalidRequestError("body must be a JSON object") from None
    if not isinstance(data, dict) or set(data) != {"without_loop_closure"} or not isinstance(data["without_loop_closure"], bool):
        raise InvalidRequestError("body must have exactly without_loop_closure (true or false)")
    return data["without_loop_closure"]


def parse_localization_selection(body):
    """Validate the body of POST /services/localization/start. Only identifiers are accepted."""
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        raise InvalidRequestError("body must be a JSON object") from None
    if not isinstance(data, dict) or set(data) != {"mode", "params"}:
        raise InvalidRequestError("body must have exactly mode and params")
    mode, params = data["mode"], data["params"]
    if not isinstance(mode, str) or mode not in LOCALIZATION_MODES:
        raise InvalidRequestError("unknown mode")
    if not isinstance(params, str) or params not in LOCALIZATION_PARAMS_FILES:
        raise InvalidRequestError("unknown params")
    return LocalizationSelection(mode=mode, params=params)


def read_running_selection(container_command):
    """Read the mode and params identifiers back from the arguments the container was started with.

    A value that is not in the allowlist (for example a hand-written file) becomes None.
    """
    mode = None
    params = None
    files_to_identifiers = {file: identifier for identifier, file in LOCALIZATION_PARAMS_FILES.items()}
    for argument in container_command:
        if argument.startswith(MODE_ARGUMENT_PREFIX):
            value = argument[len(MODE_ARGUMENT_PREFIX):]
            mode = value if value in LOCALIZATION_MODES else None
        elif argument.startswith(PARAMS_ARGUMENT_PREFIX):
            params = files_to_identifiers.get(argument[len(PARAMS_ARGUMENT_PREFIX):])
    return mode, params


def load_config(path):
    data = json.loads(Path(path).read_text())
    if not isinstance(data, dict) or set(data) != IDS:
        raise ValueError("invalid service ids")
    expected = {
        "drive": ("DRIVERS_DIR", "drive"), "teleop": ("DRIVERS_DIR", "teleop"),
        "joy": ("DRIVERS_DIR", "joy"), "mux": ("DRIVERS_DIR", "mux"),
        "nav": ("LIGHTNAV_DIR", "nav"), "localization": ("LIGHTNAV_DIR", "localization"),
        "bag_record": ("DRIVERS_DIR", "drive"),
    }
    for key, item in data.items():
        if not isinstance(item, dict) or set(item) - {"project", "service", "bag"} or (item.get("project"), item.get("service")) != expected[key]:
            raise ValueError("invalid service definition")
        if item.get("bag", False) is not (key == "bag_record"):
            raise ValueError("invalid service options")
    return data


def run(arguments, *, environment=None, timeout=75, input_text=None):
    extra = {} if input_text is None else {"input": input_text}
    return subprocess.run(arguments, env=environment, timeout=timeout, check=True, capture_output=True, text=True, **extra)


def read_plain_text_file(directory, name, maximum_bytes):
    """Read a UTF-8 file of a directory. The name must already be checked against a pattern without a slash. Nothing is created or changed."""
    try:
        # O_NOFOLLOW: a link is never followed out of the directory. O_NONBLOCK: opening a named pipe must not wait for a writer.
        descriptor = os.open(directory / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        raise NotFoundError(f"{name} was not found") from None
    except OSError:
        raise ConflictError(f"{name} cannot be opened") from None
    try:
        # Checked on the descriptor before it is read: a directory cannot be wrapped into a file object, and a pipe would block the read.
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise ConflictError(f"{name} is not a regular file")
        with os.fdopen(descriptor, "rb") as file:
            descriptor = None
            data = file.read(maximum_bytes + 1)
    finally:
        if descriptor is not None:
            os.close(descriptor)
    if len(data) > maximum_bytes:
        raise ConflictError(f"{name} is too large")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ConflictError(f"{name} is not UTF-8") from None
    return {"name": name, "size_bytes": len(data), "text": text}


class Manager:
    def __init__(self, config, environ):
        self.config = config
        self.environ = environ
        self.save_map_job = SaveMapJob()
        # Held (non-blocking) while a use_map call runs. The call can take minutes, so ACTION_LOCK is held only for the checks at its start;
        # this marker keeps localization from being started or stopped, and a second use_map from running, until the call ends.
        self.use_map_running = threading.Lock()
        self.nav_config_items = nav_config.load_items()
        for name in ("DRIVERS_DIR", "LIGHTNAV_DIR", "BAGS_DIR"):
            value = environ.get(name, "")
            if not value or not os.path.isabs(value) or not os.path.isdir(value):
                raise ValueError(f"{name} must be an existing absolute directory")
        # Not checked for existence: a robot whose gamepad_waypoints has never run has no such directory yet, and the manager must still start.
        waypoints_directory = environ.get(WAYPOINTS_DIRECTORY_VARIABLE) or str(Path(environ["LIGHTNAV_DIR"], *WAYPOINTS_DIRECTORY_FROM_LIGHTNAV))
        if not os.path.isabs(waypoints_directory):
            raise ValueError(f"{WAYPOINTS_DIRECTORY_VARIABLE} must be an absolute path")
        self.waypoints_directory = Path(waypoints_directory)
        # Not checked for existence either: a robot PC whose lightnav has no docs/guide yet answers 404, and the manager must still start.
        self.guide_directory = Path(environ["LIGHTNAV_DIR"], *GUIDE_DIRECTORY_FROM_LIGHTNAV)
        self.saved_maps_directory = Path(environ["LIGHTNAV_DIR"], *SAVED_MAPS_DIRECTORY_FROM_LIGHTNAV)
        self.active_map_directory = Path(environ["LIGHTNAV_DIR"], *ACTIVE_MAP_DIRECTORY_FROM_LIGHTNAV)

    def compose(self, item):
        path = self.environ[item["project"]]
        return ["docker", "compose", "--project-directory", path]

    def environment(self, selection=None):
        # Do not let the manager's environment override the project's .env.
        result = {name: value for name, value in self.environ.items() if name in ("PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG")}
        if selection is not None:
            result[LOCALIZATION_MODE_VARIABLE] = selection.mode
            result[LOCALIZATION_PARAMS_VARIABLE] = LOCALIZATION_PARAMS_FILES[selection.params]
        return result

    def action(self, key, action, selection=None, *, without_loop_closure=False):
        item = self.config[key]
        if key == LOCALIZATION_ID and self.use_map_running.locked():
            raise ConflictError("a saved map is being loaded (use_map): wait for it to finish")
        if (selection is not None) != (key == LOCALIZATION_ID and action == "start"):
            raise InvalidRequestError("selection is required for localization start only")
        # "up -d" on a running container would recreate it with the new settings, which stops a mapping run without asking.
        if selection is not None and self.status(key)["running"]:
            raise ConflictError("stop localization first")
        if key == LOCALIZATION_ID and action == "stop":
            self.require_map_saved_before_stop(without_loop_closure)
        elif without_loop_closure:
            raise InvalidRequestError("without_loop_closure is for localization stop only")
        environment = self.environment(selection)
        if item.get("bag"):
            containers = run(["docker", "ps", "-a", "--filter", "name=^/bag-rec$", "--format", "{{.State}}"] ).stdout.splitlines()
            if containers and containers[0] == "running":
                if action == "start":
                    raise ValueError("bag recording is already running")
                run(["docker", "kill", "--signal", "SIGINT", "bag-rec"])
                run(["docker", "wait", "bag-rec"], timeout=120)
            if containers:
                run(["docker", "rm", "bag-rec"])
            if action == "start":
                stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
                run(self.compose(item) + ["run", "-d", "--no-deps", "--name", "bag-rec", "-v", self.environ["BAGS_DIR"] + ":/bags", item["service"], "ros2", "bag", "record", "-o", "/bags/" + stamp, *TOPICS], environment=environment)
        else:
            arguments = ["up", "-d", "--no-deps", item["service"]] if action == "start" else ["stop", item["service"]]
            run(self.compose(item) + arguments, environment=environment)
        if key == LOCALIZATION_ID:
            # The container is new after a start and gone after a stop, so a result of the old one no longer applies.
            self.save_map_job.reset()

    def require_map_saved_before_stop(self, without_loop_closure):
        """A mapping localization stops only after a successful save_map (user decision 2026-12-02).

        Stopping alone saves a map without loop closures, and stopping in the middle of the loop closure leaves the map of the previous stage.
        After a failed save_map, `without_loop_closure` is the explicit way to stop anyway.
        """
        if self.save_map_job.is_running():
            raise ConflictError("the map is being saved")
        status = self.status(LOCALIZATION_ID)
        if not status["running"] or status["mode"] != "mapping":
            return
        state = self.save_map_job.snapshot()["state"]
        if state == "succeeded":
            return
        if state == "failed":
            if without_loop_closure:
                return
            raise ConflictError("the last save_map failed: save the map again, or stop with without_loop_closure")
        if without_loop_closure:
            raise ConflictError("without_loop_closure is accepted only after a failed save_map")
        raise ConflictError("save the map first: save_map has not succeeded")

    def start_save_map(self, options=None):
        """Start the save in a background thread and return the thread. The result is read from status().

        Without options `~/save_map` (Trigger) is called, with options `~/save_map_with_options`.
        """
        item = self.config[LOCALIZATION_ID]
        status = self.status(LOCALIZATION_ID)
        if not status["running"]:
            raise ConflictError("localization is not running")
        if status["mode"] != "mapping":
            raise ConflictError("localization is not in mapping mode")
        # lightnav refuses a taken name as well, but only after the call: refusing it here keeps the failure out of the stop flow,
        # whose answer to a failed save is "stop without loop closures".
        if options is not None and options.name and os.path.lexists(self.saved_maps_directory / options.name):
            raise ConflictError(f"a saved map named {options.name} already exists: choose another name")
        generation = self.save_map_job.try_begin(status["started_at"])
        if generation is None:
            raise ConflictError("the map is already being saved")
        thread = threading.Thread(target=self.run_save_map, args=(item, generation, options), daemon=True)
        thread.start()
        return thread

    def run_save_map(self, item, generation, options=None):
        try:
            result = self.call_save_map(item, options)
        except Exception:  # The state must not stay "running" whatever went wrong.
            logging.exception("save_map crashed")
            result = SaveMapResult(is_success=False, message="save_map could not be called")
        self.save_map_job.finish(generation, result)
        logging.info("save_map %s", "success" if result.is_success else "failed")

    def call_save_map(self, item, options=None):
        if options is None:
            service_name, service_type, request = SAVE_MAP_SERVICE_NAME, SAVE_MAP_SERVICE_TYPE, "{}"
        else:
            service_name, service_type, request = SAVE_MAP_WITH_OPTIONS_SERVICE_NAME, SAVE_MAP_WITH_OPTIONS_SERVICE_TYPE, options.to_request()
        try:
            output = self.call_service_in_container(item, service_name, service_type, request, SAVE_MAP_TIMEOUT_SECONDS)
        except ServiceCallError as error:
            return SaveMapResult(is_success=False, message=str(error), is_timeout=error.is_timeout)
        return parse_save_map_output(output)

    def call_service_in_container(self, item, service_name, service_type, request, timeout_seconds):
        """Call a ROS service inside the container of `item` and return what `ros2 service call` printed. Raises ServiceCallError.

        `request` is put into the command as it is: it must be built from checked values only.
        """
        # `docker compose exec` skips the ENTRYPOINT, so `bash -lc` loads the ROS setup (the same way as lightnav's deploy.sh).
        # `timeout` inside the container: killing only the docker client would leave `ros2 service call` waiting for the service forever.
        # `timeout -s KILL` exits with 124 or 137 depending on the version, so both become the script's own 124.
        command = "; ".join([
            f"python3 -c '{service_probe_script(service_name, service_type)}' || exit $?",
            f'timeout -s KILL {timeout_seconds} ros2 service call {service_name} {service_type} "{request}"',
            "code=$?",
            f"if [ $code -eq 124 ] || [ $code -eq 137 ]; then exit {RESPONSE_TIMED_OUT_EXIT_CODE}; fi",
            "exit $code",
        ])
        arguments = self.compose(item) + ["exec", "-T", item["service"], "bash", "-lc", command]
        label = service_name.rsplit("/", 1)[-1]
        timeout_message = f"no response within {timeout_seconds} s (the node may still be working on {label})"
        try:
            completed = run(arguments, environment=self.environment(),
                            timeout=SAVE_MAP_SERVICE_WAIT_SECONDS + timeout_seconds + SAVE_MAP_OUTER_MARGIN_SECONDS)
        except subprocess.TimeoutExpired:
            raise ServiceCallError(timeout_message, is_timeout=True) from None
        except subprocess.CalledProcessError as error:
            logging.error("%s call exited with %s: %s", label, error.returncode, error.stderr)
            if error.returncode == RESPONSE_TIMED_OUT_EXIT_CODE:
                raise ServiceCallError(timeout_message, is_timeout=True) from None
            if error.returncode == SERVICE_NOT_FOUND_EXIT_CODE:
                raise ServiceCallError(f"{label} service not found within {SAVE_MAP_SERVICE_WAIT_SECONDS} s (the node may not be running)") from None
            raise ServiceCallError(f"{label} call failed (exit code {error.returncode})") from None
        return completed.stdout

    def list_saved_maps(self):
        """The saved maps in data/maps, newest first. Nothing is created or changed."""
        try:
            maps = saved_maps.scan_saved_maps(self.saved_maps_directory)
        except FileNotFoundError:
            raise ConflictError("the saved maps directory (data/maps) was not found") from None
        except OSError:
            raise ConflictError("the saved maps directory (data/maps) cannot be read") from None
        return {"maps": maps[:MAXIMUM_LISTED_SAVED_MAPS]}

    def use_map(self, name):
        """Make the saved map `name` the active map (lightnav `~/use_map`): only while localization runs in localization mode.

        Call without ACTION_LOCK held. The lock is taken only for the checks; the call itself (up to minutes) runs outside it under
        `use_map_running`, which refuses a localization start or stop and another use_map meanwhile (the same idea as save_map).
        """
        with ACTION_LOCK:
            self.begin_use_map(name)
        try:
            return self.call_use_map(name)
        finally:
            self.use_map_running.release()

    def begin_use_map(self, name):
        """Check that use_map is allowed now and mark it running. Call with ACTION_LOCK held."""
        if not saved_maps.is_valid_saved_map_name(name):
            raise InvalidRequestError("invalid map name")
        status = self.status(LOCALIZATION_ID)
        if not status["running"]:
            raise ConflictError("localization is not running: start it in localization mode first")
        if status["mode"] == "mapping":
            raise ConflictError("use_map is refused while mapping: stop mapping and start localization mode")
        if status["mode"] != "localization":
            raise ConflictError("localization is not running in localization mode")
        if not self.use_map_running.acquire(blocking=False):
            raise ConflictError("another saved map is being loaded (use_map): wait for it to finish")

    def call_use_map(self, name):
        output = self.call_service_in_container(
            self.config[LOCALIZATION_ID], USE_MAP_SERVICE_NAME, USE_MAP_SERVICE_TYPE, f"{{name: '{name}'}}", USE_MAP_TIMEOUT_SECONDS)
        response = saved_maps.parse_service_response(output)
        if response is None:
            raise ServiceCallError("unexpected response from use_map")
        if not response.is_success:
            raise ConflictError(response.message)
        logging.info("use_map %s: %s", name, response.message)
        return {"ok": True, "message": response.message, "replaced_directory": response.fields.get("replaced_directory", "")}

    def nav_config_path(self, file_name):
        return Path(self.environ["LIGHTNAV_DIR"]) / NAV_CONFIG_DIRECTORY / file_name

    def read_regular_file(self, path, *, is_required):
        """Return (bytes, stat result), or (None, None) for a missing optional file. A symbolic link and anything but a regular file are refused."""
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        except FileNotFoundError:
            if is_required:
                raise ConflictError(f"{path.name} was not found") from None
            return None, None
        except OSError:
            raise ConflictError(f"{path.name} cannot be opened") from None
        with os.fdopen(descriptor, "rb") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAXIMUM_NAV_CONFIG_BYTES:
                raise ConflictError(f"{path.name} is not a regular file of a usual size")
            return file.read(), info

    @staticmethod
    def decode_nav_config(data, name):
        if data is None:
            return None
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError:
            raise ConflictError(f"{name} is not UTF-8") from None

    def read_nav_config_files(self):
        """Return (robot.yaml bytes, robot.yaml stat, robot.local.yaml bytes or None)."""
        base_data, base_info = self.read_regular_file(self.nav_config_path(nav_config.BASE_FILE), is_required=True)
        overlay_data, _ = self.read_regular_file(self.nav_config_path(nav_config.OVERLAY_FILE), is_required=False)
        return base_data, base_info, overlay_data

    def read_nav_config(self):
        """The values in effect for the allowlist (robot.local.yaml over robot.yaml) with where each comes from, and the hash a save has to quote."""
        base_data, _, overlay_data = self.read_nav_config_files()
        values, sources, unreadable = nav_config.read_values(
            self.decode_nav_config(base_data, nav_config.BASE_FILE), self.decode_nav_config(overlay_data, nav_config.OVERLAY_FILE), self.nav_config_items)
        return {
            "sha256": nav_config.combined_sha256(base_data, overlay_data), "values": values, "sources": sources, "unreadable": unreadable,
            "writable": self.is_nav_overlay_writable(),
        }

    def is_nav_overlay_writable(self):
        path = self.nav_config_path(nav_config.OVERLAY_FILE)
        directory_ok = os.access(path.parent, os.W_OK)
        return directory_ok and (os.access(path, os.W_OK) if path.exists() else True)

    def list_waypoint_files(self):
        """The plain YAML files in the waypoints directory, newest name first (gamepad_<date>.yaml sorts by date). Nothing is created or changed."""
        try:
            with os.scandir(self.waypoints_directory) as entries:
                candidates = [entry for entry in entries if WAYPOINT_FILE_NAME_PATTERN.fullmatch(entry.name)]
                files = []
                for entry in candidates:
                    info = entry.stat(follow_symlinks=False)
                    if stat.S_ISREG(info.st_mode):
                        modified_at = datetime.fromtimestamp(info.st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                        files.append({"name": entry.name, "size_bytes": info.st_size, "modified_at": modified_at})
        except FileNotFoundError:
            raise ConflictError("the waypoints directory was not found") from None
        except OSError:
            raise ConflictError("the waypoints directory cannot be read") from None
        files.sort(key=lambda file: file["name"], reverse=True)
        return {"files": files[:MAXIMUM_LISTED_WAYPOINT_FILES]}

    def open_map_file(self, saved_map_name, file_name):
        """Open map.pcd or trajectory.csv of the active map (saved_map_name None) or of one saved map, for streaming. Returns (file, size, content type).

        The caller must close the file. A symbolic link (the file, or the directory of a saved map), a directory, a pipe and a large file are refused.
        The directory is opened first and the file is opened relative to that descriptor, so a directory swapped for a link in between is not followed.
        Nothing is created or changed.
        """
        if file_name not in MAP_FILE_LIMITS:
            raise InvalidRequestError("invalid file name")
        maximum_bytes, content_type = MAP_FILE_LIMITS[file_name]
        directory_flags = os.O_RDONLY | os.O_DIRECTORY
        if saved_map_name is None:
            directory = self.active_map_directory
        else:
            if not saved_maps.is_valid_saved_map_name(saved_map_name):
                raise InvalidRequestError("invalid map name")
            directory = self.saved_maps_directory / saved_map_name
            # Like the list of saved maps, which does not show a link: a saved map that is a link is treated as missing.
            directory_flags |= os.O_NOFOLLOW
        try:
            directory_descriptor = os.open(directory, directory_flags)
        except OSError:
            raise NotFoundError("the map directory was not found") from None
        try:
            # O_NOFOLLOW: a link is never followed out of the directory. O_NONBLOCK: opening a named pipe must not wait for a writer.
            descriptor = os.open(file_name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_descriptor)
        except FileNotFoundError:
            raise NotFoundError(f"{file_name} was not found") from None
        except OSError:
            raise ConflictError(f"{file_name} cannot be opened") from None
        finally:
            os.close(directory_descriptor)
        try:
            information = os.fstat(descriptor)
            if not stat.S_ISREG(information.st_mode):
                raise ConflictError(f"{file_name} is not a regular file")
            if information.st_size > maximum_bytes:
                raise ConflictError(f"{file_name} is too large")
            file = os.fdopen(descriptor, "rb")
        except BaseException:
            os.close(descriptor)
            raise
        return file, information.st_size, content_type

    def read_waypoint_file(self, name):
        """The text of one file in the waypoints directory. A symbolic link (even one that stays inside), a directory, a pipe and a large file are refused."""
        if not isinstance(name, str) or WAYPOINT_FILE_NAME_PATTERN.fullmatch(name) is None:
            raise InvalidRequestError("invalid file name")
        return read_plain_text_file(self.waypoints_directory, name, MAXIMUM_WAYPOINT_FILE_BYTES)

    def read_guide_file(self, name):
        """The text of one Markdown file in lightnav's docs/guide. The same refusals as read_waypoint_file; a missing file raises NotFoundError."""
        if not isinstance(name, str) or GUIDE_FILE_NAME_PATTERN.fullmatch(name) is None:
            raise InvalidRequestError("invalid file name")
        return read_plain_text_file(self.guide_directory, name, MAXIMUM_GUIDE_FILE_BYTES)

    def save_nav_config(self, body):
        """Write the allowlisted parameters into robot.local.yaml (created when missing), after copying it. robot.yaml is only read. Call with ACTION_LOCK held."""
        request = nav_config.parse_save_request(body, self.nav_config_items)
        base_data, base_info, overlay_data = self.read_nav_config_files()
        if nav_config.combined_sha256(base_data, overlay_data) != request.base_sha256:
            raise ConflictError("robot.yaml or robot.local.yaml changed after it was read: read it again")
        overlay_text = self.decode_nav_config(overlay_data, nav_config.OVERLAY_FILE)
        new_text, applied = nav_config.apply_changes(
            self.decode_nav_config(base_data, nav_config.BASE_FILE), overlay_text, request.changes, self.nav_config_items)
        if not applied:
            raise InvalidRequestError("no changes")
        if not self.is_nav_overlay_writable():
            raise ConflictError("robot.local.yaml cannot be written: the config directory is mounted read-only for the service manager")
        path = self.nav_config_path(nav_config.OVERLAY_FILE)
        backup_name = None
        if overlay_data is not None:
            backup_name = self.write_backup(path, overlay_data, base_info)
        new_data = new_text.encode("utf-8")
        if overlay_data is None:
            self.create_overlay(path, new_data, base_info)
        else:
            # In place (the same inode) and with the owner kept: lightnav's container mounts this file.
            self.overwrite_in_place(path, new_data)
        if self.read_regular_file(path, is_required=True)[0] != new_data:
            if overlay_data is None:
                path.unlink()
            else:
                self.overwrite_in_place(path, overlay_data)
            raise OSError("robot.local.yaml did not read back as written; the original was restored")
        if backup_name is not None:
            self.prune_backups(path.parent)
        logging.info("nav config saved: %s", ", ".join(f"{change.item.node}.{change.item.name}" for change in applied))
        return {
            "ok": True, "backup": backup_name, "sha256": nav_config.combined_sha256(base_data, new_data),
            "diff": nav_config.make_diff(overlay_text or "", new_text), "is_created": overlay_data is None,
            "changes": [
                {"node": change.item.node, "name": change.item.name, "before": change.before, "before_source": change.before_source, "after": change.after}
                for change in applied
            ],
        }

    @staticmethod
    def create_overlay(path, data, base_info):
        """Create robot.local.yaml with the owner and mode of robot.yaml (lightnav's container reads it as that user)."""
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, stat.S_IMODE(base_info.st_mode))
        with os.fdopen(descriptor, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
            try:
                os.fchown(file.fileno(), base_info.st_uid, base_info.st_gid)
                os.fchmod(file.fileno(), stat.S_IMODE(base_info.st_mode))
            except OSError:
                logging.warning("could not copy the owner of robot.yaml to robot.local.yaml")

    @staticmethod
    def write_backup(path, data, info):
        """Copy robot.local.yaml next to it as robot.local.yaml.bak-<UTC time>-viewer (a number is added within a second). Return the name."""
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        for attempt in range(1, MAXIMUM_BACKUP_NAME_ATTEMPTS + 1):
            name = f"{nav_config.OVERLAY_FILE}.bak-{stamp}{'' if attempt == 1 else f'-{attempt}'}-viewer"
            try:
                descriptor = os.open(path.with_name(name), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, stat.S_IMODE(info.st_mode))
            except FileExistsError:
                continue
            with os.fdopen(descriptor, "wb") as file:
                file.write(data)
                file.flush()
                os.fsync(file.fileno())
                try:
                    os.fchown(file.fileno(), info.st_uid, info.st_gid)
                    os.fchmod(file.fileno(), stat.S_IMODE(info.st_mode))
                except OSError:
                    logging.warning("could not copy the owner of robot.yaml to a backup")
            return name
        raise OSError("no free name for the backup of robot.local.yaml")

    @staticmethod
    def prune_backups(directory, maximum_count=None):
        """Keep the newest backups (by modification time) and delete the older ones. Only regular files with the backup name pattern."""
        maximum_count = MAXIMUM_BACKUP_COUNT if maximum_count is None else maximum_count
        backups = []
        for path in directory.iterdir():
            if BACKUP_NAME_PATTERN.match(path.name) and path.is_file() and not path.is_symlink():
                backups.append((path.stat().st_mtime_ns, path.name, path))
        for _, _, path in sorted(backups)[:max(0, len(backups) - maximum_count)]:
            try:
                path.unlink()
            except OSError:
                logging.warning("could not delete the old backup %s", path.name)

    @staticmethod
    def overwrite_in_place(path, data):
        descriptor = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
        with os.fdopen(descriptor, "r+b") as file:
            file.write(data)
            file.truncate(len(data))
            file.flush()
            os.fsync(file.fileno())

    def exec_in_nav(self, command, timeout, input_text=None):
        """Run a bash command inside the nav container (`docker compose exec` skips the ENTRYPOINT, so `bash -lc` loads the ROS setup)."""
        item = self.config[NAV_ID]
        return run(self.compose(item) + ["exec", "-T", item["service"], "bash", "-lc", command], environment=self.environment(), timeout=timeout, input_text=input_text)

    @staticmethod
    def mission_probe_script(publisher_wait=MISSION_PUBLISHER_WAIT_SECONDS, grace=MISSION_STATUS_GRACE_SECONDS):
        return MISSION_PROBE_SCRIPT % {
            "topic": MISSION_STATUS_TOPIC, "publisher_wait": publisher_wait, "grace": grace,
            "not_found_code": MISSION_PUBLISHER_NOT_FOUND_EXIT_CODE, "unfinished": MISSION_UNFINISHED_STATUSES,
        }

    def require_no_mission_running(self):
        """Pass only when the mission has no unfinished goal. Anything that cannot be checked refuses (409): nav is not restarted."""
        cannot_check = ConflictError("could not check whether a mission is running: nav was not restarted")
        try:
            completed = self.exec_in_nav(
                "python3 -", MISSION_PUBLISHER_WAIT_SECONDS + MISSION_STATUS_GRACE_SECONDS + MISSION_PROBE_START_MARGIN_SECONDS,
                input_text=self.mission_probe_script(),
            )
        except subprocess.CalledProcessError as error:
            logging.error("mission state check exited with %s: %s", error.returncode, error.stderr)
            raise cannot_check from None
        except (subprocess.TimeoutExpired, OSError):
            raise cannot_check from None
        lines = [line.strip() for line in completed.stdout.splitlines() if line.strip()]
        if lines == ["IDLE"]:
            return
        if len(lines) == 1 and lines[0].startswith("ACTIVE "):
            raise ConflictError("a mission goal is not finished (executing, paused or canceling): stop it first, nav was not restarted")
        raise cannot_check

    def restart_nav(self):
        """Restart nav so that it reads the config files again: only while nav runs and no mission follows a path; safety_gate is deactivated first.

        Whether the nodes came back active is read afterwards with nav_lifecycle_states (the exit code of compose says nothing about it).
        Call with ACTION_LOCK held.
        """
        item = self.config[NAV_ID]
        if not self.status(NAV_ID)["running"]:
            raise ConflictError("nav is not running: start it instead")
        self.require_no_mission_running()
        try:
            self.exec_in_nav(f"ros2 lifecycle set /{SAFETY_GATE_NODE_NAME} deactivate", NAV_LIFECYCLE_TIMEOUT_SECONDS + 15)
        except (subprocess.SubprocessError, OSError):
            raise ConflictError("could not deactivate safety_gate_node: nav was not restarted") from None
        run(self.compose(item) + ["restart", item["service"]], environment=self.environment())

    def nav_lifecycle_states(self):
        """The lifecycle state of each nav node (None when it cannot be read, for example while the container restarts)."""
        script = "; ".join(
            f'printf "%s " {name}; timeout {NAV_LIFECYCLE_TIMEOUT_SECONDS} ros2 lifecycle get /{name} 2>&1 | head -n 1' for name in NAV_LIFECYCLE_NODES
        )
        states = {name: None for name in NAV_LIFECYCLE_NODES}
        try:
            output = self.exec_in_nav(script, len(NAV_LIFECYCLE_NODES) * (NAV_LIFECYCLE_TIMEOUT_SECONDS + 3) + 10).stdout
        except (subprocess.SubprocessError, OSError):
            return {"nodes": states, "all_active": False}
        for line in output.splitlines():
            name, _, rest = line.partition(" ")
            if name in states and rest.split():
                states[name] = rest.split()[0]
        return {"nodes": states, "all_active": all(state == "active" for state in states.values())}

    def status(self, key):
        item = self.config[key]
        if item.get("bag"):
            names = run(["docker", "ps", "-a", "--filter", "name=^/bag-rec$", "--format", "{{.ID}}"] ).stdout.splitlines()
        else:
            result = run(self.compose(item) + ["ps", "-a", "-q", item["service"]], environment=self.environment())
            names = result.stdout.splitlines()
        if not names:
            return self.stopped_status(key)
        details_list = json.loads(run(["docker", "inspect", *names]).stdout)
        if not item.get("bag"):
            details_list = [entry for entry in details_list if (entry["Config"].get("Labels") or {}).get("com.docker.compose.oneoff") != "True"]
        if not details_list:
            return self.stopped_status(key)
        details = details_list[0]
        running = details["State"]["Running"]
        result = {"id": key, "running": running, "started_at": details["State"]["StartedAt"] if running else None, "image_tag": details["Config"]["Image"]}
        if key == LOCALIZATION_ID:
            mode, params = read_running_selection(details["Config"].get("Cmd") or []) if running else (None, None)
            if running:
                self.save_map_job.forget_other_container(result["started_at"])
            result.update(mode=mode, params=params, save_map=self.save_map_job.snapshot() if running else SaveMapJob().snapshot())
        return result

    @staticmethod
    def stopped_status(key):
        result = {"id": key, "running": False, "started_at": None, "image_tag": None}
        if key == LOCALIZATION_ID:
            result.update(mode=None, params=None, save_map=SaveMapJob().snapshot())
        return result


class Handler(BaseHTTPRequestHandler):
    manager = None

    def respond(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def read_request_body(self, maximum_bytes=MAXIMUM_REQUEST_BODY_BYTES):
        if self.headers.get("Content-Type") != "application/json" or self.headers.get("Transfer-Encoding"):
            raise InvalidRequestError("body must be application/json with a length")
        length_text = self.headers.get("Content-Length", "")
        if not length_text.isascii() or not length_text.isdecimal() or not 0 < int(length_text) <= maximum_bytes:
            raise InvalidRequestError("invalid body length")
        return self.rfile.read(int(length_text))

    def handle_request(self):
        if self.headers.get("Host") not in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"):
            self.respond(403, {"error": "invalid host"}); return
        path = urlsplit(self.path)
        parts = path.path.strip("/").split("/")
        if path.query or path.fragment or self.headers.get("X-Requested-With") != "tsukuchalle-viewer":
            self.respond(400, {"error": "invalid request"}); return
        if self.command == "GET" and parts == ["services"]:
            try:
                with STATUS_LOCK:
                    result = [self.manager.status(key) for key in self.manager.config]
                self.respond(200, result)
            except (subprocess.SubprocessError, OSError, ValueError, KeyError):
                logging.exception("status failed")
                self.respond(502, {"error": "status failed"})
            return
        if parts == ["services", NAV_ID, "config"]:
            self.handle_nav_config(); return
        if parts == ["services", NAV_ID, "lifecycle"]:
            self.handle_nav_lifecycle(); return
        if parts[:2] == ["services", WAYPOINTS_ID]:
            self.handle_waypoints(parts[2:]); return
        if parts[:2] == ["services", GUIDE_ID]:
            self.handle_guide(parts[2:]); return
        if parts[:2] == ["services", MAPS_ID]:
            self.handle_saved_maps(parts[2:]); return
        if parts[:2] == ["services", ACTIVE_MAP_ID]:
            self.handle_map_file(None, parts[2:]); return
        if parts == ["services", LOCALIZATION_ID, "use_map"]:
            self.handle_use_map(); return
        allowed_actions = ("start", "stop", "save_map") if len(parts) > 1 and parts[1] == LOCALIZATION_ID else ("start", "stop")
        if len(parts) > 1 and parts[1] == NAV_ID:
            allowed_actions = ("start", "stop", "restart")
        if len(parts) != 3 or parts[0] != "services" or parts[1] not in self.manager.config or parts[2] not in allowed_actions:
            self.respond(404, {"error": "not found"}); return
        if self.command != "POST":
            self.respond(405, {"error": "method not allowed"}); return
        selection = None
        without_loop_closure = False
        save_map_options = None
        try:
            if (parts[1], parts[2]) == (LOCALIZATION_ID, "start"):
                selection = parse_localization_selection(self.read_request_body())
            elif (parts[1], parts[2]) == (LOCALIZATION_ID, "stop") and self.headers.get("Content-Length", "0") != "0":
                without_loop_closure = parse_stop_options(self.read_request_body())
            elif (parts[1], parts[2]) == (LOCALIZATION_ID, "save_map") and self.headers.get("Content-Length", "0") != "0":
                save_map_options = parse_save_map_options(self.read_request_body())
            elif self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
                raise InvalidRequestError("body not allowed")
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        try:
            with ACTION_LOCK:
                if (parts[1], parts[2]) == (NAV_ID, "restart"):
                    self.manager.restart_nav()
                elif parts[2] == "save_map":
                    # Only the start is under the lock. The call itself takes minutes and must not hold up the other services.
                    if save_map_options is None:
                        self.manager.start_save_map()
                    else:
                        self.manager.start_save_map(save_map_options)
                elif (parts[1], parts[2]) == (LOCALIZATION_ID, "stop"):
                    self.manager.action(parts[1], parts[2], selection, without_loop_closure=without_loop_closure)
                else:
                    self.manager.action(parts[1], parts[2], selection)
            # The response is sent outside the lock: a slow client must not hold up the other actions.
            if parts[2] == "save_map":
                logging.info("action %s %s started", parts[1], parts[2])
                self.respond(202, {"ok": True})
            else:
                logging.info("action %s %s success", parts[1], parts[2])
                self.respond(200, {"ok": True})
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)})
        except ConflictError as error:
            self.respond(409, {"error": str(error)})
        except (subprocess.SubprocessError, OSError, ValueError, KeyError):
            logging.exception("action %s %s failed", parts[1], parts[2])
            self.respond(502, {"error": "action failed"})

    def handle_nav_config(self):
        """GET reads the values of robot.yaml, POST writes the allowlisted ones. Both stay inside ACTION_LOCK so they never see a half-written file."""
        try:
            if self.command == "GET":
                if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
                    raise InvalidRequestError("body not allowed")
                with ACTION_LOCK:
                    result = self.manager.read_nav_config()
            elif self.command == "POST":
                body = self.read_request_body(MAXIMUM_NAV_CONFIG_BODY_BYTES)
                with ACTION_LOCK:
                    result = self.manager.save_nav_config(body)
            else:
                self.respond(405, {"error": "method not allowed"}); return
        except (InvalidRequestError, nav_config.NavConfigRequestError) as error:
            self.respond(400, {"error": str(error)}); return
        except (ConflictError, nav_config.NavConfigFileError) as error:
            self.respond(409, {"error": str(error)}); return
        except (subprocess.SubprocessError, OSError, ValueError, KeyError):
            logging.exception("nav config %s failed", self.command)
            self.respond(502, {"error": "nav config failed"}); return
        self.respond(200, result)

    def handle_nav_lifecycle(self):
        """GET the lifecycle states of the nav nodes. No action lock: reading must not wait for a restart, and nothing is changed."""
        if self.command != "GET":
            self.respond(405, {"error": "method not allowed"}); return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.respond(400, {"error": "body not allowed"}); return
        self.respond(200, self.manager.nav_lifecycle_states())

    def handle_waypoints(self, rest):
        """GET only: the list of the robot's waypoint files, or the text of one (the file name is the one path segment). No action lock: nothing is changed."""
        if self.command != "GET":
            self.respond(405, {"error": "method not allowed"}); return
        if len(rest) > 1:
            self.respond(404, {"error": "not found"}); return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.respond(400, {"error": "body not allowed"}); return
        try:
            result = self.manager.read_waypoint_file(rest[0]) if rest else self.manager.list_waypoint_files()
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        except ConflictError as error:
            self.respond(409, {"error": str(error)}); return
        except (subprocess.SubprocessError, OSError, ValueError, KeyError):
            logging.exception("waypoints read failed")
            self.respond(502, {"error": "waypoints read failed"}); return
        self.respond(200, result)

    def handle_guide(self, rest):
        """GET /services/guide/<name> only: the text of one Markdown file of lightnav's docs/guide. No action lock: nothing is changed."""
        if self.command != "GET":
            self.respond(405, {"error": "method not allowed"}); return
        if len(rest) != 1:
            self.respond(404, {"error": "not found"}); return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.respond(400, {"error": "body not allowed"}); return
        try:
            result = self.manager.read_guide_file(rest[0])
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        except NotFoundError as error:
            self.respond(404, {"error": str(error)}); return
        except ConflictError as error:
            self.respond(409, {"error": str(error)}); return
        except (OSError, ValueError, KeyError):
            logging.exception("guide read failed")
            self.respond(502, {"error": "guide read failed"}); return
        self.respond(200, result)

    def handle_saved_maps(self, rest):
        """GET only: the list of the saved maps (data/maps). No action lock: nothing is changed."""
        if self.command != "GET":
            self.respond(405, {"error": "method not allowed"}); return
        if len(rest) == 2:
            self.handle_map_file(rest[0], rest[1:]); return
        if rest:
            self.respond(404, {"error": "not found"}); return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.respond(400, {"error": "body not allowed"}); return
        try:
            result = self.manager.list_saved_maps()
        except ConflictError as error:
            self.respond(409, {"error": str(error)}); return
        except (OSError, ValueError, KeyError):
            logging.exception("saved maps read failed")
            self.respond(502, {"error": "saved maps read failed"}); return
        self.respond(200, result)

    def handle_map_file(self, saved_map_name, rest):
        """GET /services/active_map/<file> and /services/maps/<name>/<file>: the raw map.pcd or trajectory.csv, streamed. No action lock: nothing is changed."""
        if self.command != "GET":
            self.respond(405, {"error": "method not allowed"}); return
        if len(rest) != 1:
            self.respond(404, {"error": "not found"}); return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.respond(400, {"error": "body not allowed"}); return
        try:
            file, size, content_type = self.manager.open_map_file(saved_map_name, rest[0])
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        except NotFoundError as error:
            self.respond(404, {"error": str(error)}); return
        except ConflictError as error:
            self.respond(409, {"error": str(error)}); return
        except (OSError, ValueError, KeyError):
            logging.exception("map file read failed")
            self.respond(502, {"error": "map file read failed"}); return
        with file:
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            try:
                remaining = size
                while remaining > 0:
                    chunk = file.read(min(MAP_FILE_CHUNK_BYTES, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except OSError:
                logging.warning("map file stream stopped")
                remaining = -1
            if remaining != 0:
                # A file that shrank while it was read, or a client that went away: the length promised cannot be kept, so end the connection.
                self.close_connection = True

    def handle_use_map(self):
        """POST {"name"}: make a saved map the active one. The action lock is held only for the checks (see Manager.use_map)."""
        if self.command != "POST":
            self.respond(405, {"error": "method not allowed"}); return
        try:
            name = parse_use_map_request(self.read_request_body())
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        try:
            result = self.manager.use_map(name)
        except InvalidRequestError as error:
            self.respond(400, {"error": str(error)}); return
        except ConflictError as error:
            self.respond(409, {"error": str(error)}); return
        except ServiceCallError as error:
            self.respond(502, {"error": str(error)}); return
        except (subprocess.SubprocessError, OSError, ValueError, KeyError):
            logging.exception("use_map failed")
            self.respond(502, {"error": "use_map failed"}); return
        self.respond(200, result)

    def send_error(self, code, message=None, explain=None):
        if code == 501:
            self.respond(405, {"error": "method not allowed"})
        else:
            super().send_error(code, message, explain)

    do_GET = handle_request
    do_POST = handle_request
    do_PUT = handle_request
    do_DELETE = handle_request
    do_PATCH = handle_request


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    Handler.manager = Manager(load_config(Path(__file__).with_name("services.json")), os.environ)
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("SERVICE_MANAGER_PORT", "8790"))), Handler).serve_forever()
