"""Saved maps (lightweight-nav-stack#134): save with a name or overwrite, the read-only list of data/maps, and use_map."""
import importlib.util
import json
import os
import subprocess
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

module_specification = importlib.util.spec_from_file_location("manager", Path(__file__).with_name("manager.py"))
manager_module = importlib.util.module_from_spec(module_specification)
module_specification.loader.exec_module(manager_module)
SERVICE_CONFIG = manager_module.load_config(Path(__file__).with_name("services.json"))
HEADERS = {"X-Requested-With": "tsukuchalle-viewer"}
JSON_HEADERS = {**HEADERS, "Content-Type": "application/json"}
MAPPING_STATUS = {"running": True, "mode": "mapping", "started_at": "t0"}
LOCALIZATION_STATUS = {"running": True, "mode": "localization", "started_at": "t0"}


def save_map_output(*, success, message, saved_directory):
    return (
        "requester: making request: lightnav_msgs.srv.SaveMap_Request(name='', overwrite=False)\n\nresponse:\n"
        f"lightnav_msgs.srv.SaveMap_Response(success={success}, message={message!r}, saved_directory={saved_directory!r})\n"
    )


def use_map_output(*, success, message, replaced_directory):
    return f"response:\nlightnav_msgs.srv.UseMap_Response(success={success}, message={message!r}, replaced_directory={replaced_directory!r})\n"


class SavedMapsDirectoryTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.lightnav = Path(self.directory.name) / "lightnav"
        self.maps = self.lightnav / "data" / "maps"
        self.maps.mkdir(parents=True)
        self.environment = {"DRIVERS_DIR": self.directory.name, "LIGHTNAV_DIR": str(self.lightnav), "BAGS_DIR": self.directory.name, "PATH": "/bin"}
        self.manager = manager_module.Manager(SERVICE_CONFIG, self.environment)

    def make_map(self, name, *, modified_at=None, files=("map.pcd", "map.yaml", "trajectory.csv")):
        path = self.maps / name
        path.mkdir()
        for file in files:
            (path / file).write_text("x")
        if modified_at is not None:
            os.utime(path, (modified_at, modified_at))
        return path


class ParseSaveMapOptionsTests(unittest.TestCase):
    def test_accepts_a_name_or_overwrite_or_neither(self):
        for body, expected in (
            ({"name": "course_A-1", "overwrite": False}, ("course_A-1", False)),
            ({"name": "", "overwrite": False}, ("", False)),
            ({"name": "", "overwrite": True}, ("", True)),
            ({"name": "1" * 64, "overwrite": False}, ("1" * 64, False)),
        ):
            with self.subTest(body=body):
                options = manager_module.parse_save_map_options(json.dumps(body).encode())
                self.assertEqual((options.name, options.should_overwrite), expected)

    def test_refuses_what_lightnav_refuses_and_any_other_shape(self):
        for body in (
            {"name": "course", "overwrite": True},  # a name with overwrite: lightnav refuses it too
            {"name": "a b", "overwrite": False}, {"name": "../map", "overwrite": False}, {"name": ".saving-x", "overwrite": False},
            {"name": "x" * 65, "overwrite": False}, {"name": "地図", "overwrite": False}, {"name": "a/b", "overwrite": False},
            {"name": "a'b", "overwrite": False}, {"name": 1, "overwrite": False}, {"name": "a", "overwrite": "false"},
            {"name": "a"}, {"overwrite": False}, {"name": "a", "overwrite": False, "extra": 1}, ["a"], "a",
        ):
            with self.subTest(body=body), self.assertRaises(manager_module.InvalidRequestError):
                manager_module.parse_save_map_options(json.dumps(body).encode())
        with self.assertRaises(manager_module.InvalidRequestError):
            manager_module.parse_save_map_options(b"\xff")

    def test_a_trailing_newline_is_not_a_valid_name(self):
        with self.assertRaises(manager_module.InvalidRequestError):
            manager_module.parse_save_map_options(json.dumps({"name": "course\n", "overwrite": False}).encode())


class ParseServiceResponseTests(unittest.TestCase):
    def test_reads_the_third_field_apart_from_the_message(self):
        output = save_map_output(success=True, message="saved 5 keyframes to /data/maps/course; loop closures: 2; 3.0 s", saved_directory="/data/maps/course")
        result = manager_module.parse_save_map_output(output)
        self.assertEqual((result.is_success, result.message, result.saved_directory, result.loop_closures),
                         (True, "saved 5 keyframes to /data/maps/course; loop closures: 2; 3.0 s", "/data/maps/course", "2"))

    def test_a_message_that_looks_like_the_next_field_stays_in_the_message(self):
        tricky = "it's done', saved_directory='/elsewhere"
        output = save_map_output(success=False, message=tricky, saved_directory="")
        result = manager_module.parse_save_map_output(output)
        self.assertEqual((result.message, result.saved_directory), (tricky, None))

    def test_escapes_and_double_quoted_reprs_are_undone(self):
        for message in ("line one\nline two", "can't converge", "it's \"quoted\"", "日本語", "back\\slash"):
            with self.subTest(message=message):
                result = manager_module.parse_save_map_output(save_map_output(success=False, message=message, saved_directory="/data/maps/.saving-x"))
                self.assertEqual((result.message, result.saved_directory), (message, "/data/maps/.saving-x"))

    def test_the_trigger_response_still_reads_without_a_saved_directory(self):
        result = manager_module.parse_save_map_output("response:\nstd_srvs.srv.Trigger_Response(success=True, message='map already saved (no keyframe added since): /data/maps/map-20261203-1530')\n")
        self.assertEqual((result.is_success, result.saved_directory), (True, None))

    def test_unparseable_outputs_are_failures(self):
        for output in ("", "success=True, message='x'", "Response(success=True, message='x', saved_directory=)", "Response(success=True, message='x)"):
            with self.subTest(output=output):
                self.assertFalse(manager_module.parse_save_map_output(output).is_success)


class SaveMapWithOptionsTests(SavedMapsDirectoryTestCase):
    def start_with(self, run, options, *, output=None):
        run.return_value = Mock(stdout=output if output is not None else save_map_output(success=True, message="saved; loop closures: 3", saved_directory="/data/maps/course"))
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
            return self.manager.start_save_map(options)

    @patch.object(manager_module, "run")
    def test_calls_save_map_with_options_with_a_quoted_request(self, run):
        self.start_with(run, manager_module.SaveMapOptions(name="123", should_overwrite=False)).join()
        script = run.call_args.args[0][9]
        self.assertIn("from lightnav_msgs.srv import SaveMap", script)
        self.assertIn('create_client(SaveMap, "/localization_node/save_map_with_options")', script)
        self.assertIn(
            "timeout -s KILL 900 ros2 service call /localization_node/save_map_with_options lightnav_msgs/srv/SaveMap \"{name: '123', overwrite: false}\"",
            script)
        self.assertLess(script.index("wait_for_service"), script.index("ros2 service call"))

    @patch.object(manager_module, "run")
    def test_overwrite_and_an_empty_name(self, run):
        self.start_with(run, manager_module.SaveMapOptions(name="", should_overwrite=True)).join()
        self.assertIn("\"{name: '', overwrite: true}\"", run.call_args.args[0][9])

    @patch.object(manager_module, "run")
    def test_the_saved_directory_is_in_the_state(self, run):
        self.start_with(run, manager_module.SaveMapOptions(name="course", should_overwrite=False)).join()
        state = self.manager.save_map_job.snapshot()
        self.assertEqual((state["state"], state["saved_directory"], state["loop_closures"]), ("succeeded", "/data/maps/course", "3"))

    @patch.object(manager_module, "run")
    def test_a_failure_keeps_the_directory_that_holds_what_was_written(self, run):
        output = save_map_output(success=False, message="the map was saved in /data/maps/.saving-x but could not replace the active map", saved_directory="/data/maps/.saving-x")
        self.start_with(run, manager_module.SaveMapOptions(name="", should_overwrite=True), output=output).join()
        state = self.manager.save_map_job.snapshot()
        self.assertEqual((state["state"], state["saved_directory"]), ("failed", "/data/maps/.saving-x"))

    @patch.object(manager_module, "run")
    def test_the_service_not_found_message_names_the_service(self, run):
        run.side_effect = subprocess.CalledProcessError(manager_module.SERVICE_NOT_FOUND_EXIT_CODE, "docker")
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
            self.manager.start_save_map(manager_module.SaveMapOptions(name="", should_overwrite=False)).join()
        self.assertIn("save_map_with_options service not found", self.manager.save_map_job.snapshot()["message"])

    @patch.object(manager_module, "run")
    def test_a_name_that_is_already_taken_is_refused_before_saving(self, run):
        # lightnav refuses it too, but only after the call: the stop dialog would then offer to stop without loop closures.
        for existing in ("course", ".hidden-is-not-a-name"):
            self.make_map(existing)
        with self.assertRaises(manager_module.ConflictError) as raised:
            self.start_with(run, manager_module.SaveMapOptions(name="course", should_overwrite=False))
        self.assertIn("course", str(raised.exception))
        (self.maps / "a_file").write_text("x")
        with self.assertRaises(manager_module.ConflictError):
            self.start_with(run, manager_module.SaveMapOptions(name="a_file", should_overwrite=False))
        run.assert_not_called()
        self.assertEqual(self.manager.save_map_job.snapshot()["state"], "idle")

    @patch.object(manager_module, "run")
    def test_without_options_the_trigger_is_called_as_before(self, run):
        run.return_value = Mock(stdout="response:\nstd_srvs.srv.Trigger_Response(success=True, message='saved')\n")
        with patch.object(self.manager, "status", return_value=MAPPING_STATUS):
            self.manager.start_save_map().join()
        self.assertIn("ros2 service call /localization_node/save_map std_srvs/srv/Trigger", run.call_args.args[0][9])
        self.assertIsNone(self.manager.save_map_job.snapshot()["saved_directory"])


class ListSavedMapsTests(SavedMapsDirectoryTestCase):
    def test_lists_valid_directories_newest_first_with_the_replaced_ones_marked(self):
        self.make_map("map-20261203-1530", modified_at=1_000)
        self.make_map("course_A", modified_at=3_000)
        self.make_map("map-20261203-1600-replaced", modified_at=2_000)
        result = self.manager.list_saved_maps()
        self.assertEqual([(entry["name"], entry["is_replaced"]) for entry in result["maps"]],
                         [("course_A", False), ("map-20261203-1600-replaced", True), ("map-20261203-1530", False)])
        self.assertRegex(result["maps"][0]["modified_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_says_whether_the_map_files_are_there(self):
        self.make_map("complete")
        self.make_map("no_yaml", files=("map.pcd",))
        self.make_map("empty", files=())
        entries = {entry["name"]: entry for entry in self.manager.list_saved_maps()["maps"]}
        self.assertEqual({name: (entry["has_map_pcd"], entry["has_map_yaml"]) for name, entry in entries.items()},
                         {"complete": (True, True), "no_yaml": (True, False), "empty": (False, False)})

    def test_a_linked_map_file_does_not_count(self):
        path = self.make_map("linked", files=())
        (path / "map.pcd").symlink_to(Path(self.directory.name) / "outside.pcd")
        self.assertFalse(self.manager.list_saved_maps()["maps"][0]["has_map_pcd"])

    def test_leaves_out_work_directories_files_links_and_invalid_names(self):
        self.make_map("kept")
        for name in (".saving-map-20261203-1530", ".using-map-20261203-1530", "with space", "x" * 65):
            self.make_map(name)
        (self.maps / "a_file").write_text("x")
        (self.maps / "a_link").symlink_to(self.maps / "kept")
        self.assertEqual([entry["name"] for entry in self.manager.list_saved_maps()["maps"]], ["kept"])

    def test_a_missing_directory_is_a_conflict(self):
        self.maps.rmdir()
        with self.assertRaises(manager_module.ConflictError):
            self.manager.list_saved_maps()

    def test_the_list_is_limited(self):
        for index in range(manager_module.MAXIMUM_LISTED_SAVED_MAPS + 3):
            self.make_map(f"m{index}", files=())
        self.assertEqual(len(self.manager.list_saved_maps()["maps"]), manager_module.MAXIMUM_LISTED_SAVED_MAPS)


class UseMapTests(SavedMapsDirectoryTestCase):
    def use_with(self, run, name="course", *, status=LOCALIZATION_STATUS, output=None):
        run.return_value = Mock(stdout=output if output is not None else use_map_output(
            success=True, message="using the saved map course: reloaded", replaced_directory="/data/maps/map-20261204-1000-replaced"))
        with patch.object(self.manager, "status", return_value=status):
            return self.manager.use_map(name)

    @patch.object(manager_module, "run")
    def test_calls_use_map_in_the_container_and_returns_the_result(self, run):
        result = self.use_with(run)
        self.assertEqual(result, {"ok": True, "message": "using the saved map course: reloaded", "replaced_directory": "/data/maps/map-20261204-1000-replaced"})
        arguments, keywords = run.call_args.args[0], run.call_args.kwargs
        self.assertEqual(arguments[:9], ["docker", "compose", "--project-directory", str(self.lightnav), "exec", "-T", "localization", "bash", "-lc"])
        script = arguments[9]
        self.assertIn("from lightnav_msgs.srv import UseMap", script)
        self.assertIn(f"timeout -s KILL {manager_module.USE_MAP_TIMEOUT_SECONDS} ros2 service call /localization_node/use_map lightnav_msgs/srv/UseMap \"{{name: 'course'}}\"", script)
        # nginx cuts a request after 180 s: the whole call ends before that.
        self.assertLess(keywords["timeout"], 180)

    @patch.object(manager_module, "run")
    def test_refused_while_mapping_stopped_or_unknown(self, run):
        for status, expected in (
            (MAPPING_STATUS, "mapping"), ({"running": False, "mode": None, "started_at": None}, "not running"),
            ({"running": True, "mode": None, "started_at": "t0"}, "localization mode"),
        ):
            with self.subTest(status=status), self.assertRaises(manager_module.ConflictError) as raised:
                self.use_with(run, status=status)
            self.assertIn(expected, str(raised.exception))
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_an_invalid_name_is_refused_before_anything_runs(self, run):
        for name in ("", "../map", ".saving-x", "a b", "x" * 65, None, 3):
            with self.subTest(name=name), self.assertRaises(manager_module.InvalidRequestError):
                self.use_with(run, name)
        run.assert_not_called()

    @patch.object(manager_module, "run")
    def test_a_refusal_of_lightnav_is_a_conflict_with_its_message(self, run):
        output = use_map_output(success=False, message="no saved map named course in /data/maps", replaced_directory="")
        with self.assertRaises(manager_module.ConflictError) as raised:
            self.use_with(run, output=output)
        self.assertEqual(str(raised.exception), "no saved map named course in /data/maps")

    @patch.object(manager_module, "run")
    def test_call_failures_are_service_call_errors(self, run):
        for error, expected in (
            (subprocess.TimeoutExpired("docker", 1), "no response within"),
            (subprocess.CalledProcessError(manager_module.RESPONSE_TIMED_OUT_EXIT_CODE, "docker"), "no response within"),
            (subprocess.CalledProcessError(manager_module.SERVICE_NOT_FOUND_EXIT_CODE, "docker"), "use_map service not found"),
            (subprocess.CalledProcessError(1, "docker"), "exit code 1"),
        ):
            with self.subTest(error=error):
                run.side_effect = error
                with patch.object(self.manager, "status", return_value=LOCALIZATION_STATUS), self.assertRaises(manager_module.ServiceCallError) as raised:
                    self.manager.use_map("course")
                self.assertIn(expected, str(raised.exception))

    @patch.object(manager_module, "run")
    def test_an_unreadable_response_is_a_service_call_error(self, run):
        with self.assertRaises(manager_module.ServiceCallError):
            self.use_with(run, output="Traceback (most recent call last):\n")

    @patch.object(manager_module, "run")
    def test_the_checks_hold_the_action_lock_and_the_call_does_not(self, run):
        # The call can take up to minutes: holding the lock through it would hold up drive, teleop and the others.
        lock_held_at_status, lock_held_at_call = [], []
        def status(key):
            lock_held_at_status.append(manager_module.ACTION_LOCK.locked())
            return LOCALIZATION_STATUS
        def call(arguments, **keywords):
            lock_held_at_call.append(manager_module.ACTION_LOCK.locked())
            return Mock(stdout=use_map_output(success=True, message="reloaded", replaced_directory=""))
        run.side_effect = call
        with patch.object(self.manager, "status", side_effect=status):
            self.manager.use_map("course")
        self.assertEqual(lock_held_at_status, [True])
        self.assertEqual(lock_held_at_call, [False])
        self.assertFalse(manager_module.ACTION_LOCK.locked())

    @patch.object(manager_module, "run")
    def test_while_it_runs_localization_start_stop_and_another_use_map_are_refused_but_other_services_are_not(self, run):
        refusals = {}
        def call(arguments, **keywords):
            if "exec" not in arguments:
                return Mock(stdout="")
            for label, attempt in (
                ("stop", lambda: self.manager.action(manager_module.LOCALIZATION_ID, "stop")),
                ("start", lambda: self.manager.action(manager_module.LOCALIZATION_ID, "start")),
                ("use_map", lambda: self.manager.use_map("other")),
            ):
                try:
                    attempt()
                except manager_module.ConflictError as error:
                    refusals[label] = str(error)
            self.manager.action("drive", "stop")
            return Mock(stdout=use_map_output(success=True, message="reloaded", replaced_directory=""))
        run.side_effect = call
        with patch.object(self.manager, "status", return_value=LOCALIZATION_STATUS):
            self.manager.use_map("course")
        self.assertEqual(set(refusals), {"stop", "start", "use_map"})
        for message in refusals.values():
            self.assertIn("use_map", message)
        self.assertIn(["stop", "drive"], [call_arguments.args[0][-2:] for call_arguments in run.call_args_list])

    @patch.object(manager_module, "run")
    def test_the_mark_is_cleared_after_a_failure_or_a_refusal(self, run):
        run.side_effect = subprocess.TimeoutExpired("docker", 1)
        with patch.object(self.manager, "status", return_value=LOCALIZATION_STATUS), self.assertRaises(manager_module.ServiceCallError):
            self.manager.use_map("course")
        self.assertFalse(self.manager.use_map_running.locked())
        with self.assertRaises(manager_module.ConflictError):
            self.use_with(run, status=MAPPING_STATUS)
        self.assertFalse(self.manager.use_map_running.locked())
        run.side_effect = None
        self.assertTrue(self.use_with(run)["ok"])
        self.assertFalse(self.manager.use_map_running.locked())


class SavedMapsRequestTests(SavedMapsDirectoryTestCase):
    def setUp(self):
        super().setUp()
        manager_module.Handler.manager = self.manager
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), manager_module.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def request(self, method, path, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        connection.request(method, path, body=body, headers=HEADERS if headers is None else headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, json.loads(data)

    def test_get_maps_lists_the_saved_maps(self):
        self.make_map("course")
        status, body = self.request("GET", "/services/maps")
        self.assertEqual((status, [entry["name"] for entry in body["maps"]]), (200, ["course"]))

    def test_maps_is_read_only_and_has_no_sub_path(self):
        self.assertEqual(self.request("POST", "/services/maps")[0], 405)
        self.assertEqual(self.request("DELETE", "/services/maps")[0], 405)
        self.assertEqual(self.request("GET", "/services/maps/course")[0], 404)
        self.assertEqual(self.request("GET", "/services/maps", body="{}", headers=JSON_HEADERS)[0], 400)

    def test_a_missing_maps_directory_is_409(self):
        self.maps.rmdir()
        self.assertEqual(self.request("GET", "/services/maps")[0], 409)

    def test_save_map_with_a_body_passes_the_options(self):
        with patch.object(self.manager, "start_save_map") as start_save_map:
            status, _ = self.request("POST", "/services/localization/save_map", json.dumps({"name": "course", "overwrite": False}), JSON_HEADERS)
        self.assertEqual(status, 202)
        start_save_map.assert_called_once_with(manager_module.SaveMapOptions(name="course", should_overwrite=False))

    def test_save_map_with_an_invalid_body_is_400(self):
        with patch.object(self.manager, "start_save_map") as start_save_map:
            for body in ({"name": "a b", "overwrite": False}, {"name": "course", "overwrite": True}):
                with self.subTest(body=body):
                    self.assertEqual(self.request("POST", "/services/localization/save_map", json.dumps(body), JSON_HEADERS)[0], 400)
        start_save_map.assert_not_called()

    def test_use_map_answers_the_result(self):
        result = {"ok": True, "message": "using", "replaced_directory": "/data/maps/x-replaced"}
        with patch.object(self.manager, "use_map", return_value=result) as use_map:
            status, body = self.request("POST", "/services/localization/use_map", json.dumps({"name": "course"}), JSON_HEADERS)
        self.assertEqual((status, body), (200, result))
        use_map.assert_called_once_with("course")

    def test_use_map_errors(self):
        for side_effect, expected in (
            (manager_module.ConflictError("use_map is refused while mapping"), 409),
            (manager_module.ServiceCallError("no response within 120 s"), 502),
        ):
            with self.subTest(side_effect=side_effect), patch.object(self.manager, "use_map", side_effect=side_effect):
                status, body = self.request("POST", "/services/localization/use_map", json.dumps({"name": "course"}), JSON_HEADERS)
            self.assertEqual((status, body), (expected, {"error": str(side_effect)}))

    def test_use_map_needs_exactly_a_name(self):
        with patch.object(self.manager, "use_map") as use_map:
            for body, headers in ((None, HEADERS), (json.dumps({"name": "a", "x": 1}), JSON_HEADERS), (json.dumps(["a"]), JSON_HEADERS), (json.dumps({"name": "a b"}), JSON_HEADERS)):
                with self.subTest(body=body):
                    self.assertEqual(self.request("POST", "/services/localization/use_map", body, headers)[0], 400)
            self.assertEqual(self.request("GET", "/services/localization/use_map")[0], 405)
            self.assertEqual(self.request("POST", "/services/drive/use_map", json.dumps({"name": "a"}), JSON_HEADERS)[0], 404)
        use_map.assert_not_called()

    def test_the_handler_leaves_the_action_lock_to_use_map(self):
        # Manager.use_map takes the lock for its checks only; the handler must not hold it around the whole call.
        lock_was_free = []
        def use_map(name):
            lock_was_free.append(not manager_module.ACTION_LOCK.locked())
            return {"ok": True, "message": "", "replaced_directory": ""}
        with patch.object(self.manager, "use_map", side_effect=use_map):
            self.request("POST", "/services/localization/use_map", json.dumps({"name": "course"}), JSON_HEADERS)
        self.assertEqual(lock_was_free, [True])


if __name__ == "__main__": unittest.main()
