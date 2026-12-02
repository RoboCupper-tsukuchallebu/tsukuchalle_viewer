import importlib.util
import json
import os
import stat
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
from test_nav_config import ROBOT_YAML  # noqa: E402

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
        return sorted(path.name for path in self.robot_yaml.parent.glob("robot.yaml.bak-*-viewer"))


class ReadTests(NavConfigServerTestCase):
    def test_get_returns_the_file_values_the_hash_and_whether_it_can_be_written(self):
        status, payload = self.read()
        self.assertEqual(status, 200)
        self.assertEqual(payload["values"]["controller_node"]["v_max"], 0.3)
        self.assertIsNone(payload["values"]["controller_node"]["v_avoid"])
        self.assertEqual(payload["sha256"], nav_config.sha256_of(ROBOT_YAML.encode()))
        self.assertEqual((payload["unreadable"], payload["writable"]), ([], True))

    def test_missing_file_and_symbolic_link_give_409(self):
        target = self.robot_yaml.with_name("elsewhere.yaml")
        self.robot_yaml.rename(target)
        self.assertEqual(self.read()[0], 409)
        self.robot_yaml.symlink_to(target)
        self.assertEqual(self.read()[0], 409)
        self.assertEqual(self.save([("controller_node", "v_max", 0.5)], base="0" * 64)[0], 409)

    def test_get_needs_the_csrf_header(self):
        self.assertEqual(self.request("GET", "/services/nav/config", headers={})[0], 400)

    def test_other_services_have_no_config(self):
        self.assertEqual(self.request("GET", "/services/drive/config")[0], 404)
        self.assertEqual(self.request("GET", "/services/localization/config")[0], 404)

    def test_methods_other_than_get_and_post_give_405(self):
        self.assertEqual(self.request("PUT", "/services/nav/config", {})[0], 405)
        self.assertEqual(self.request("DELETE", "/services/nav/config")[0], 405)


class SaveTests(NavConfigServerTestCase):
    def test_save_writes_the_value_copies_the_file_first_and_returns_the_diff(self):
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261202T000000Z"
            status, payload = self.save([("controller_node", "v_max", 0.5), ("obstacle_monitor", "stop_zone_x_m", 0.4)])
        self.assertEqual(status, 200)
        self.assertEqual(payload["backup"], "robot.yaml.bak-20261202T000000Z-viewer")
        self.assertEqual((self.robot_yaml.parent / payload["backup"]).read_text(), ROBOT_YAML)
        new_text = self.robot_yaml.read_text()
        self.assertEqual(new_text, ROBOT_YAML.replace("v_max: 0.3\n", "v_max: 0.50\n").replace("stop_zone_x_m: 0.3 ", "stop_zone_x_m: 0.40 "))
        self.assertEqual(payload["sha256"], nav_config.sha256_of(new_text.encode()))
        self.assertIn("-    v_max: 0.3\n+    v_max: 0.50\n", payload["diff"])
        self.assertEqual(payload["changes"][0], {"node": "controller_node", "name": "v_max", "before": 0.3, "after": 0.5})

    def test_the_file_keeps_its_inode_and_mode(self):
        self.robot_yaml.chmod(0o640)
        before = self.robot_yaml.stat()
        self.assertEqual(self.save([("controller_node", "v_max", 0.5)])[0], 200)
        after = self.robot_yaml.stat()
        self.assertEqual((before.st_ino, stat.S_IMODE(after.st_mode)), (after.st_ino, 0o640))
        backup = self.robot_yaml.parent / self.backups()[0]
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o640)

    def test_a_stale_hash_is_refused_and_nothing_is_written(self):
        stale = self.read()[1]["sha256"]
        self.robot_yaml.write_text(ROBOT_YAML + "# edited by hand\n")
        status, payload = self.save([("controller_node", "v_max", 0.5)], base=stale)
        self.assertEqual(status, 409)
        self.assertIn("changed", payload["error"])
        self.assertEqual(self.robot_yaml.read_text(), ROBOT_YAML + "# edited by hand\n")
        self.assertEqual(self.backups(), [])

    def test_invalid_requests_write_nothing_and_make_no_backup(self):
        base = self.read()[1]["sha256"]
        bad_bodies = [
            {"base_sha256": base, "changes": [{"node": "safety_gate_node", "name": "v_max_ceiling", "value": 2.0}]},
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.9}]},
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.2}]},  # below v_slow
            {"base_sha256": base, "changes": [{"node": "controller_node", "name": "v_max", "value": 0.5}], "path": "/etc/passwd"},
        ]
        for payload in bad_bodies:
            with self.subTest(payload=payload):
                self.assertEqual(self.request("POST", "/services/nav/config", payload)[0], 400)
        self.assertEqual(self.robot_yaml.read_text(), ROBOT_YAML)
        self.assertEqual(self.backups(), [])

    def test_a_change_that_changes_nothing_is_refused(self):
        self.assertEqual(self.save([("controller_node", "v_max", 0.3)])[0], 400)
        self.assertEqual(self.backups(), [])

    def test_a_value_the_file_already_has_keeps_its_spelling_when_saved_with_others(self):
        status, payload = self.save([("controller_node", "v_max", 0.3), ("controller_node", "w_max", 0.5)])
        self.assertEqual(status, 200)
        self.assertIn("    v_max: 0.3\n", self.robot_yaml.read_text())
        self.assertEqual([change["name"] for change in payload["changes"]], ["w_max"])

    def test_saves_within_the_same_second_get_different_backup_names(self):
        with patch.object(manager_module, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "20261202T000000Z"
            names = [self.save([("controller_node", "w_max", value)])[1]["backup"] for value in (0.5, 0.45)]
        self.assertEqual(names, ["robot.yaml.bak-20261202T000000Z-viewer", "robot.yaml.bak-20261202T000000Z-2-viewer"])

    def test_an_uneditable_layout_gives_409_and_writes_nothing(self):
        broken = ROBOT_YAML.replace("v_max: 0.3", "v_max: '0.3'")
        self.robot_yaml.write_text(broken)
        self.assertEqual(self.save([("controller_node", "v_max", 0.5)])[0], 409)
        self.assertEqual(self.robot_yaml.read_text(), broken)
        self.assertEqual(self.backups(), [])

    @unittest.skipIf(os.geteuid() == 0, "root can write a read-only file")
    def test_a_read_only_file_gives_409_without_a_backup(self):
        self.robot_yaml.chmod(0o444)
        status, payload = self.save([("controller_node", "v_max", 0.5)])
        self.assertEqual(status, 409)
        self.assertIn("read-only", payload["error"])
        self.assertEqual(self.backups(), [])

    def test_the_body_limit_for_this_route_is_larger_than_the_one_for_the_services(self):
        base = self.read()[1]["sha256"]
        changes = [{"node": "controller_node", "name": "v_max", "value": 0.5}] * 30
        status, _ = self.request("POST", "/services/nav/config", {"base_sha256": base, "changes": changes})
        self.assertEqual(status, 400)  # reaches the validation (a duplicate), it is not cut by the 256 bytes limit
        huge = {"base_sha256": base, "changes": [], "padding": "x" * 5000}
        self.assertEqual(self.request("POST", "/services/nav/config", huge)[0], 400)

    def test_a_failed_read_back_restores_the_original(self):
        original_overwrite = self.manager.overwrite_in_place
        def corrupting(path, data):
            original_overwrite(path, data if data == ROBOT_YAML.encode() else data + b"#")
        with patch.object(self.manager, "overwrite_in_place", side_effect=corrupting):
            self.assertEqual(self.save([("controller_node", "v_max", 0.5)])[0], 502)
        self.assertEqual(self.robot_yaml.read_text(), ROBOT_YAML)

    def test_two_saves_in_a_row_need_a_new_hash(self):
        first_status, first = self.save([("controller_node", "v_max", 0.5)])
        self.assertEqual(first_status, 200)
        stale_status, _ = self.save([("controller_node", "w_max", 0.5)], base=nav_config.sha256_of(ROBOT_YAML.encode()))
        self.assertEqual(stale_status, 409)
        self.assertEqual(self.save([("controller_node", "w_max", 0.5)], base=first["sha256"])[0], 200)


class RestartTests(NavConfigServerTestCase):
    def post(self, path, payload=None):
        return self.request("POST", path, payload)

    @patch.object(manager_module, "run")
    def test_restart_runs_docker_compose_restart_for_nav_only_while_it_runs(self, run):
        with patch.object(self.manager, "status", return_value={"running": True}):
            self.assertEqual(self.post("/services/nav/restart")[0], 200)
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0][-2:], ["restart", "nav"])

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


if __name__ == "__main__":
    unittest.main()
