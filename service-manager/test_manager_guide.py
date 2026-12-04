"""GET /services/guide/<name>: a read-only read of the Markdown files in lightnav's docs/guide (the parameter guide the viewer shows without internet)."""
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
GUIDE_NAME = "lightnav-guide.md"
GUIDE_MARKDOWN = "# lightnav の使い方\n\n### obstacle_monitor\n\n| `inflation_radius_m` | 0.3 | 0.5 | 障害物の周りの余白 | はい |\n"


class GuideTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.lightnav = self.root / "lightnav"
        self.guide = self.lightnav / "docs" / "guide"
        self.guide.mkdir(parents=True)
        self.environment = {
            "DRIVERS_DIR": self.directory.name, "LIGHTNAV_DIR": str(self.lightnav), "BAGS_DIR": self.directory.name, "PATH": "/bin",
        }

    def start_server(self):
        self.manager = manager_module.Manager(SERVICE_CONFIG, self.environment)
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

    def write_file(self, name=GUIDE_NAME, text=GUIDE_MARKDOWN):
        (self.guide / name).write_text(text)


class ReadGuideFileTests(GuideTestCase):
    def test_returns_the_text_as_it_is(self):
        self.write_file()
        self.start_server()
        status, body = self.request("GET", f"/services/guide/{GUIDE_NAME}")
        self.assertEqual(status, 200)
        self.assertEqual(body, {"name": GUIDE_NAME, "size_bytes": len(GUIDE_MARKDOWN.encode()), "text": GUIDE_MARKDOWN})

    def test_reads_another_markdown_file_with_digits_and_hyphens(self):
        self.write_file("map-2.md", "x")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/guide/map-2.md")[0], 200)

    def test_a_missing_file_is_404(self):
        self.start_server()
        status, body = self.request("GET", f"/services/guide/{GUIDE_NAME}")
        self.assertEqual(status, 404)
        self.assertIn("was not found", body["error"])

    def test_a_missing_directory_is_404_and_is_not_created(self):
        self.guide.rmdir()
        self.start_server()
        self.assertEqual(self.request("GET", f"/services/guide/{GUIDE_NAME}")[0], 404)
        self.assertFalse(self.guide.exists())

    def test_the_manager_starts_when_the_guide_directory_does_not_exist(self):
        self.guide.rmdir()
        self.start_server()

    def test_the_guide_is_read_from_docs_guide_under_lightnav(self):
        (self.lightnav / "docs" / "other").mkdir()
        (self.lightnav / "docs" / "other" / "x.md").write_text("elsewhere")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/guide/x.md")[0], 404)

    def test_the_waypoints_api_still_answers_409_for_a_missing_file(self):
        (self.lightnav / "data" / "waypoints").mkdir(parents=True)
        self.start_server()
        self.assertEqual(self.request("GET", "/services/waypoints/none.yaml")[0], 409)

    def test_refuses_names_that_leave_the_directory_or_are_not_plain_markdown_names(self):
        (self.guide.parent / "secret.md").write_text("secret")
        self.start_server()
        for path in (
            "/services/guide/..", "/services/guide/.", "/services/guide/..%2fsecret.md", "/services/guide/%2e%2e%2fsecret.md",
            "/services/guide/%2e%2e", "/services/guide/..%5csecret.md", "/services/guide/a%00.md", "/services/guide/.hidden.md",
            "/services/guide/notes.txt", "/services/guide/no_extension", "/services/guide/%2Fetc%2Fpasswd", "/services/guide/a%20b.md",
            "/services/guide/Upper.md", "/services/guide/under_score.md", "/services/guide/a.b.md", "/services/guide/" + "a" * 300 + ".md",
        ):
            with self.subTest(path=path):
                status, body = self.request("GET", path)
                self.assertEqual(status, 400, body)
                self.assertNotIn("secret", json.dumps(body))

    def test_a_path_without_a_name_or_with_more_than_one_segment_is_not_found(self):
        (self.guide.parent / "secret.md").write_text("secret")
        self.start_server()
        for path in ("/services/guide", "/services/guide/", "/services/guide/../secret.md", "/services/guide//etc/passwd", "/services/guide/sub/a.md"):
            with self.subTest(path=path):
                status, body = self.request("GET", path)
                self.assertEqual(status, 404, body)
                self.assertNotIn("secret", json.dumps(body))

    def test_the_manager_itself_refuses_a_name_with_a_directory_part_or_an_absolute_path(self):
        self.start_server()
        for name in ("../secret.md", "/etc/passwd", "sub/a.md", "..", "", "a.md\n", None):
            with self.subTest(name=name):
                with self.assertRaises(manager_module.InvalidRequestError):
                    self.manager.read_guide_file(name)

    def test_refuses_a_symbolic_link_that_points_outside(self):
        outside = self.root / "outside.md"
        outside.write_text("secret")
        os.symlink(outside, self.guide / "link.md")
        self.start_server()
        status, body = self.request("GET", "/services/guide/link.md")
        self.assertEqual(status, 409)
        self.assertNotIn("secret", json.dumps(body))

    def test_refuses_a_symbolic_link_that_points_inside_too(self):
        self.write_file("real.md")
        os.symlink(self.guide / "real.md", self.guide / "link.md")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/guide/link.md")[0], 409)

    def test_refuses_a_directory_and_a_named_pipe(self):
        (self.guide / "folder.md").mkdir()
        os.mkfifo(self.guide / "pipe.md")
        self.start_server()
        for name in ("folder.md", "pipe.md"):
            with self.subTest(name=name):
                self.assertEqual(self.request("GET", f"/services/guide/{name}")[0], 409)

    def test_refuses_a_file_that_is_too_large_and_accepts_one_at_the_limit(self):
        limit = manager_module.MAXIMUM_GUIDE_FILE_BYTES
        self.write_file("limit.md", "#" * limit)
        self.write_file("over.md", "#" * (limit + 1))
        self.start_server()
        self.assertEqual(self.request("GET", "/services/guide/limit.md")[0], 200)
        status, body = self.request("GET", "/services/guide/over.md")
        self.assertEqual(status, 409)
        self.assertIn("too large", body["error"])

    def test_refuses_a_file_that_is_not_utf8(self):
        (self.guide / "binary.md").write_bytes(b"\xff\xfe\x00")
        self.start_server()
        self.assertEqual(self.request("GET", "/services/guide/binary.md")[0], 409)


class GuideRequestRuleTests(GuideTestCase):
    def test_only_get_is_accepted_and_nothing_is_written_or_deleted(self):
        self.write_file()
        self.start_server()
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            for path in ("/services/guide", f"/services/guide/{GUIDE_NAME}"):
                with self.subTest(method=method, path=path):
                    self.assertEqual(self.request(method, path)[0], 405)
        self.assertEqual((self.guide / GUIDE_NAME).read_text(), GUIDE_MARKDOWN)
        self.assertEqual(sorted(path.name for path in self.guide.iterdir()), [GUIDE_NAME])

    def test_the_same_header_and_host_checks_as_the_other_requests(self):
        self.write_file()
        self.start_server()
        path = f"/services/guide/{GUIDE_NAME}"
        self.assertEqual(self.request("GET", path, headers={})[0], 400)
        self.assertEqual(self.request("GET", path, headers={**HEADERS, "Host": "example.test"})[0], 403)

    def test_a_body_or_a_query_is_refused(self):
        self.write_file()
        self.start_server()
        path = f"/services/guide/{GUIDE_NAME}"
        self.assertEqual(self.request("GET", path, body="x")[0], 400)
        self.assertEqual(self.request("GET", f"{path}?name=x.md")[0], 400)


if __name__ == "__main__":
    unittest.main()
