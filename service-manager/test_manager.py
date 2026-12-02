import importlib.util
import json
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


class LocalizationRequestTests(unittest.TestCase):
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
        for path in ("/services/localization/stop", "/services/drive/start", "/services/bag_record/stop"):
            with self.subTest(path=path), patch.object(self.manager, "action") as action:
                status, _ = self.post(path, body, self.JSON_HEADERS)
                self.assertEqual(status, 400)
                action.assert_not_called()

    def test_stop_without_body_is_accepted(self):
        with patch.object(self.manager, "action") as action:
            status, _ = self.post("/services/localization/stop")
        self.assertEqual(status, 200)
        action.assert_called_once_with("localization", "stop", None)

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


if __name__ == "__main__": unittest.main()
