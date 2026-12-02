import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import nav_config  # noqa: E402

ITEMS = nav_config.load_items()
ITEMS_BY_KEY = {item.key: item for item in ITEMS}

ROBOT_YAML = """# Parameters of the nodes.
# A comment that must survive.

safety_gate_node:
  ros__parameters:
    v_max_ceiling: 0.8
    w_max_ceiling: 0.6

obstacle_monitor:
  ros__parameters:
    # TF comes from the description container.
    base_frame: base_footprint
    # Issue #1: stop 0.3 m ahead.
    stop_zone_x_m: 0.3   # tentative
    inflation_radius_m: 0.3

controller_node:
  ros__parameters:
    # First runs only.
    v_max: 0.3
    w_max: 0.4
    max_path_deviation_m: 1.5
    grid_frame: base_footprint

localization_node:
  ros__parameters:
    map_gate_rotation_rad: 2.0
"""


OVERLAY = """# Written by the tsukuchalle viewer (Issue #27).

controller_node:
  ros__parameters:
    v_max: 0.5   # night run
    w_max: 0.45

obstacle_monitor:
  ros__parameters:
    stop_zone_x_m: 0.4
"""
HEADER = nav_config.OVERLAY_HEADER


def change(node, name, value):
    return nav_config.NavConfigChange(item=ITEMS_BY_KEY[(node, name)], value=value)


def body(changes, base="0" * 64):
    return json.dumps({"base_sha256": base, "changes": [{"node": n, "name": k, "value": v} for n, k, v in changes]}).encode()


class AllowlistTests(unittest.TestCase):
    def test_every_item_is_well_formed_and_unique(self):
        self.assertEqual(len(ITEMS), len(ITEMS_BY_KEY))
        for item in ITEMS:
            self.assertLessEqual(item.minimum, item.maximum)
            self.assertEqual(item.value_type == "integer", item.decimals == 0)

    def test_the_safety_gate_ceiling_and_read_only_parameters_are_not_writable(self):
        names = {item.name for item in ITEMS}
        for forbidden in ("v_max_ceiling", "w_max_ceiling", "local_plan_enabled", "grid_frame", "max_path_deviation_m", "memory_max_range_m", "use_sim_time"):
            self.assertNotIn(forbidden, names)
        self.assertEqual(ITEMS_BY_KEY[("controller_node", "v_max")].maximum, 0.8)


class ParseSaveRequestTests(unittest.TestCase):
    def test_a_valid_request(self):
        request = nav_config.parse_save_request(body([("controller_node", "v_max", 0.5), ("controller_node", "arc_candidate_count", 21)]), ITEMS)
        self.assertEqual([(c.item.name, c.value) for c in request.changes], [("v_max", 0.5), ("arc_candidate_count", 21)])

    def test_invalid_requests(self):
        cases = {
            "not json": b"{",
            "extra key": json.dumps({"base_sha256": "0" * 64, "changes": [], "path": "/x"}).encode(),
            "bad hash": json.dumps({"base_sha256": "xyz", "changes": [{"node": "a", "name": "b", "value": 1}]}).encode(),
            "empty changes": body([]),
            "unknown node": body([("safety_gate_node", "v_max_ceiling", 0.8)]),
            "unknown name": body([("controller_node", "local_plan_enabled", 1)]),
            "node and name swapped": body([("v_max", "controller_node", 0.5)]),
            "duplicate": body([("controller_node", "v_max", 0.5), ("controller_node", "v_max", 0.4)]),
            "string value": body([("controller_node", "v_max", "0.5")]),
            "bool value": body([("controller_node", "v_max", True)]),
            "above the maximum": body([("controller_node", "v_max", 0.9)]),
            "below the minimum": body([("controller_node", "v_max", -0.1)]),
            "zero where it is refused": body([("controller_node", "v_max", 0)]),
            "too many decimals": body([("controller_node", "v_max", 0.123)]),
            "float for an integer": body([("controller_node", "arc_candidate_count", 15.5)]),
            "integer out of range": body([("controller_node", "arc_candidate_count", 100)]),
            "NaN": b'{"base_sha256": "' + b"0" * 64 + b'", "changes": [{"node": "controller_node", "name": "v_max", "value": NaN}]}',
            "not a list": json.dumps({"base_sha256": "0" * 64, "changes": {}}).encode(),
        }
        for label, payload in cases.items():
            with self.subTest(label), self.assertRaises(nav_config.NavConfigRequestError):
                nav_config.parse_save_request(payload, ITEMS)

    def test_zero_is_accepted_where_it_is_allowed(self):
        request = nav_config.parse_save_request(body([("obstacle_monitor", "inflation_radius_m", 0)]), ITEMS)
        self.assertEqual(request.changes[0].value, 0.0)

    def test_too_many_changes(self):
        many = [("controller_node", "v_max", 0.5)] * 33
        with self.assertRaises(nav_config.NavConfigRequestError):
            nav_config.parse_save_request(body(many), ITEMS)


class ReadValuesTests(unittest.TestCase):
    def test_robot_yaml_values_are_read_and_the_rest_is_none(self):
        values, sources, unreadable = nav_config.read_values(ROBOT_YAML, None, ITEMS)
        self.assertEqual(values["obstacle_monitor"]["stop_zone_x_m"], 0.3)
        self.assertEqual(sources["obstacle_monitor"]["stop_zone_x_m"], "robot.yaml")
        self.assertIsNone(values["controller_node"]["v_avoid"])
        self.assertIsNone(sources["controller_node"]["v_avoid"])
        self.assertEqual(unreadable, [])

    def test_robot_local_yaml_wins_and_the_source_says_where_each_value_comes_from(self):
        values, sources, _ = nav_config.read_values(ROBOT_YAML, OVERLAY, ITEMS)
        self.assertEqual((values["controller_node"]["v_max"], sources["controller_node"]["v_max"]), (0.5, "robot.local.yaml"))
        self.assertEqual((values["controller_node"]["w_max"], sources["controller_node"]["w_max"]), (0.45, "robot.local.yaml"))
        self.assertEqual((values["obstacle_monitor"]["stop_zone_x_m"], sources["obstacle_monitor"]["stop_zone_x_m"]), (0.4, "robot.local.yaml"))
        self.assertEqual((values["obstacle_monitor"]["inflation_radius_m"], sources["obstacle_monitor"]["inflation_radius_m"]), (0.3, "robot.yaml"))

    def test_a_robot_yaml_value_that_is_not_a_plain_number_is_unreadable_unless_the_overlay_sets_it(self):
        text = ROBOT_YAML.replace("v_max: 0.3", "v_max: !!float '0.3'")
        values, _, unreadable = nav_config.read_values(text, None, ITEMS)
        self.assertIsNone(values["controller_node"]["v_max"])
        self.assertEqual(unreadable, ["controller_node.v_max"])
        values, sources, unreadable = nav_config.read_values(text, OVERLAY, ITEMS)
        self.assertEqual((values["controller_node"]["v_max"], sources["controller_node"]["v_max"], unreadable), (0.5, "robot.local.yaml", []))


class OverlayLayoutTests(unittest.TestCase):
    def test_what_the_viewer_writes_is_accepted(self):
        nav_config.check_overlay(nav_config.split_lines(OVERLAY), ITEMS)
        nav_config.check_overlay(nav_config.split_lines(HEADER), ITEMS)
        nav_config.check_overlay([], ITEMS)

    def test_anything_else_is_refused_when_it_is_read(self):
        layouts = {
            "quoted key": 'controller_node:\n  ros__parameters:\n    "v_max": 0.3\n',
            "explicit key": "controller_node:\n  ros__parameters:\n    ? v_max\n    : 0.3\n",
            "tab after the key": "controller_node:\n  ros__parameters:\n    v_max:\t0.3\n",
            "tab indent": "controller_node:\n\tros__parameters:\n\t\tv_max: 0.3\n",
            "wildcard section": "/**:\n  ros__parameters:\n    v_max: 0.3\n",
            "slash node": "/controller_node:\n  ros__parameters:\n    v_max: 0.3\n",
            "node twice": OVERLAY + "controller_node:\n  ros__parameters:\n    arc_length_m: 1.0\n",
            "key twice": OVERLAY.replace("    w_max: 0.45\n", "    w_max: 0.45\n    v_max: 0.6\n"),
            "key outside the allowlist": "controller_node:\n  ros__parameters:\n    v_min: 0.1\n",
            "node outside the allowlist": "safety_gate_node:\n  ros__parameters:\n    v_max_ceiling: 0.8\n",
            "flow parameters": "controller_node:\n  ros__parameters: {v_max: 0.3}\n",
            "flow node": "controller_node: {ros__parameters: {v_max: 0.3}}\n",
            "anchor": "controller_node:\n  ros__parameters:\n    v_max: &speed 0.3\n",
            "quoted value": "controller_node:\n  ros__parameters:\n    v_max: '0.3'\n",
            "not a number": "controller_node:\n  ros__parameters:\n    v_max: fast\n",
            "node without parameters": "controller_node:\nobstacle_monitor:\n  ros__parameters:\n    stop_zone_x_m: 0.3\n",
            "parameters twice": "controller_node:\n  ros__parameters:\n  ros__parameters:\n",
            "wrong indent": "controller_node:\n  ros__parameters:\n      v_max: 0.3\n",
            "document marker": "---\n" + OVERLAY,
            "other text": "hello\n",
        }
        for label, text in layouts.items():
            with self.subTest(label), self.assertRaises(nav_config.NavConfigFileError):
                nav_config.read_values(ROBOT_YAML, text, ITEMS)
            with self.subTest(label + " (save)"), self.assertRaises(nav_config.NavConfigFileError):
                nav_config.apply_changes(ROBOT_YAML, text, [change("controller_node", "arc_length_m", 1.0)], ITEMS)

    def test_a_tab_in_robot_yaml_is_refused(self):
        with self.assertRaises(nav_config.NavConfigFileError):
            nav_config.read_values("controller_node:\n\tros__parameters:\n\t\tv_max: 0.3\n", None, ITEMS)


class EditTests(unittest.TestCase):
    def edit(self, changes, overlay=None, base=ROBOT_YAML):
        return nav_config.apply_changes(base, overlay, [change(*entry) for entry in changes], ITEMS)

    def test_a_missing_overlay_is_created_with_a_header_and_robot_yaml_is_not_touched(self):
        new_text, applied = self.edit([("controller_node", "v_max", 0.5), ("obstacle_monitor", "stop_zone_x_m", 0.4)])
        self.assertEqual(new_text, HEADER + "\ncontroller_node:\n  ros__parameters:\n    v_max: 0.50\n\nobstacle_monitor:\n  ros__parameters:\n    stop_zone_x_m: 0.40\n")
        self.assertEqual([(a.before, a.before_source, a.after) for a in applied], [(0.3, "robot.yaml", 0.5), (0.3, "robot.yaml", 0.4)])

    def test_replacing_a_value_in_the_overlay_keeps_the_comments_and_every_other_line(self):
        new_text, applied = self.edit([("controller_node", "v_max", 0.6)], overlay=OVERLAY)
        self.assertEqual(new_text, OVERLAY.replace("v_max: 0.5   # night run", "v_max: 0.60   # night run"))
        self.assertEqual((applied[0].before, applied[0].before_source), (0.5, "robot.local.yaml"))

    def test_a_missing_key_is_added_after_the_last_key_of_its_block(self):
        new_text, applied = self.edit([("controller_node", "v_avoid", 0.2)], overlay=OVERLAY)
        self.assertIn("    w_max: 0.45\n    v_avoid: 0.20\n\nobstacle_monitor:", new_text)
        self.assertEqual((applied[0].before, applied[0].before_source), (None, None))

    def test_a_missing_node_section_is_appended(self):
        new_text, _ = self.edit([("lightnav_mission", "default_arrival_radius_m", 0.5)], overlay=OVERLAY)
        self.assertTrue(new_text.startswith(OVERLAY))
        self.assertTrue(new_text.endswith("\nlightnav_mission:\n  ros__parameters:\n    default_arrival_radius_m: 0.50\n"))

    def test_a_float_is_always_written_with_a_decimal_point_and_an_integer_without(self):
        new_text, _ = self.edit([("controller_node", "v_max", 0.8), ("obstacle_monitor", "inflation_radius_m", 1), ("controller_node", "arc_candidate_count", 21)])
        self.assertIn("    v_max: 0.80\n", new_text)
        self.assertIn("    inflation_radius_m: 1.00\n", new_text)
        self.assertIn("    arc_candidate_count: 21\n", new_text)

    def test_a_value_already_in_effect_is_not_written_but_an_integer_for_a_double_is_corrected(self):
        _, nothing = self.edit([("controller_node", "v_max", 0.3)])
        self.assertEqual(nothing, [])
        new_text, applied = self.edit([("controller_node", "v_max", 0.3), ("controller_node", "w_max", 0.5)])
        self.assertNotIn("v_max", new_text)
        self.assertEqual([a.item.name for a in applied], ["w_max"])
        new_text, applied = self.edit([("controller_node", "v_max", 1.0)], base=ROBOT_YAML.replace("v_max: 0.3", "v_max: 1"))
        self.assertEqual([a.item.name for a in applied], ["v_max"])
        self.assertIn("    v_max: 1.00\n", new_text)

    def test_the_diff_is_the_overlay_only(self):
        new_text, _ = self.edit([("controller_node", "v_max", 0.6)], overlay=OVERLAY)
        diff = nav_config.make_diff(OVERLAY, new_text)
        self.assertIn("--- robot.local.yaml", diff)
        self.assertIn("-    v_max: 0.5   # night run\n+    v_max: 0.60   # night run\n", diff)

    def test_a_change_the_base_cannot_be_read_for_is_refused_only_for_that_key(self):
        base = ROBOT_YAML.replace("v_max: 0.3", "v_max: '0.3'")
        with self.assertRaises(nav_config.NavConfigFileError):
            self.edit([("controller_node", "v_max", 0.5)], base=base)
        self.edit([("controller_node", "w_max", 0.5)], base=base)


class RelationTests(unittest.TestCase):
    def apply(self, changes, overlay=None, base=ROBOT_YAML):
        return nav_config.apply_changes(base, overlay, [change(*entry) for entry in changes], ITEMS)

    def test_the_stop_zone_must_fit_inside_the_slow_zone(self):
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("obstacle_monitor", "stop_zone_x_m", 3.0)])  # the slow zone is the code default 2.5
        self.apply([("obstacle_monitor", "stop_zone_x_m", 3.0), ("obstacle_monitor", "slow_zone_x_m", 4.0)])
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("obstacle_monitor", "slow_zone_y_half_m", 0.3)])  # the stop zone half width is the code default 0.4

    def test_the_overlay_is_taken_into_account(self):
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("obstacle_monitor", "slow_zone_x_m", 0.35)], overlay=OVERLAY)  # the stop zone is 0.4 in the overlay
        self.apply([("obstacle_monitor", "slow_zone_x_m", 0.45)], overlay=OVERLAY)

    def test_v_max_must_not_be_below_v_slow(self):
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("controller_node", "v_max", 0.2)])  # v_slow is the code default 0.25
        self.apply([("controller_node", "v_max", 0.25)])

    def test_zero_is_allowed_for_the_stop_zone_by_the_user_decision(self):
        request = nav_config.parse_save_request(body([("obstacle_monitor", "stop_zone_x_m", 0)]), ITEMS)
        self.assertEqual(request.changes[0].value, 0.0)
        new_text, _ = self.apply([("obstacle_monitor", "stop_zone_x_m", 0)])
        self.assertIn("    stop_zone_x_m: 0.00\n", new_text)

    def test_a_relation_that_the_change_does_not_touch_is_not_checked(self):
        broken = ROBOT_YAML.replace("stop_zone_x_m: 0.3", "stop_zone_x_m: 9.0")
        self.apply([("controller_node", "w_max", 0.5)], base=broken)


class BackupAndHashTests(unittest.TestCase):
    def test_the_combined_hash_changes_with_either_file_and_a_missing_overlay_counts_as_empty(self):
        base, overlay = b"a", b"b"
        self.assertNotEqual(nav_config.combined_sha256(base, overlay), nav_config.combined_sha256(b"c", overlay))
        self.assertNotEqual(nav_config.combined_sha256(base, overlay), nav_config.combined_sha256(base, b"c"))
        self.assertEqual(nav_config.combined_sha256(base, None), nav_config.combined_sha256(base, b""))


if __name__ == "__main__":
    unittest.main()
