import importlib.util
import json
import subprocess
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch, call, Mock

module_specification = importlib.util.spec_from_file_location("manager", Path(__file__).with_name("manager.py"))
manager_module = importlib.util.module_from_spec(module_specification)
module_specification.loader.exec_module(manager_module)
SERVICE_CONFIG = manager_module.load_config(Path(__file__).with_name("services.json"))
TEST_ENVIRONMENT = {"DRIVERS_DIR": "/tmp", "LIGHTNAV_DIR": "/tmp", "BAGS_DIR": "/tmp", "PATH": "/bin"}

class Tests(unittest.TestCase):
    def test_config_rejects_unexpected(self):
        with patch.object(manager_module.Path, "read_text", return_value=json.dumps({**SERVICE_CONFIG, "other": {}})):
            with self.assertRaises(ValueError): manager_module.load_config("unused")

    @patch.object(manager_module, "run")
    def test_compose_argv_and_bag_stop(self, run):
        manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)
        manager.action("drive", "start")
        run.assert_called_with(["docker", "compose", "--project-directory", "/tmp", "up", "-d", "--no-deps", "drive"], environment={"PATH": "/bin"})
        run.reset_mock()
        run.return_value.stdout = "running\n"
        manager.action("bag_record", "stop")
        self.assertEqual(run.call_args_list, [call(["docker", "ps", "-a", "--filter", "name=^/bag-rec$", "--format", "{{.State}}"]), call(["docker", "kill", "--signal", "SIGINT", "bag-rec"]), call(["docker", "wait", "bag-rec"], timeout=120), call(["docker", "rm", "bag-rec"])])


    @patch.object(manager_module, "run")
    def test_bag_start_and_localization_stop(self, run):
        manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261109T000000Z"
            manager.action("bag_record", "start")
        run.assert_called_with(["docker", "compose", "--project-directory", "/tmp", "run", "-d", "--no-deps", "--name", "bag-rec", "-v", "/tmp:/bags", "drive", "ros2", "bag", "record", "-o", "/bags/20261109T000000Z", *manager_module.TOPICS], environment={"PATH": "/bin"})
        with patch.object(manager, "status", return_value={"running": True, "mode": "localization", "started_at": "t0"}):
            manager.action("localization", "stop")
        run.assert_called_with(["docker", "compose", "--project-directory", "/tmp", "stop", "localization"], environment={"PATH": "/bin"})

    @patch.object(manager_module.subprocess, "run")
    def test_subprocess_never_uses_shell(self, subprocess_run):
        subprocess_run.return_value = Mock()
        manager_module.run(["docker", "ps"])
        self.assertNotIn("shell", subprocess_run.call_args.kwargs)

    @patch.object(manager_module, "run")
    def test_stopped_bag_is_removed_before_start_and_on_stop(self, run):
        manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)
        run.return_value.stdout = "exited\n"
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261109T000000Z"
            manager.action("bag_record", "start")
        self.assertEqual(run.call_args_list, [
            call(["docker", "ps", "-a", "--filter", "name=^/bag-rec$", "--format", "{{.State}}"]),
            call(["docker", "rm", "bag-rec"]),
            call(["docker", "compose", "--project-directory", "/tmp", "run", "-d", "--no-deps", "--name", "bag-rec", "-v", "/tmp:/bags", "drive", "ros2", "bag", "record", "-o", "/bags/20261109T000000Z", *manager_module.TOPICS], environment={"PATH": "/bin"}),
        ])
        run.reset_mock()
        manager.action("bag_record", "stop")
        self.assertEqual(run.call_args_list, [call(["docker", "ps", "-a", "--filter", "name=^/bag-rec$", "--format", "{{.State}}"]), call(["docker", "rm", "bag-rec"])])
        run.return_value.stdout = "running\n"
        with self.assertRaises(ValueError):
            manager.action("bag_record", "start")

    def test_bag_topics_match_published_names(self):
        topics = manager_module.TOPICS
        # 駆動ノードが出すのは /wheel/odom で、/odom は誰も出していない（Issue #12）。
        self.assertIn("/wheel/odom", topics)
        self.assertNotIn("/odom", topics)
        for required in ("/tf", "/tf_static", "/wheel/motor_states", "/velodyne_points", "/joy", "/rtk/fix_all", "/imu/data_raw", "/diagnostics"):
            self.assertIn(required, topics)
        self.assertEqual(len(topics), len(set(topics)))
        self.assertTrue(all(topic.startswith("/") and " " not in topic for topic in topics))

    def test_requests(self):
        manager_module.Handler.manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)
        server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            connection = HTTPConnection("127.0.0.1", server.server_port)
            for method, path, headers, status in [("GET", "/services", {}, 400), ("POST", "/services/no/start", {"X-Requested-With": "tsukuchalle-viewer"}, 404), ("GET", "/services/drive/start", {"X-Requested-With": "tsukuchalle-viewer"}, 405)]:
                connection.request(method, path, headers=headers); response = connection.getresponse(); self.assertEqual(response.status, status); response.read()
            with patch.object(manager_module.Handler.manager, "status", return_value={}):
                for host, expected in [(f"localhost:{server.server_port}", 200), (f"127.0.0.1:{server.server_port}", 200), ("invalid.example", 403)]:
                    connection.request("GET", "/services", headers={"Host": host, "X-Requested-With": "tsukuchalle-viewer"})
                    response = connection.getresponse()
                    self.assertEqual(response.status, expected)
                    response.read()
            connection.close()
        finally:
            server.shutdown(); server.server_close(); thread.join()



def inspect_output(*, running, command):
    return json.dumps([{"State": {"Running": running, "StartedAt": "2026-12-02T00:00:00Z"}, "Config": {"Image": "lightnav:test", "Cmd": command, "Labels": {}}}])


def localization_command(mode="localization", params_file="/config/robot.yaml"):
    return ["ros2", "launch", "lightnav_localization", "localization.launch.py", "mode:=" + mode, "params_file:=" + params_file, "map_file:=/data/map/map.pcd"]


class LocalizationSelectionTests(unittest.TestCase):
    def setUp(self):
        self.manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)

    @patch.object(manager_module, "run")
    def test_start_converts_identifiers_to_environment_variables(self, run):
        expected_files = {"robot": "/config/robot.yaml", "outdoor_nognss": "/config/localization_outdoor_nognss.yaml", "indoor": "/config/localization_indoor.yaml"}
        for mode in ("mapping", "localization"):
            for params, file in expected_files.items():
                run.reset_mock()
                with patch.object(self.manager, "status", return_value={"running": False}):
                    self.manager.action("localization", "start", manager_module.LocalizationSelection(mode=mode, params=params))
                run.assert_called_once_with(
                    ["docker", "compose", "--project-directory", "/tmp", "up", "-d", "--no-deps", "localization"],
                    environment={"PATH": "/bin", "LIGHTNAV_LOCALIZATION_MODE": mode, "LIGHTNAV_LOCALIZATION_PARAMS": file},
                )

    @patch.object(manager_module, "run")
    def test_start_is_refused_while_localization_runs(self, run):
        with patch.object(self.manager, "status", return_value={"running": True}):
            with self.assertRaises(manager_module.ConflictError):
                self.manager.action("localization", "start", manager_module.LocalizationSelection(mode="mapping", params="indoor"))
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_selection_is_required_for_localization_start_only(self, run):
        with self.assertRaises(manager_module.InvalidRequestError):
            self.manager.action("localization", "start")
        selection = manager_module.LocalizationSelection(mode="mapping", params="indoor")
        for key, action in (("drive", "start"), ("localization", "stop")):
            with self.assertRaises(manager_module.InvalidRequestError):
                self.manager.action(key, action, selection)
        run.assert_not_called()

    def test_parse_accepts_every_allowed_pair(self):
        for mode in manager_module.LOCALIZATION_MODES:
            for params in manager_module.LOCALIZATION_PARAMS_FILES:
                selection = manager_module.parse_localization_selection(json.dumps({"mode": mode, "params": params}))
                self.assertEqual(selection, manager_module.LocalizationSelection(mode=mode, params=params))

    def test_parse_rejects_everything_else(self):
        rejected = [
            b"", b"not json", b"[]", b"null", b'"mapping"', b"\xff\xfe",
            b"{}", b'{"mode": "mapping"}', b'{"params": "indoor"}',
            b'{"mode": "mapping", "params": "indoor", "extra": 1}',
            b'{"mode": "Mapping", "params": "indoor"}', b'{"mode": "other", "params": "indoor"}',
            b'{"mode": "mapping", "params": "/config/robot.yaml"}', b'{"mode": "mapping", "params": "../../etc/passwd"}',
            b'{"mode": "mapping", "params": "robot.yaml"}', b'{"mode": "mapping", "params": "INDOOR"}',
            b'{"mode": null, "params": "indoor"}', b'{"mode": "mapping", "params": 1}', b'{"mode": ["mapping"], "params": "indoor"}',
            b'{"mode": "mapping", "params": ["indoor"]}', b'{"mode": {}, "params": {}}',
        ]
        for body in rejected:
            with self.subTest(body=body), self.assertRaises(manager_module.InvalidRequestError):
                manager_module.parse_localization_selection(body)

    @patch.object(manager_module, "run")
    def test_status_reads_the_running_selection_from_the_container(self, run):
        cases = [
            (localization_command("mapping", "/config/localization_indoor.yaml"), ("mapping", "indoor")),
            (localization_command("localization", "/config/localization_outdoor_nognss.yaml"), ("localization", "outdoor_nognss")),
            (localization_command(), ("localization", "robot")),
            (localization_command("localization", "/tmp/handwritten.yaml"), ("localization", None)),
            (localization_command("unknown", "/config/robot.yaml"), (None, "robot")),
            (["ros2", "launch"], (None, None)),
        ]
        for command, (mode, params) in cases:
            with self.subTest(command=command):
                run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=command))]
                status = self.manager.status("localization")
                self.assertEqual((status["running"], status["mode"], status["params"]), (True, mode, params))

    @patch.object(manager_module, "run")
    def test_status_of_stopped_localization_has_no_selection(self, run):
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=False, command=localization_command("mapping")))]
        self.assertEqual(self.manager.status("localization")["mode"], None)
        run.side_effect = [Mock(stdout="")]
        status = self.manager.status("localization")
        self.assertEqual((status["running"], status["mode"], status["params"]), (False, None, None))

    @patch.object(manager_module, "run")
    def test_status_of_other_services_has_no_selection_keys(self, run):
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command()))]
        self.assertNotIn("mode", self.manager.status("nav"))

    def test_config_has_a_single_localization_service(self):
        self.assertIn("localization", SERVICE_CONFIG)
        self.assertFalse({"localization_mapping", "localization_localization"} & set(SERVICE_CONFIG))
        legacy = {**SERVICE_CONFIG, "localization_mapping": {"project": "LIGHTNAV_DIR", "service": "localization", "mode": "mapping"}}
        with patch.object(manager_module.Path, "read_text", return_value=json.dumps(legacy)):
            with self.assertRaises(ValueError): manager_module.load_config("unused")


class ManagerServerTestCase(unittest.TestCase):
    def setUp(self):
        self.manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)
        manager_module.Handler.manager = self.manager
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def post(self, path, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        request_headers = {"X-Requested-With": "tsukuchalle-viewer", **(headers or {})}
        connection.request("POST", path, body=body, headers=request_headers)
        response = connection.getresponse()
        payload = response.read()
        connection.close()
        return response.status, payload

    JSON_HEADERS = {"Content-Type": "application/json"}


class LocalizationRequestTests(ManagerServerTestCase):
    def test_valid_selection_reaches_the_manager(self):
        with patch.object(self.manager, "action") as action:
            status, _ = self.post("/services/localization/start", json.dumps({"mode": "mapping", "params": "indoor"}), self.JSON_HEADERS)
        self.assertEqual(status, 200)
        action.assert_called_once_with("localization", "start", manager_module.LocalizationSelection(mode="mapping", params="indoor"))

    def test_invalid_bodies_are_rejected_with_400_before_the_manager_runs(self):
        cases = [
            (None, self.JSON_HEADERS),
            ("{}", self.JSON_HEADERS),
            ("not json", self.JSON_HEADERS),
            (json.dumps({"mode": "mapping", "params": "/config/robot.yaml"}), self.JSON_HEADERS),
            (json.dumps({"mode": "mapping", "params": "indoor", "extra": "x"}), self.JSON_HEADERS),
            (json.dumps({"mode": "mapping", "params": "indoor"}), {}),
            (json.dumps({"mode": "mapping", "params": "indoor"}), {"Content-Type": "text/plain"}),
            (json.dumps({"mode": "mapping", "params": "indoor"}), {"Content-Type": "application/json; charset=utf-8"}),
            (json.dumps({"mode": "mapping", "params": "x" * 1000}), self.JSON_HEADERS),
        ]
        for body, headers in cases:
            with self.subTest(body=body, headers=headers), patch.object(self.manager, "action") as action:
                status, _ = self.post("/services/localization/start", body, headers)
                self.assertEqual(status, 400)
                action.assert_not_called()

    def test_other_actions_still_refuse_a_body(self):
        body = json.dumps({"mode": "mapping", "params": "indoor"})
        for path in ("/services/drive/start", "/services/drive/stop", "/services/bag_record/stop"):
            with self.subTest(path=path), patch.object(self.manager, "action") as action:
                status, _ = self.post(path, body, self.JSON_HEADERS)
                self.assertEqual(status, 400)
                action.assert_not_called()

    def test_stop_without_body_is_accepted(self):
        with patch.object(self.manager, "action") as action:
            status, _ = self.post("/services/localization/stop")
        self.assertEqual(status, 200)
        action.assert_called_once_with("localization", "stop", None, without_loop_closure=False)

    def test_stop_with_the_flag_reaches_the_manager(self):
        for flag in (True, False):
            with self.subTest(flag=flag), patch.object(self.manager, "action") as action:
                status, _ = self.post("/services/localization/stop", json.dumps({"without_loop_closure": flag}), self.JSON_HEADERS)
                self.assertEqual(status, 200)
                action.assert_called_once_with("localization", "stop", None, without_loop_closure=flag)

    def test_invalid_stop_bodies_are_rejected_with_400(self):
        cases = [
            ("{}", self.JSON_HEADERS), ("not json", self.JSON_HEADERS), ('{"without_loop_closure": "true"}', self.JSON_HEADERS),
            ('{"without_loop_closure": 1}', self.JSON_HEADERS), ('{"without_loop_closure": true, "extra": 1}', self.JSON_HEADERS),
            ('{"mode": "mapping", "params": "indoor"}', self.JSON_HEADERS), ('{"without_loop_closure": true}', {}),
            ('{"without_loop_closure": true}', {"Content-Type": "text/plain"}),
        ]
        for body, headers in cases:
            with self.subTest(body=body, headers=headers), patch.object(self.manager, "action") as action:
                self.assertEqual(self.post("/services/localization/stop", body, headers)[0], 400)
                action.assert_not_called()

    @patch.object(manager_module, "run")
    def test_mapping_stop_without_a_save_gives_409_with_the_reason(self, run):
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command("mapping")))]
        status, payload = self.post("/services/localization/stop")
        self.assertEqual(status, 409)
        self.assertIn("save", json.loads(payload)["error"])
        self.assertEqual(run.call_count, 2)

    @patch.object(manager_module, "run")
    def test_running_localization_gives_409_and_changes_nothing(self, run):
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command()))]
        status, _ = self.post("/services/localization/start", json.dumps({"mode": "mapping", "params": "indoor"}), self.JSON_HEADERS)
        self.assertEqual(status, 409)
        self.assertEqual(run.call_count, 2)

    def test_removed_service_ids_are_not_found(self):
        for path in ("/services/localization_mapping/start", "/services/localization_localization/start"):
            status, _ = self.post(path)
            self.assertEqual(status, 404)


MAPPING_STATUS = {"running": True, "mode": "mapping", "started_at": "t0"}
SAVE_MAP_SUCCESS_OUTPUT = """waiting for service to become available...
requester: making request: std_srvs.srv.Trigger_Request()

response:
std_srvs.srv.Trigger_Response(success=True, message='saved 120 keyframes, 98000 map points to /data/map; loop closures: 4; 187.3 s')
"""


def trigger_output(*, success, message):
    return f"response:\nstd_srvs.srv.Trigger_Response(success={success}, message={message!r})\n"


class ParseSaveMapOutputTests(unittest.TestCase):
    def test_success_with_loop_closures(self):
        result = manager_module.parse_save_map_output(SAVE_MAP_SUCCESS_OUTPUT)
        self.assertEqual((result.is_success, result.loop_closures), (True, "4"))
        self.assertTrue(result.message.startswith("saved 120 keyframes"))

    def test_loop_closures_off_and_unknown(self):
        off = manager_module.parse_save_map_output(trigger_output(success=True, message="saved 3 keyframes, 10 map points to /data/map; loop closures: off; 1.0 s"))
        self.assertEqual((off.is_success, off.loop_closures), (True, "off"))
        already = manager_module.parse_save_map_output(trigger_output(success=True, message="map already saved (no keyframe added since)"))
        self.assertEqual((already.is_success, already.loop_closures), (True, None))

    def test_failure_message_with_quotes_and_semicolons(self):
        result = manager_module.parse_save_map_output(trigger_output(success=False, message="batch optimization with loop closures failed: can't converge; retry"))
        self.assertEqual((result.is_success, result.message), (False, "batch optimization with loop closures failed: can't converge; retry"))

    def test_escapes_of_the_printed_repr_are_undone(self):
        for message, printed in (
            ("line one\nline two", "'line one\\nline two'"),
            ("it's \"quoted\"", "'it\\'s \"quoted\"'"),
            ("日本語 ok", "'日本語 ok'"),
        ):
            with self.subTest(message=message):
                output = f"response:\nstd_srvs.srv.Trigger_Response(success=False, message={printed})\n"
                self.assertEqual(manager_module.parse_save_map_output(output).message, message)

    def test_unparseable_output_is_a_failure(self):
        for output in ("", "waiting for service to become available...", "Traceback (most recent call last):\n  boom", "success=True"):
            with self.subTest(output=output):
                self.assertFalse(manager_module.parse_save_map_output(output).is_success)


class SaveMapTests(unittest.TestCase):
    def setUp(self):
        self.manager = manager_module.Manager(SERVICE_CONFIG, TEST_ENVIRONMENT)

    def start_with(self, run, *, running=True, mode="mapping", output=SAVE_MAP_SUCCESS_OUTPUT):
        run.return_value = Mock(stdout=output)
        with patch.object(self.manager, "status", return_value={"running": running, "mode": mode, "started_at": "t0"}):
            return self.manager.start_save_map()

    @patch.object(manager_module, "run")
    def test_calls_the_service_inside_the_container_with_a_timeout(self, run):
        self.start_with(run).join()
        timeout = manager_module.SAVE_MAP_TIMEOUT_SECONDS
        run.assert_called_once()
        arguments, keywords = run.call_args.args[0], run.call_args.kwargs
        self.assertEqual(arguments[:9], ["docker", "compose", "--project-directory", "/tmp", "exec", "-T", "localization", "bash", "-lc"])
        self.assertEqual(len(arguments), 10)
        script = arguments[9]
        # The service is looked for first (for a short time), and only then the call is made, with its own upper limit.
        self.assertLess(script.index("wait_for_service(timeout_sec=10)"), script.index("ros2 service call"))
        self.assertIn('"/localization_node/save_map"', script)
        self.assertIn(f'timeout -s KILL {timeout} ros2 service call /localization_node/save_map std_srvs/srv/Trigger "{{}}"', script)
        self.assertEqual(keywords, {"environment": {"PATH": "/bin"}, "timeout": 10 + timeout + manager_module.SAVE_MAP_OUTER_MARGIN_SECONDS})
        self.assertLess(timeout + 10, keywords["timeout"])

    def test_the_script_is_valid_bash_and_maps_the_exit_codes(self):
        # Run the script with stand-ins for python3, timeout and ros2 to see how it ends in each case.
        import os, stat, tempfile
        script = self.captured_script()
        cases = [
            # (python3 exit, timeout exit, expected exit of the script)
            (0, 0, 0), (3, 0, 3), (1, 0, 1), (0, 124, 124), (0, 137, 124), (0, 1, 1),
        ]
        for probe_exit, call_exit, expected in cases:
            with self.subTest(probe_exit=probe_exit, call_exit=call_exit), tempfile.TemporaryDirectory() as directory:
                for name, code in (("python3", probe_exit), ("timeout", call_exit)):
                    path = os.path.join(directory, name)
                    Path(path).write_text(f"#!/bin/sh\nexit {code}\n")
                    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
                completed = subprocess.run(["/bin/bash", "-c", script], env={"PATH": directory + ":/usr/bin:/bin"}, capture_output=True)
                self.assertEqual(completed.returncode, expected)

    @patch.object(manager_module, "run")
    def captured_script(self, run):
        self.start_with(run).join()
        return run.call_args.args[0][9]

    @patch.object(manager_module, "run")
    def test_success_is_kept_in_the_state(self, run):
        self.start_with(run).join()
        state = self.manager.save_map_job.snapshot()
        self.assertEqual((state["state"], state["loop_closures"]), ("succeeded", "4"))
        self.assertIn("saved 120 keyframes", state["message"])

    @patch.object(manager_module, "run")
    def test_failure_response_is_kept_in_the_state(self, run):
        self.start_with(run, output=trigger_output(success=False, message="not in mapping mode")).join()
        state = self.manager.save_map_job.snapshot()
        self.assertEqual((state["state"], state["message"]), ("failed", "not in mapping mode"))

    @patch.object(manager_module, "run")
    def test_exit_code_timeout_and_crash_end_as_failures(self, run):
        cases = [
            (subprocess.TimeoutExpired("docker", 1), "no response within"),
            (subprocess.CalledProcessError(manager_module.RESPONSE_TIMED_OUT_EXIT_CODE, "docker"), "no response within"),
            (subprocess.CalledProcessError(manager_module.SERVICE_NOT_FOUND_EXIT_CODE, "docker"), "service not found"),
            # The container was killed from outside: not a time-out of the call.
            (subprocess.CalledProcessError(137, "docker"), "exit code 137"),
            (subprocess.CalledProcessError(1, "docker", stderr="no such container"), "exit code 1"),
            (RuntimeError("boom"), "could not be called"),
        ]
        for error, expected in cases:
            with self.subTest(error=error):
                self.manager.save_map_job.reset()
                run.side_effect = error
                with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
                    self.manager.start_save_map().join()
                state = self.manager.save_map_job.snapshot()
                self.assertEqual(state["state"], "failed")
                self.assertIn(expected, state["message"])
                self.assertEqual(state["timed_out"], expected == "no response within")

    @patch.object(manager_module, "run")
    def test_refused_unless_localization_runs_in_mapping_mode(self, run):
        for running, mode in ((False, None), (True, "localization"), (True, None)):
            with self.subTest(running=running, mode=mode), self.assertRaises(manager_module.ConflictError):
                self.start_with(run, running=running, mode=mode)
        run.assert_not_called()
        self.assertEqual(self.manager.save_map_job.snapshot()["state"], "idle")

    @patch.object(manager_module, "run")
    def test_second_call_is_refused_while_running(self, run):
        self.assertIsNotNone(self.manager.save_map_job.try_begin())
        with self.assertRaises(manager_module.ConflictError):
            self.start_with(run)
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_stop_is_refused_while_saving(self, run):
        self.manager.save_map_job.try_begin("t0")
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS), self.assertRaises(manager_module.ConflictError):
            self.manager.action("localization", "stop", without_loop_closure=True)
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_mapping_stop_needs_a_successful_save_map(self, run):
        for state, without_loop_closure in ((None, False), (None, True), ("failed", False)):
            with self.subTest(state=state, without_loop_closure=without_loop_closure):
                self.manager.save_map_job.reset()
                if state == "failed":
                    generation = self.manager.save_map_job.try_begin("t0")
                    self.manager.save_map_job.finish(generation, manager_module.SaveMapResult(is_success=False, message="failed"))
                with patch.object(self.manager, "status", return_value=MAPPING_STATUS), self.assertRaises(manager_module.ConflictError) as raised:
                    self.manager.action("localization", "stop", without_loop_closure=without_loop_closure)
                self.assertTrue(str(raised.exception))
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_mapping_stop_after_a_successful_save_map(self, run):
        generation = self.manager.save_map_job.try_begin("t0")
        self.manager.save_map_job.finish(generation, manager_module.SaveMapResult(is_success=True, message="saved"))
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
            self.manager.action("localization", "stop")
        run.assert_called_once_with(["docker", "compose", "--project-directory", "/tmp", "stop", "localization"], environment={"PATH": "/bin"})
        self.assertEqual(self.manager.save_map_job.snapshot()["state"], "idle")

    @patch.object(manager_module, "run")
    def test_mapping_stop_without_loop_closure_is_allowed_after_a_failed_save_map(self, run):
        generation = self.manager.save_map_job.try_begin("t0")
        self.manager.save_map_job.finish(generation, manager_module.SaveMapResult(is_success=False, message="failed", is_timeout=True))
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
            self.manager.action("localization", "stop", without_loop_closure=True)
        run.assert_called_once()

    @patch.object(manager_module, "run")
    def test_stop_of_other_localization_modes_and_stopped_container_is_unchanged(self, run):
        for status in ({"running": True, "mode": "localization", "started_at": "t0"}, {"running": True, "mode": None, "started_at": "t0"}, {"running": False, "mode": None, "started_at": None}):
            with self.subTest(status=status), patch.object(self.manager, "status", return_value=status):
                run.reset_mock()
                self.manager.action("localization", "stop")
                run.assert_called_once()

    @patch.object(manager_module, "run")
    def test_without_loop_closure_is_for_localization_stop_only(self, run):
        for key, action in (("drive", "stop"), ("localization", "start"), ("bag_record", "stop")):
            with self.subTest(key=key, action=action), self.assertRaises(manager_module.InvalidRequestError):
                self.manager.action(key, action, without_loop_closure=True)
        run.assert_not_called()

    def test_a_result_of_another_container_does_not_count(self):
        job = manager_module.SaveMapJob()
        generation = job.try_begin("old")
        job.finish(generation, manager_module.SaveMapResult(is_success=True, message="saved"))
        job.forget_other_container("old")
        self.assertEqual(job.snapshot()["state"], "succeeded")
        job.forget_other_container("new")
        self.assertEqual(job.snapshot()["state"], "idle")

    @patch.object(manager_module, "run")
    def test_status_forgets_a_save_of_a_restarted_container(self, run):
        generation = self.manager.save_map_job.try_begin("2026-11-01T00:00:00Z")
        self.manager.save_map_job.finish(generation, manager_module.SaveMapResult(is_success=True, message="saved"))
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command("mapping")))]
        self.assertEqual(self.manager.status("localization")["save_map"]["state"], "idle")

    def test_timeout_is_reported_as_timed_out(self):
        job = manager_module.SaveMapJob()
        generation = job.try_begin("t0")
        job.finish(generation, manager_module.SaveMapResult(is_success=False, message="no response", is_timeout=True))
        self.assertEqual((job.snapshot()["state"], job.snapshot()["timed_out"]), ("failed", True))

    @patch.object(manager_module, "run")
    def test_other_services_stop_while_the_map_is_saving(self, run):
        self.manager.save_map_job.try_begin()
        self.manager.action("drive", "stop")
        run.assert_called_once()

    @patch.object(manager_module, "run")
    def test_start_resets_the_previous_result(self, run):
        generation = self.manager.save_map_job.try_begin("t0")
        self.manager.save_map_job.finish(generation, manager_module.SaveMapResult(is_success=True, message="ok"))
        with patch.object(self.manager, "status", return_value={"running": False}):
            self.manager.action("localization", "start", manager_module.LocalizationSelection(mode="mapping", params="indoor"))
        self.assertEqual(self.manager.save_map_job.snapshot()["state"], "idle")

    def test_a_late_result_does_not_overwrite_a_newer_state(self):
        job = manager_module.SaveMapJob()
        old_generation = job.try_begin()
        job.reset()
        job.finish(old_generation, manager_module.SaveMapResult(is_success=True, message="old"))
        self.assertEqual(job.snapshot()["state"], "idle")

    def test_elapsed_seconds_follow_the_clock_and_stop_at_the_end(self):
        now = [100.0]
        job = manager_module.SaveMapJob(clock=lambda: now[0])
        self.assertIsNone(job.snapshot()["elapsed_seconds"])
        generation = job.try_begin()
        now[0] = 142.9
        self.assertEqual((job.snapshot()["state"], job.snapshot()["elapsed_seconds"]), ("running", 42))
        job.finish(generation, manager_module.SaveMapResult(is_success=True, message="ok"))
        now[0] = 500.0
        self.assertEqual(job.snapshot()["elapsed_seconds"], 42)

    @patch.object(manager_module, "run")
    def test_status_of_localization_has_the_save_map_state_only_while_running(self, run):
        self.manager.save_map_job.try_begin()
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command("mapping")))]
        self.assertEqual(self.manager.status("localization")["save_map"]["state"], "running")
        run.side_effect = [Mock(stdout="")]
        self.assertEqual(self.manager.status("localization")["save_map"]["state"], "idle")
        run.side_effect = [Mock(stdout="container\n"), Mock(stdout=inspect_output(running=True, command=localization_command("mapping")))]
        self.assertNotIn("save_map", self.manager.status("nav"))


class SaveMapRequestTests(ManagerServerTestCase):
    def test_save_map_starts_in_the_background_and_answers_202(self):
        with patch.object(self.manager, "start_save_map") as start_save_map, patch.object(self.manager, "action") as action:
            status, _ = self.post("/services/localization/save_map")
        self.assertEqual(status, 202)
        start_save_map.assert_called_once_with()
        action.assert_not_called()

    def test_key_error_in_an_action_gives_502_instead_of_dropping_the_connection(self):
        with patch.object(self.manager, "action", side_effect=KeyError("Config")):
            self.assertEqual(self.post("/services/localization/stop")[0], 502)

    def test_the_202_is_sent_after_the_action_lock_is_released(self):
        lock_was_free = []
        original_respond = manager_module.Handler.respond
        def respond(handler, status, body):
            if status == 202:
                lock_was_free.append(manager_module.ACTION_LOCK.acquire(blocking=False))
                if lock_was_free[-1]: manager_module.ACTION_LOCK.release()
            original_respond(handler, status, body)
        with patch.object(self.manager, "start_save_map"), patch.object(manager_module.Handler, "respond", respond):
            self.assertEqual(self.post("/services/localization/save_map")[0], 202)
        self.assertEqual(lock_was_free, [True])

    def test_conflict_is_409(self):
        with patch.object(self.manager, "start_save_map", side_effect=manager_module.ConflictError("not mapping")):
            status, _ = self.post("/services/localization/save_map")
        self.assertEqual(status, 409)

    def test_save_map_exists_for_localization_only_and_refuses_another_body(self):
        with patch.object(self.manager, "start_save_map") as start_save_map:
            for path in ("/services/drive/save_map", "/services/bag_record/save_map", "/services/localization/save-map"):
                with self.subTest(path=path):
                    self.assertEqual(self.post(path)[0], 404)
            self.assertEqual(self.post("/services/localization/save_map", json.dumps({"mode": "mapping"}), self.JSON_HEADERS)[0], 400)
        start_save_map.assert_not_called()

    def test_the_request_does_not_wait_for_the_call_and_does_not_hold_the_action_lock(self):
        release = threading.Event()
        def slow_call(item, options=None):
            release.wait(5)
            return manager_module.SaveMapResult(is_success=True, message="saved")
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS), patch.object(self.manager, "call_save_map", side_effect=slow_call):
            self.assertEqual(self.post("/services/localization/save_map")[0], 202)
            self.assertTrue(manager_module.ACTION_LOCK.acquire(timeout=1))
            manager_module.ACTION_LOCK.release()
            self.assertEqual(self.post("/services/localization/stop", json.dumps({"without_loop_closure": True}), self.JSON_HEADERS)[0], 409)
            release.set()
            for _ in range(100):
                if not self.manager.save_map_job.is_running(): break
                threading.Event().wait(0.02)
        self.assertEqual(self.manager.save_map_job.snapshot()["state"], "succeeded")


if __name__ == "__main__": unittest.main()
