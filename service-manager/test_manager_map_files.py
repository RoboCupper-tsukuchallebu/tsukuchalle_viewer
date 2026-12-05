"""GET /services/active_map/<file> and /services/maps/<name>/<file>: the read-only, streamed map.pcd and trajectory.csv (whole-map display)."""
import importlib.util
import json
import os
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

module_specification = importlib.util.spec_from_file_location("manager", Path(__file__).with_name("manager.py"))
manager_module = importlib.util.module_from_spec(module_specification)
module_specification.loader.exec_module(manager_module)
SERVICE_CONFIG = manager_module.load_config(Path(__file__).with_name("services.json"))
HEADERS = {"X-Requested-With": "tsukuchalle-viewer"}
PCD_HEADER = b"# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA binary\n"
PCD_BYTES = PCD_HEADER + bytes(range(24))
TRAJECTORY_CSV = "stamp_sec,x,y,z,roll,pitch,yaw,position_std_m\n1.0,0.0,0.0,0.0,0.0,0.0,0.0,0.1\n"


class MapFilesTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.lightnav = self.root / "lightnav"
        self.active_map = self.lightnav / "data" / "map"
        self.saved_maps = self.lightnav / "data" / "maps"
        self.active_map.mkdir(parents=True)
        self.saved_maps.mkdir(parents=True)
        environment = {"DRIVERS_DIR": self.directory.name, "LIGHTNAV_DIR": str(self.lightnav), "BAGS_DIR": self.directory.name, "PATH": "/bin"}
        manager_module.Handler.manager = manager_module.Manager(SERVICE_CONFIG, environment)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def request(self, method, path, headers=None, body=None):
        """(status, response headers, body bytes)."""
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        connection.request(method, path, body=body, headers=HEADERS if headers is None else headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, response, data

    def error_of(self, path, **keywords):
        status, _, data = self.request("GET", path, **keywords)
        return status, json.loads(data)

    def make_saved_map(self, name, *, pcd=PCD_BYTES, trajectory=TRAJECTORY_CSV):
        path = self.saved_maps / name
        path.mkdir()
        if pcd is not None:
            (path / "map.pcd").write_bytes(pcd)
        if trajectory is not None:
            (path / "trajectory.csv").write_text(trajectory)
        return path


class ReadActiveMapTests(MapFilesTestCase):
    def test_streams_map_pcd_byte_for_byte_with_its_length(self):
        (self.active_map / "map.pcd").write_bytes(PCD_BYTES)
        status, response, data = self.request("GET", "/services/active_map/map.pcd")
        self.assertEqual(status, 200)
        self.assertEqual(data, PCD_BYTES)
        self.assertEqual(response.getheader("Content-Length"), str(len(PCD_BYTES)))
        self.assertEqual(response.getheader("Content-Type"), "application/octet-stream")
        self.assertEqual(response.getheader("Cache-Control"), "no-store")

    def test_streams_a_file_larger_than_one_chunk(self):
        data = os.urandom(manager_module.MAP_FILE_CHUNK_BYTES * 2 + 123)
        (self.active_map / "map.pcd").write_bytes(data)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd")[2], data)

    def test_streams_trajectory_csv_as_text(self):
        (self.active_map / "trajectory.csv").write_text(TRAJECTORY_CSV)
        status, response, data = self.request("GET", "/services/active_map/trajectory.csv")
        self.assertEqual((status, data.decode()), (200, TRAJECTORY_CSV))
        self.assertEqual(response.getheader("Content-Type"), "text/csv; charset=utf-8")

    def test_a_missing_file_or_directory_is_404_and_nothing_is_created(self):
        self.assertEqual(self.error_of("/services/active_map/map.pcd")[0], 404)
        self.active_map.rmdir()
        self.assertEqual(self.error_of("/services/active_map/trajectory.csv")[0], 404)
        self.assertFalse(self.active_map.exists())

    def test_only_the_two_file_names_are_accepted(self):
        (self.active_map.parent / "secret.txt").write_text("secret")
        (self.active_map / "map.yaml").write_text("origin: [0, 0, 0]")
        for path in (
            "/services/active_map/map.yaml", "/services/active_map/MAP.PCD", "/services/active_map/map.pcd.bak", "/services/active_map/..",
            "/services/active_map/.", "/services/active_map/..%2fsecret.txt", "/services/active_map/%2e%2e%2fsecret.txt",
            "/services/active_map/..%5csecret.txt", "/services/active_map/map.pcd%00", "/services/active_map/%2Fetc%2Fpasswd",
            "/services/active_map/map.pcd%20",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.error_of(path)[0], 400)

    def test_paths_with_more_segments_are_404(self):
        (self.active_map.parent / "secret.txt").write_text("secret")
        for path in ("/services/active_map", "/services/active_map/", "/services/active_map/../secret.txt", "/services/active_map/a/map.pcd"):
            with self.subTest(path=path):
                self.assertEqual(self.error_of(path)[0], 404)

    def test_a_symbolic_link_is_not_followed_even_when_it_stays_inside(self):
        outside = self.root / "outside.pcd"
        outside.write_bytes(b"secret")
        os.symlink(outside, self.active_map / "map.pcd")
        os.symlink(self.active_map / "map.pcd", self.active_map / "trajectory.csv")
        for name in ("map.pcd", "trajectory.csv"):
            with self.subTest(name=name):
                status, body = self.error_of(f"/services/active_map/{name}")
                self.assertEqual(status, 409)
                self.assertNotIn("secret", json.dumps(body))

    def test_the_active_map_directory_itself_may_be_a_link_but_a_file_inside_may_not(self):
        real = self.root / "real_map"
        real.mkdir()
        (real / "map.pcd").write_bytes(PCD_BYTES)
        self.active_map.rmdir()
        os.symlink(real, self.active_map)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd")[2], PCD_BYTES)
        (real / "trajectory.csv").symlink_to(real / "map.pcd")
        self.assertEqual(self.error_of("/services/active_map/trajectory.csv")[0], 409)

    def test_a_directory_and_a_named_pipe_are_refused(self):
        (self.active_map / "map.pcd").mkdir()
        os.mkfifo(self.active_map / "trajectory.csv")
        self.assertEqual(self.error_of("/services/active_map/map.pcd")[0], 409)
        self.assertEqual(self.error_of("/services/active_map/trajectory.csv")[0], 409)

    def test_a_file_over_its_limit_is_refused_and_one_at_the_limit_is_sent(self):
        limits = {"map.pcd": (16, "application/octet-stream"), "trajectory.csv": (8, "text/csv; charset=utf-8")}
        (self.active_map / "map.pcd").write_bytes(b"a" * 16)
        (self.active_map / "trajectory.csv").write_bytes(b"b" * 9)
        with patch.object(manager_module, "MAP_FILE_LIMITS", limits):
            self.assertEqual(self.request("GET", "/services/active_map/map.pcd")[2], b"a" * 16)
            status, body = self.error_of("/services/active_map/trajectory.csv")
        self.assertEqual(status, 409)
        self.assertIn("too large", body["error"])


class ReadSavedMapTests(MapFilesTestCase):
    def test_streams_the_files_of_the_named_saved_map(self):
        self.make_saved_map("course_A-1")
        status, _, data = self.request("GET", "/services/maps/course_A-1/map.pcd")
        self.assertEqual((status, data), (200, PCD_BYTES))
        status, _, data = self.request("GET", "/services/maps/course_A-1/trajectory.csv")
        self.assertEqual((status, data.decode()), (200, TRAJECTORY_CSV))

    def test_a_replaced_map_can_be_read_too(self):
        self.make_saved_map("map-20261204-1000-replaced")
        self.assertEqual(self.request("GET", "/services/maps/map-20261204-1000-replaced/map.pcd")[0], 200)

    def test_a_saved_map_without_the_file_or_a_missing_map_is_404(self):
        self.make_saved_map("no_trajectory", trajectory=None)
        self.assertEqual(self.error_of("/services/maps/no_trajectory/trajectory.csv")[0], 404)
        self.assertEqual(self.error_of("/services/maps/nothing/map.pcd")[0], 404)

    def test_names_lightnav_would_refuse_are_400(self):
        (self.saved_maps.parent / "secret.pcd").write_bytes(b"secret")
        for name in ("..", ".", ".saving-x", ".using-x", "a%20b", "a.b", "%2e%2e", "..%2f", "x" * 65, "a%00", "%E5%9C%B0%E5%9B%B3"):
            with self.subTest(name=name):
                self.assertEqual(self.error_of(f"/services/maps/{name}/map.pcd")[0], 400)

    def test_a_name_with_a_slash_or_a_trailing_newline_cannot_reach_another_directory(self):
        (self.saved_maps.parent / "secret.pcd").write_bytes(b"secret")
        self.assertEqual(self.error_of("/services/maps/../secret.pcd")[0], 400)  # ".." is not a map name
        self.assertEqual(self.error_of("/services/maps/a/b/map.pcd")[0], 404)
        self.assertEqual(self.error_of("/services/maps/a%0A/map.pcd")[0], 400)

    def test_a_saved_map_directory_that_is_a_symbolic_link_is_not_followed(self):
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "map.pcd").write_bytes(b"secret")
        os.symlink(outside, self.saved_maps / "linked")
        status, body = self.error_of("/services/maps/linked/map.pcd")
        self.assertEqual(status, 404)
        self.assertNotIn("secret", json.dumps(body))

    def test_a_symbolic_link_file_inside_a_saved_map_is_refused(self):
        path = self.make_saved_map("with_link", pcd=None)
        outside = self.root / "outside.pcd"
        outside.write_bytes(b"secret")
        os.symlink(outside, path / "map.pcd")
        self.assertEqual(self.error_of("/services/maps/with_link/map.pcd")[0], 409)

    def test_the_list_of_saved_maps_is_unchanged(self):
        self.make_saved_map("course")
        status, _, data = self.request("GET", "/services/maps")
        self.assertEqual(status, 200)
        self.assertEqual([entry["name"] for entry in json.loads(data)["maps"]], ["course"])
        self.assertEqual(self.error_of("/services/maps/course")[0], 404)


class MapFileRequestRuleTests(MapFilesTestCase):
    def test_only_get_is_accepted_and_nothing_is_written_or_deleted(self):
        (self.active_map / "map.pcd").write_bytes(PCD_BYTES)
        self.make_saved_map("course")
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            for path in ("/services/active_map/map.pcd", "/services/maps/course/map.pcd"):
                with self.subTest(method=method, path=path):
                    self.assertEqual(self.request(method, path)[0], 405)
        self.assertEqual((self.active_map / "map.pcd").read_bytes(), PCD_BYTES)
        self.assertEqual((self.saved_maps / "course" / "map.pcd").read_bytes(), PCD_BYTES)
        self.assertEqual(sorted(path.name for path in self.active_map.iterdir()), ["map.pcd"])

    def test_the_same_header_and_host_checks_as_the_other_requests(self):
        (self.active_map / "map.pcd").write_bytes(PCD_BYTES)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd", headers={})[0], 400)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd", headers={**HEADERS, "Host": "example.test"})[0], 403)

    def test_a_body_or_a_query_is_refused(self):
        (self.active_map / "map.pcd").write_bytes(PCD_BYTES)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd", body="x")[0], 400)
        self.assertEqual(self.request("GET", "/services/active_map/map.pcd?name=x")[0], 400)

    def test_a_file_that_shrinks_while_it_is_sent_ends_the_connection_without_hanging(self):
        data = b"z" * 100
        (self.active_map / "map.pcd").write_bytes(data)
        real_read = manager_module.Manager.open_map_file

        def shrinking_open(manager, saved_map_name, file_name):
            file, size, content_type = real_read(manager, saved_map_name, file_name)
            return file, size + 50, content_type  # promise more than the file has

        with patch.object(manager_module.Manager, "open_map_file", shrinking_open):
            connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
            connection.request("GET", "/services/active_map/map.pcd", headers=HEADERS)
            response = connection.getresponse()
            with self.assertRaises(Exception):
                response.read()
            connection.close()


if __name__ == "__main__":
    unittest.main()
