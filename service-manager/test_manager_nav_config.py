import contextlib
import importlib.util
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
import nav_config  # noqa: E402
from test_nav_config import OVERLAY, ROBOT_YAML  # noqa: E402

module_specification = importlib.util.spec_from_file_location("manager", Path(__file__).with_name("manager.py"))
manager_module = importlib.util.module_from_spec(module_specification)
module_specification.loader.exec_module(manager_module)
SERVICE_CONFIG = manager_module.load_config(Path(__file__).with_name("services.json"))
HEADERS = {"X-Requested-With": "tsukuchalle-viewer"}
JSON_HEADERS = {**HEADERS, "Content-Type": "application/json"}


class NavConfigServerTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.lightnav = Path(self.directory.name) / "lightnav"
        (self.lightnav / "config").mkdir(parents=True)
        self.robot_yaml = self.lightnav / "config" / "robot.yaml"
        self.robot_yaml.write_text(ROBOT_YAML)
        self.robot_yaml.chmod(0o644)
        self.overlay = self.lightnav / "config" / "robot.local.yaml"
        environment = {"DRIVERS_DIR": self.directory.name, "LIGHTNAV_DIR": str(self.lightnav), "BAGS_DIR": self.directory.name, "PATH": "/bin"}
        self.manager = manager_module.Manager(SERVICE_CONFIG, environment)
        manager_module.Handler.manager = self.manager
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def request(self, method, path, payload=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        body = json.dumps(payload) if payload is not None else None
        connection.request(method, path, body=body, headers=headers if headers is not None else (JSON_HEADERS if payload is not None else HEADERS))
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, json.loads(data)

    def read(self):
        return self.request("GET", "/services/nav/config")

    def save(self, changes, base=None):
        base = base or self.read()[1]["sha256"]
        return self.request("POST", "/services/nav/config", {"base_sha256": base, "changes": [{"node": n, "name": k, "value": v} for n, k, v in changes]})

    def backups(self):
        return sorted(path.name for path in self.robot_yaml.parent.glob("robot.local.yaml.bak-*-viewer"))


class ReadTests(NavConfigServerTestCase):
    def test_get_returns_the_values_in_effect_where_they_come_from_the_hash_and_whether_it_can_be_written(self):
        self.overlay.write_text(OVERLAY)
        status, payload = self.read()
        self.assertEqual(status, 200)
        self.assertEqual(payload["values"]["controller_node"]["v_max"], 0.5)
        self.assertEqual(payload["sources"]["controller_node"]["v_max"], "robot.local.yaml")
        self.assertEqual(payload["values"]["obstacle_monitor"]["inflation_radius_m"], 0.3)
        self.assertEqual(payload["sources"]["obstacle_monitor"]["inflation_radius_m"], "robot.yaml")
        self.assertIsNone(payload["values"]["controller_node"]["v_avoid"])
        self.assertEqual(payload["sha256"], nav_config.combined_sha256(ROBOT_YAML.encode(), OVERLAY.encode()))
        self.assertEqual((payload["unreadable"], payload["writable"]), ([], True))

    def test_without_an_overlay_the_values_are_robot_yamls(self):
        _, payload = self.read()
        self.assertEqual((payload["values"]["controller_node"]["v_max"], payload["sources"]["controller_node"]["v_max"]), (0.3, "robot.yaml"))

    def test_missing_robot_yaml_and_symbolic_links_give_409(self):
        target = self.robot_yaml.with_name("elsewhere.yaml")
        self.robot_yaml.rename(target)
        self.assertEqual(self.read()[0], 409)
        self.robot_yaml.symlink_to(target)
        self.assertEqual(self.read()[0], 409)
        self.assertEqual(self.save([("controller_node", "v_max", 0.5)], base="0" * 64)[0], 409)

    def test_a_symbolic_link_as_the_overlay_is_refused(self):
        target = self.overlay.with_name("elsewhere.yaml")
        target.write_text(OVERLAY)
        self.overlay.symlink_to(target)
        self.assertEqual(self.read()[0], 409)

    def test_an_overlay_in_an_unexpected_form_gives_409_with_the_line(self):
        self.overlay.write_text('controller_node:\n  ros__parameters:\n    "v_max": 0.3\n')
        status, payload = self.read()
        self.assertEqual(status, 409)
        self.assertIn("robot.local.yaml line 3", payload["error"])

    def test_get_needs_the_csrf_header(self):
        self.assertEqual(self.request("GET", "/services/nav/config", headers={})[0], 400)

    def test_other_services_have_no_config(self):
        self.assertEqual(self.request("GET", "/services/drive/config")[0], 404)
        self.assertEqual(self.request("GET", "/services/localization/config")[0], 404)

    def test_methods_other_than_get_and_post_give_405(self):
        self.assertEqual(self.request("PUT", "/services/nav/config", {})[0], 405)
        self.assertEqual(self.request("DELETE", "/services/nav/config")[0], 405)


class SaveTests(NavConfigServerTestCase):
    def test_save_creates_robot_local_yaml_and_never_touches_robot_yaml(self):
        status, payload = self.save([("controller_node", "v_max", 0.5), ("obstacle_monitor", "stop_zone_x_m", 0.4)])
        self.assertEqual(status, 200)
        self.assertEqual(self.robot_yaml.read_text(), ROBOT_YAML)
        self.assertTrue(payload["is_created"])
        self.assertIsNone(payload["backup"])
        self.assertEqual(self.backups(), [])
        text = self.overlay.read_text()
        self.assertTrue(text.startswith(nav_config.OVERLAY_HEADER))
        self.assertIn("controller_node:\n  ros__parameters:\n    v_max: 0.50\n", text)
        self.assertEqual(payload["sha256"], nav_config.combined_sha256(ROBOT_YAML.encode(), text.encode()))
        self.assertIn("+    v_max: 0.50\n", payload["diff"])
        self.assertEqual(payload["changes"][0], {"node": "controller_node", "name": "v_max", "before": 0.3, "before_source": "robot.yaml", "after": 0.5})

    def test_a_new_overlay_has_the_owner_mode_of_robot_yaml(self):
        self.robot_yaml.chmod(0o640)
        self.assertEqual(self.save([("controller_node", "v_max", 0.5)])[0], 200)
        self.assertEqual(stat.S_IMODE(self.overlay.stat().st_mode), 0o640)

    def test_saving_again_copies_the_overlay_first_and_keeps_its_inode_comments_and_mode(self):
        self.overlay.write_text(OVERLAY)
        self.overlay.chmod(0o640)
        before = self.overlay.stat()
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261202T000000Z"
            status, payload = self.save([("controller_node", "v_max", 0.6)])
        self.assertEqual(status, 200)
        self.assertEqual(payload["backup"], "robot.local.yaml.bak-20261202T000000Z-viewer")
        self.assertEqual((self.overlay.parent / payload["backup"]).read_text(), OVERLAY)
        self.assertEqual(self.overlay.read_text(), OVERLAY.replace("v_max: 0.5   # night run", "v_max: 0.60   # night run"))
        after = self.overlay.stat()
        self.assertEqual((before.st_ino, stat.S_IMODE(after.st_mode)), (after.st_ino, 0o640))
        self.assertEqual(stat.S_IMODE((self.overlay.parent / payload["backup"]).stat().st_mode), 0o644)
        self.assertFalse(payload["is_created"])
        self.assertEqual(payload["changes"][0]["before_source"], "robot.local.yaml")

    def test_a_stale_hash_from_either_file_is_refused_and_nothing_is_written(self):
        stale = self.read()[1]["sha256"]
        self.robot_yaml.write_text(ROBOT_YAML + "# edited by hand\n")
        status, payload = self.save([("controller_node", "v_max", 0.5)], base=stale)
        self.assertEqual(status, 409)
        self.assertIn("changed", payload["error"])
        self.assertFalse(self.overlay.exists())
        self.robot_yaml.write_text(ROBOT_YAML)
        stale = self.read()[1]["sha256"]
        self.overlay.write_text(OVERLAY)
        self.assertEqual(self.save([("controller_node", "w_max", 0.5)], base=stale)[0], 409)
        self.assertEqual(self.overlay.read_text(), OVERLAY)
        self.assertEqual(self.backups(), [])

    def test_invalid_requests_write_nothing_and_make_no_backup(self):
        self.overlay.write_text(OVERLAY)
        base = self.read()[1]["sha256"]
        bad_bodies = [
            {"base_sha256": base, "changes": [{"node": "safety_gate_node", "name": "v_max_ceiling", "value": 2.0}]},
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.9}]},
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.2}]},  # below v_slow
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.7}], "path": "/etc/passwd"},
        ]
        for payload in bad_bodies:
            with self.subTest(payload=payload):
                self.assertEqual(self.request("POST", "/services/nav/config", payload)[0], 400)
        self.assertEqual(self.overlay.read_text(), OVERLAY)
        self.assertEqual(self.robot_yaml.read_text(), ROBOT_YAML)
        self.assertEqual(self.backups(), [])

    def test_a_change_that_changes_nothing_is_refused_and_creates_no_file(self):
        self.assertEqual(self.save([("controller_node", "v_max", 0.3)])[0], 400)
        self.assertFalse(self.overlay.exists())

    def test_a_value_already_in_effect_is_not_written_when_saved_with_others(self):
        status, payload = self.save([("controller_node", "v_max", 0.3), ("controller_node", "w_max", 0.5)])
        self.assertEqual(status, 200)
        self.assertNotIn("v_max", self.overlay.read_text())
        self.assertEqual([change["name"] for change in payload["changes"]], ["w_max"])

    def test_zero_is_accepted_for_the_stop_zone_by_the_user_decision(self):
        self.assertEqual(self.save([("obstacle_monitor", "stop_zone_x_m", 0)])[0], 200)
        self.assertIn("stop_zone_x_m: 0.00", self.overlay.read_text())

    def test_an_overlay_in_an_unexpected_form_gives_409_and_writes_nothing(self):
        broken = "/**:\n  ros__parameters:\n    v_max: 0.3\n"
        self.overlay.write_text(broken)
        self.assertEqual(self.save([("controller_node", "w_max", 0.5)], base="0" * 64)[0], 409)
        self.assertEqual(self.overlay.read_text(), broken)
        self.assertEqual(self.backups(), [])

    @unittest.skipIf(os.geteuid() == 0, "root can write anywhere")
    def test_a_read_only_directory_gives_409_and_creates_nothing(self):
        self.robot_yaml.parent.chmod(0o555)
        self.addCleanup(self.robot_yaml.parent.chmod, 0o755)
        status, payload = self.save([("controller_node", "v_max", 0.5)])
        self.assertEqual(status, 409)
        self.assertIn("read-only", payload["error"])
        self.assertFalse(self.overlay.exists())
        self.assertFalse(self.read()[1]["writable"])

    def test_the_body_limit_for_this_route_is_larger_than_the_one_for_the_services(self):
        base = self.read()[1]["sha256"]
        changes = [{"node": "controller_node", "name": "v_max", "value": 0.5}] * 30
        self.assertEqual(self.request("POST", "/services/nav/config", {"base_sha256": base, "changes": changes})[0], 400)  # a duplicate, not the 256 bytes limit
        huge = {"base_sha256": base, "changes": [], "padding": "x" * 5000}
        self.assertEqual(self.request("POST", "/services/nav/config", huge)[0], 400)

    def test_a_failed_read_back_restores_the_original_overlay(self):
        self.overlay.write_text(OVERLAY)
        original_overwrite = self.manager.overwrite_in_place
        def corrupting(path, data):
            original_overwrite(path, data if data == OVERLAY.encode() else data + b"#")
        with patch.object(self.manager, "overwrite_in_place", side_effect=corrupting):
            self.assertEqual(self.save([("controller_node", "v_max", 0.6)])[0], 502)
        self.assertEqual(self.overlay.read_text(), OVERLAY)

    def test_a_failed_read_back_of_a_new_overlay_removes_it(self):
        original_create = self.manager.create_overlay
        with patch.object(self.manager, "create_overlay", side_effect=lambda path, data, info: original_create(path, data + b"#", info)):
            self.assertEqual(self.save([("controller_node", "v_max", 0.5)])[0], 502)
        self.assertFalse(self.overlay.exists())

    def test_two_saves_in_a_row_need_a_new_hash(self):
        first_status, first = self.save([("controller_node", "v_max", 0.5)])
        self.assertEqual(first_status, 200)
        stale_status, _ = self.save([("controller_node", "w_max", 0.5)], base=nav_config.combined_sha256(ROBOT_YAML.encode(), None))
        self.assertEqual(stale_status, 409)
        self.assertEqual(self.save([("controller_node", "w_max", 0.5)], base=first["sha256"])[0], 200)

    def test_saves_within_the_same_second_get_different_backup_names(self):
        self.overlay.write_text(OVERLAY)
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261202T000000Z"
            names = [self.save([("controller_node", "w_max", value)])[1]["backup"] for value in (0.5, 0.55)]
        self.assertEqual(names, ["robot.local.yaml.bak-20261202T000000Z-viewer", "robot.local.yaml.bak-20261202T000000Z-2-viewer"])

    def test_only_the_newest_backups_are_kept_and_only_files_named_like_backups_are_deleted(self):
        directory = self.robot_yaml.parent
        for index in range(25):
            backup = directory / f"robot.local.yaml.bak-202612{index + 1:02d}T000000Z-viewer"
            backup.write_text("old")
            os.utime(backup, (1_000_000 + index, 1_000_000 + index))
        keep = [directory / "robot.local.yaml.bak-by-hand", directory / "robot.yaml.bak-20261101T000000Z-viewer"]
        for path in keep:
            path.write_text("mine")
            os.utime(path, (1, 1))
        manager_module.Manager.prune_backups(directory)
        remaining = self.backups()
        self.assertEqual(len(remaining), manager_module.MAXIMUM_BACKUP_COUNT)
        self.assertEqual(remaining[0], "robot.local.yaml.bak-20261206T000000Z-viewer")  # the 5 oldest are gone
        self.assertTrue(all(path.exists() for path in keep))

    def test_saving_keeps_at_most_the_limit(self):
        self.overlay.write_text(OVERLAY)
        with patch.object(manager_module, "MAXIMUM_BACKUP_COUNT", 3):
            for value in (0.51, 0.52, 0.53, 0.54, 0.55):
                self.assertEqual(self.save([("controller_node", "w_max", value)])[0], 200)
        self.assertEqual(len(self.backups()), 3)


class RestartTests(NavConfigServerTestCase):
    def post(self, path, payload=None):
        return self.request("POST", path, payload)

    def completed(self, stdout="", returncode=0):
        return Mock(stdout=stdout, returncode=returncode)

    def exec_commands(self, run):
        return [call.args[0][-1] for call in run.call_args_list if "exec" in call.args[0]]

    @patch.object(manager_module, "run")
    def test_restart_checks_the_mission_deactivates_safety_gate_then_restarts_in_this_order(self, run):
        run.side_effect = self.completed("IDLE\n"), self.completed(), self.completed()
        with patch.object(self.manager, "status", return_value={"running": True}):
            self.assertEqual(self.post("/services/nav/restart")[0], 200)
        calls = run.call_args_list
        self.assertEqual(calls[0].args[0][-1], "python3 -")
        self.assertIn("/lightnav/mission/follow_waypoints/_action/status", calls[0].kwargs["input_text"])
        self.assertEqual(calls[1].args[0][-1], "ros2 lifecycle set /safety_gate_node deactivate")
        self.assertEqual(calls[2].args[0][-2:], ["restart", "nav"])

    @patch.object(manager_module, "run")
    def test_an_unfinished_goal_refuses_the_restart_with_409_and_nothing_else_runs(self, run):
        run.side_effect = [self.completed("ACTIVE 2\n")]
        with patch.object(self.manager, "status", return_value={"running": True}):
            status, payload = self.post("/services/nav/restart")
        self.assertEqual(status, 409)
        self.assertIn("not finished", payload["error"])
        self.assertEqual(run.call_count, 1)

    @patch.object(manager_module, "run")
    def test_whatever_cannot_be_checked_refuses_the_restart(self, run):
        """A time-out, a missing publisher (exit code 3), a failing command and an unexpected output are all 'cannot check', never 'idle'."""
        cannot_check = {
            "publisher not found": subprocess.CalledProcessError(manager_module.MISSION_PUBLISHER_NOT_FOUND_EXIT_CODE, "x"),
            "command failed": subprocess.CalledProcessError(1, "x"),
            "outer time-out": subprocess.TimeoutExpired("x", 1),
            "no output": self.completed(""),
            "garbage": self.completed("Traceback..."),
            "idle with noise": self.completed("warning\nIDLE\n"),
            "two lines": self.completed("IDLE\nIDLE\n"),
        }
        for label, outcome in cannot_check.items():
            run.reset_mock()
            run.side_effect = [outcome]
            with patch.object(self.manager, "status", return_value={"running": True}), self.subTest(label):
                status, payload = self.post("/services/nav/restart")
            self.assertEqual(status, 409)
            self.assertIn("could not check", payload["error"])
            self.assertEqual(run.call_count, 1)  # safety_gate is not deactivated and nav is not restarted

    @patch.object(manager_module, "run")
    def test_when_safety_gate_cannot_be_deactivated_nav_is_not_restarted(self, run):
        run.side_effect = [self.completed("IDLE\n"), subprocess.CalledProcessError(1, "x")]
        with patch.object(self.manager, "status", return_value={"running": True}):
            status, payload = self.post("/services/nav/restart")
        self.assertEqual(status, 409)
        self.assertIn("safety_gate_node", payload["error"])
        self.assertEqual(run.call_count, 2)

    @patch.object(manager_module, "run")
    def test_restart_of_a_stopped_nav_is_409_and_runs_nothing(self, run):
        with patch.object(self.manager, "status", return_value={"running": False}):
            self.assertEqual(self.post("/services/nav/restart")[0], 409)
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_other_services_have_no_restart_and_a_body_is_refused(self, run):
        for service in ("drive", "teleop", "localization", "bag_record"):
            with self.subTest(service):
                self.assertEqual(self.post(f"/services/{service}/restart")[0], 404)
        self.assertEqual(self.post("/services/nav/restart", {"x": 1})[0], 400)
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_existing_start_and_stop_of_nav_are_unchanged(self, run):
        self.assertEqual(self.post("/services/nav/start")[0], 200)
        self.assertEqual(run.call_args.args[0][-4:], ["up", "-d", "--no-deps", "nav"])
        self.assertEqual(self.post("/services/nav/stop")[0], 200)
        self.assertEqual(run.call_args.args[0][-2:], ["stop", "nav"])

    def test_the_action_lock_is_held_by_the_restart_so_two_restarts_do_not_overlap(self):
        release = threading.Event()
        entered = threading.Event()
        def slow_restart():
            entered.set()
            release.wait(5)
        with patch.object(self.manager, "restart_nav", side_effect=slow_restart):
            thread = threading.Thread(target=lambda: self.post("/services/nav/restart"))
            thread.start()
            entered.wait(5)
            self.assertFalse(manager_module.ACTION_LOCK.acquire(blocking=False))
            release.set()
            thread.join()


class MissionProbeScriptTests(unittest.TestCase):
    """Run the script that goes into the nav container against a fake rclpy (the real one needs the robot's ROS)."""

    class FakeNode:
        def __init__(self, scenario):
            self.scenario = scenario
            self.callback = None

        def create_subscription(self, message_type, topic, callback, qos):
            self.callback = callback
            self.qos = qos

        def count_publishers(self, topic):
            return self.scenario["publishers"]

    def run_script(self, scenario):
        import types
        node = self.FakeNode(scenario)
        rclpy = types.ModuleType("rclpy")
        rclpy.init = lambda: None
        rclpy.create_node = lambda name: node
        def spin_once(fake_node, timeout_sec):
            import time
            time.sleep(timeout_sec / 10)
            if scenario.get("statuses") is not None and node.callback is not None and scenario.get("delivered") is not True:
                scenario["delivered"] = True
                node.callback(types.SimpleNamespace(status_list=[types.SimpleNamespace(status=value) for value in scenario["statuses"]]))
        rclpy.spin_once = spin_once
        qos = types.ModuleType("rclpy.qos")
        qos.QoSProfile = lambda **kwargs: kwargs
        qos.QoSDurabilityPolicy = types.SimpleNamespace(TRANSIENT_LOCAL="transient_local")
        qos.QoSReliabilityPolicy = types.SimpleNamespace(RELIABLE="reliable")
        messages = types.ModuleType("action_msgs.msg")
        messages.GoalStatusArray = object
        package = types.ModuleType("action_msgs")
        modules = {"rclpy": rclpy, "rclpy.qos": qos, "action_msgs": package, "action_msgs.msg": messages}
        output = io.StringIO()
        exit_code = 0
        with patch.dict(sys.modules, modules), contextlib.redirect_stdout(output):
            try:
                exec(compile(manager_module.Manager.mission_probe_script(publisher_wait=0.3, grace=0.3), "probe", "exec"), {"__name__": "probe"})
            except SystemExit as error:
                exit_code = error.code
        return exit_code, output.getvalue().strip(), node

    def test_the_script_is_valid_python_and_names_the_status_topic_with_a_transient_local_subscription(self):
        exit_code, _, node = self.run_script({"publishers": 1, "statuses": []})
        self.assertEqual(exit_code, 0)
        self.assertEqual(node.qos, {"depth": 1, "durability": "transient_local", "reliability": "reliable"})

    def test_an_executing_accepted_or_canceling_goal_is_active(self):
        for status in (1, 2, 3):
            with self.subTest(status):
                self.assertEqual(self.run_script({"publishers": 1, "statuses": [4, status]})[:2], (0, f"ACTIVE {status}"))

    def test_finished_goals_and_an_empty_list_are_idle(self):
        for statuses in ([], [4], [5], [6], [4, 5, 6]):
            with self.subTest(statuses):
                self.assertEqual(self.run_script({"publishers": 1, "statuses": statuses})[:2], (0, "IDLE"))

    def test_a_publisher_without_any_message_is_a_mission_that_never_ran_a_goal(self):
        self.assertEqual(self.run_script({"publishers": 1, "statuses": None})[:2], (0, "IDLE"))

    def test_without_a_publisher_the_script_exits_with_the_not_found_code_and_prints_nothing(self):
        self.assertEqual(self.run_script({"publishers": 0, "statuses": None})[:2], (manager_module.MISSION_PUBLISHER_NOT_FOUND_EXIT_CODE, ""))


class LifecycleTests(NavConfigServerTestCase):
    @patch.object(manager_module, "run")
    def test_every_node_active_is_reported_as_all_active(self, run):
        names = manager_module.NAV_LIFECYCLE_NODES
        run.return_value = Mock(stdout="".join(f"{name} active [3]\n" for name in names))
        status, payload = self.request("GET", "/services/nav/lifecycle")
        self.assertEqual(status, 200)
        self.assertTrue(payload["all_active"])
        self.assertEqual(set(payload["nodes"]), set(names))

    @patch.object(manager_module, "run")
    def test_a_node_that_is_not_active_or_unreadable_is_not_all_active(self, run):
        run.return_value = Mock(stdout="obstacle_monitor active [3]\ncontroller_node unconfigured [1]\nsafety_gate_node Node not found\n")
        _, payload = self.request("GET", "/services/nav/lifecycle")
        self.assertFalse(payload["all_active"])
        self.assertEqual((payload["nodes"]["obstacle_monitor"], payload["nodes"]["controller_node"]), ("active", "unconfigured"))
        self.assertEqual(payload["nodes"]["safety_gate_node"], "Node")  # unparsed text never counts as active
        self.assertIsNone(payload["nodes"]["planner_node"])

    @patch.object(manager_module, "run", side_effect=subprocess.CalledProcessError(1, "x"))
    def test_while_the_container_is_down_every_node_is_none(self, run):
        status, payload = self.request("GET", "/services/nav/lifecycle")
        self.assertEqual(status, 200)
        self.assertFalse(payload["all_active"])
        self.assertTrue(all(state is None for state in payload["nodes"].values()))

    def test_only_get_without_a_body_is_accepted(self):
        self.assertEqual(self.request("POST", "/services/nav/lifecycle", {})[0], 405)
        self.assertEqual(self.request("GET", "/services/nav/lifecycle", headers={})[0], 400)


if __name__ == "__main__":
    unittest.main()
