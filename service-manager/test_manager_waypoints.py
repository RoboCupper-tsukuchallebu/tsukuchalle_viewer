"""GET /services/waypoints and /services/waypoints/<name>: a read-only list and read of the robot PC's data/waypoints (Issue #39)."""
import importlib.util
import json
import os
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

module_specification = importlib.util.spec_from_file_location("manager", Path(__file__).with_name("manager.py"))
manager_module = importlib.util.module_from_spec(module_specification)
module_specification.loader.exec_module(manager_module)
SERVICE_CONFIG = manager_module.load_config(Path(__file__).with_name("services.json"))
HEADERS = {"X-Requested-With": "tsukuchalle-viewer"}
GAMEPAD_YAML = "frame_id: map\nrecorded_with: gamepad\nwaypoints:\n- x: 1.5\n  y: -2.0\n  arrival_radius_m: 0.8\n"


class WaypointsTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.lightnav = self.root / "lightnav"
        self.waypoints = self.lightnav / "data" / "waypoints"
        self.waypoints.mkdir(parents=True)
        self.environment = {
            "DRIVERS_DIR": self.directory.name, "LIGHTNAV_DIR": str(self.lightnav), "BAGS_DIR": self.directory.name, "PATH": "/bin",
        }

    def start_server(self, environment=None):
        self.manager = manager_module.Manager(SERVICE_CONFIG, environment or self.environment)
        manager_module.Handler.manager = self.manager
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def request(self, method, path, headers=None, body=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        connection.request(method, path, body=body, headers=HEADERS if headers is None else headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, json.loads(data)

    def write_file(self, name, text=GAMEPAD_YAML):
        (self.waypoints / name).write_text(text)


class ListWaypointFilesTests(WaypointsTestCase):
    def test_the_default_directory_is_data_waypoints_under_lightnav(self):
        self.write_file("gamepad_20261203_100000.yaml")
        self.start_server()
        status, body = self.request("GET", "/services/waypoints")
        self.assertEqual(status, 200)
        self.assertEqual([entry["name"] for entry in body["files"]], ["gamepad_20261203_100000.yaml"])

    def test_the_directory_can_be_set_by_WAYPOINTS_DIR(self):
        other = self.root / "elsewhere"
        other.mkdir()
        (other / "route.yaml").write_text(GAMEPAD_YAML)
        self.start_server({**self.environment, "WAYPOINTS_DIR": str(other)})
        status, body = self.request("GET", "/services/waypoints")
        self.assertEqual((status, [entry["name"] for entry in body["files"]]), (200, ["route.yaml"]))

    def test_lists_name_size_and_modified_time_newest_name_first(self):
        self.write_file("gamepad_20261203_100000.yaml")
        self.write_file("gamepad_20261203_110000.yml", "x")
        self.start_server()
        _, body = self.request("GET", "/services/waypoints")
        self.assertEqual([entry["name"] for entry in body["files"]], ["gamepad_20261203_110000.yml", "gamepad_20261203_100000.yaml"])
        self.assertEqual(body["files"][1]["size_bytes"], len(GAMEPAD_YAML))
        self.assertRegex(body["files"][1]["modified_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_leaves_out_other_extensions_hidden_files_directories_and_symbolic_links(self):
        self.write_file("notes.txt")
        self.write_file(".hidden.yaml")
        self.write_file("kept.yaml")
        (self.waypoints / "folder.yaml").mkdir()
        outside = self.root / "outside.yaml"
        outside.write_text(GAMEPAD_YAML)
        os.symlink(outside, self.waypoints / "link.yaml")
        self.start_server()
        _, body = self.request("GET", "/services/waypoints")
        self.assertEqual([entry["name"] for entry in body["files"]], ["kept.yaml"])

    def test_an_empty_directory_is_an_empty_list(self):
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints"), (200, {"files": []}))

    def test_a_missing_directory_is_reported_not_created(self):
        self.waypoints.rmdir()
        self.start_server()
        status, body = self.request("GET", "/services/waypoints")
        self.assertEqual(status, 409)
        self.assertIn("not found", body["error"])
        self.assertFalse(self.waypoints.exists())

    def test_the_manager_starts_when_the_waypoints_directory_does_not_exist(self):
        self.waypoints.rmdir()
        self.start_server()


class ReadWaypointFileTests(WaypointsTestCase):
    def test_returns_the_text_as_it_is(self):
        self.write_file("gamepad_20261203_100000.yaml")
        self.start_server()
        status, body = self.request("GET", "/services/waypoints/gamepad_20261203_100000.yaml")
        self.assertEqual(status, 200)
        self.assertEqual(body, {"name": "gamepad_20261203_100000.yaml", "size_bytes": len(GAMEPAD_YAML), "text": GAMEPAD_YAML})

    def test_a_missing_file_is_409_like_the_other_files_of_the_manager(self):
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints/none.yaml")[0], 409)

    def test_refuses_names_that_leave_the_directory_or_are_not_plain_yaml_names(self):
        (self.waypoints.parent / "secret.yaml").write_text("secret")
        self.start_server()
        for path in (
            "/services/waypoints/..", "/services/waypoints/.", "/services/waypoints/..%2fsecret.yaml", "/services/waypoints/%2e%2e%2fsecret.yaml",
            "/services/waypoints/%2e%2e", "/services/waypoints/..%5csecret.yaml", "/services/waypoints/a%00.yaml", "/services/waypoints/.hidden.yaml",
            "/services/waypoints/notes.txt", "/services/waypoints/no_extension", "/services/waypoints/%2Fetc%2Fpasswd",
            "/services/waypoints/a%20b.yaml", "/services/waypoints/" + "a" * 300 + ".yaml",
        ):
            with self.subTest(path=path):
                status, body = self.request("GET", path)
                self.assertEqual(status, 400, body)
                self.assertNotIn("secret", json.dumps(body))

    def test_a_path_with_more_than_one_segment_is_not_found(self):
        (self.waypoints.parent / "secret.yaml").write_text("secret")
        self.start_server()
        for path in ("/services/waypoints/../secret.yaml", "/services/waypoints//etc/passwd", "/services/waypoints/sub/a.yaml"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)

    def test_the_manager_itself_refuses_a_name_with_a_directory_part_or_an_absolute_path(self):
        self.start_server()
        for name in ("../secret.yaml", "/etc/passwd", "sub/a.yaml", "..", "", "a.yaml\n"):
            with self.subTest(name=name):
                with self.assertRaises(manager_module.InvalidRequestError):
                    self.manager.read_waypoint_file(name)

    def test_refuses_a_symbolic_link_that_points_outside(self):
        outside = self.root / "outside.yaml"
        outside.write_text("secret")
        os.symlink(outside, self.waypoints / "link.yaml")
        self.start_server()
        status, body = self.request("GET", "/services/waypoints/link.yaml")
        self.assertEqual(status, 409)
        self.assertNotIn("secret", json.dumps(body))

    def test_refuses_a_symbolic_link_that_points_inside_too(self):
        self.write_file("real.yaml")
        os.symlink(self.waypoints / "real.yaml", self.waypoints / "link.yaml")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints/link.yaml")[0], 409)

    def test_refuses_a_directory_and_a_named_pipe(self):
        (self.waypoints / "folder.yaml").mkdir()
        os.mkfifo(self.waypoints / "pipe.yaml")
        self.start_server()
        for name in ("folder.yaml", "pipe.yaml"):
            with self.subTest(name=name):
                self.assertEqual(self.request("GET", f"/services/waypoints/{name}")[0], 409)

    def test_refuses_a_file_that_is_too_large_and_accepts_one_at_the_limit(self):
        limit = manager_module.MAXIMUM_WAYPOINT_FILE_BYTES
        self.write_file("limit.yaml", "#" * limit)
        self.write_file("over.yaml", "#" * (limit + 1))
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints/limit.yaml")[0], 200)
        status, body = self.request("GET", "/services/waypoints/over.yaml")
        self.assertEqual(status, 409)
        self.assertIn("too large", body["error"])

    def test_refuses_a_file_that_is_not_utf8(self):
        (self.waypoints / "binary.yaml").write_bytes(b"\xff\xfe\x00")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints/binary.yaml")[0], 409)


class WaypointRequestRuleTests(WaypointsTestCase):
    def test_only_get_is_accepted_and_nothing_is_written_or_deleted(self):
        self.write_file("a.yaml")
        self.start_server()
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            for path in ("/services/waypoints", "/services/waypoints/a.yaml"):
                with self.subTest(method=method, path=path):
                    self.assertEqual(self.request(method, path)[0], 405)
        self.assertEqual((self.waypoints / "a.yaml").read_text(), GAMEPAD_YAML)
        self.assertEqual(sorted(path.name for path in self.waypoints.iterdir()), ["a.yaml"])

    def test_the_same_header_and_host_checks_as_the_other_requests(self):
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints", headers={})[0], 400)
        self.assertEqual(self.request("GET", "/services/waypoints", headers={**HEADERS, "Host": "example.test"})[0], 403)

    def test_a_body_or_a_query_is_refused(self):
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints", body="x")[0], 400)
        self.assertEqual(self.request("GET", "/services/waypoints?name=a.yaml")[0], 400)


if __name__ == "__main__":
    unittest.main()
