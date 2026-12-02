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
    def test_reads_what_the_file_sets_and_none_for_the_rest(self):
        values, unreadable = nav_config.read_values(ROBOT_YAML, ITEMS)
        self.assertEqual(values["obstacle_monitor"]["stop_zone_x_m"], 0.3)
        self.assertEqual(values["controller_node"]["v_max"], 0.3)
        self.assertIsNone(values["controller_node"]["v_avoid"])
        self.assertIsNone(values["lightnav_mission"]["default_arrival_radius_m"])
        self.assertEqual(unreadable, [])

    def test_a_value_that_is_not_a_plain_number_is_reported_unreadable(self):
        text = ROBOT_YAML.replace("v_max: 0.3", "v_max: !!float '0.3'")
        values, unreadable = nav_config.read_values(text, ITEMS)
        self.assertIsNone(values["controller_node"]["v_max"])
        self.assertEqual(unreadable, ["controller_node.v_max"])


class EditTests(unittest.TestCase):
    def edit(self, changes, text=ROBOT_YAML):
        return nav_config.apply_changes(text, [change(*entry) for entry in changes])

    def test_replacing_a_value_keeps_the_trailing_comment_and_every_other_line(self):
        new_text, applied = self.edit([("obstacle_monitor", "stop_zone_x_m", 0.5)])
        self.assertEqual(new_text, ROBOT_YAML.replace("stop_zone_x_m: 0.3   # tentative", "stop_zone_x_m: 0.50   # tentative"))
        self.assertEqual((applied[0].before, applied[0].after), (0.3, 0.5))

    def test_a_float_is_always_written_with_a_decimal_point(self):
        new_text, _ = self.edit([("controller_node", "v_max", 0.8), ("obstacle_monitor", "inflation_radius_m", 1)])
        self.assertIn("    v_max: 0.80\n", new_text)
        self.assertIn("    inflation_radius_m: 1.00\n", new_text)
        self.assertNotIn("v_max: 1\n", new_text)

    def test_an_integer_is_written_without_a_decimal_point(self):
        new_text, _ = self.edit([("controller_node", "arc_candidate_count", 21)])
        self.assertIn("    arc_candidate_count: 21\n", new_text)

    def test_a_missing_key_is_added_after_the_last_key_of_the_block_not_after_the_blank_line(self):
        new_text, applied = self.edit([("controller_node", "v_avoid", 0.2)])
        self.assertIn("    grid_frame: base_footprint\n    v_avoid: 0.20\n\nlocalization_node:", new_text)
        self.assertIsNone(applied[0].before)
        self.assertTrue(new_text.startswith(ROBOT_YAML.split("controller_node:")[0]))

    def test_a_missing_node_section_is_appended_at_the_end(self):
        new_text, _ = self.edit([("lightnav_mission", "default_arrival_radius_m", 0.5), ("lightnav_mission", "final_arrival_radius_m", 0.3)])
        self.assertTrue(new_text.startswith(ROBOT_YAML))
        self.assertTrue(new_text.endswith("\nlightnav_mission:\n  ros__parameters:\n    default_arrival_radius_m: 0.50\n    final_arrival_radius_m: 0.30\n"))

    def test_a_file_without_a_final_newline_and_with_windows_newlines(self):
        new_text, _ = self.edit([("lightnav_mission", "final_arrival_radius_m", 0.3)], text="controller_node:\r\n  ros__parameters:\r\n    v_max: 0.3")
        self.assertEqual(new_text, "controller_node:\r\n  ros__parameters:\r\n    v_max: 0.3\r\n\r\nlightnav_mission:\r\n  ros__parameters:\r\n    final_arrival_radius_m: 0.30\r\n")

    def test_a_section_without_ros_parameters_gets_one(self):
        new_text, _ = self.edit([("controller_node", "v_max", 0.5)], text="controller_node:\n  other: 1\n\nx:\n  y: 2\n")
        self.assertEqual(new_text, "controller_node:\n  other: 1\n  ros__parameters:\n    v_max: 0.50\n\nx:\n  y: 2\n")

    def test_four_space_indent_is_followed(self):
        text = "controller_node:\n    ros__parameters:\n        v_max: 0.3\n"
        new_text, _ = self.edit([("controller_node", "w_max", 0.5)], text=text)
        self.assertEqual(new_text, text + "        w_max: 0.50\n")

    def test_only_the_changed_nodes_text_differs_in_the_diff(self):
        new_text, _ = self.edit([("controller_node", "v_max", 0.5)])
        diff = nav_config.make_diff(ROBOT_YAML, new_text)
        self.assertIn("-    v_max: 0.3\n+    v_max: 0.50\n", diff)
        self.assertEqual(sum(1 for line in diff.splitlines() if line.startswith(("+", "-")) and not line.startswith(("+++", "---"))), 2)

    def test_layouts_that_cannot_be_edited_safely_are_refused(self):
        layouts = {
            "tab": "controller_node:\n\tros__parameters:\n\t\tv_max: 0.3\n",
            "node twice": ROBOT_YAML + "controller_node:\n  ros__parameters:\n    v_max: 0.1\n",
            "key twice": ROBOT_YAML.replace("    v_max: 0.3\n", "    v_max: 0.3\n    v_max: 0.5\n"),
            "flow node": "controller_node: {ros__parameters: {v_max: 0.3}}\n",
            "flow parameters": "controller_node:\n  ros__parameters: {v_max: 0.3}\n",
            "quoted value": ROBOT_YAML.replace("v_max: 0.3", "v_max: '0.3'"),
            "anchor value": ROBOT_YAML.replace("v_max: 0.3", "v_max: &speed 0.3"),
            "empty value": ROBOT_YAML.replace("v_max: 0.3", "v_max:"),
            "document marker": "---\n" + ROBOT_YAML,
        }
        for label, text in layouts.items():
            with self.subTest(label), self.assertRaises(nav_config.NavConfigFileError):
                self.edit([("controller_node", "v_max", 0.5)], text=text)

    def test_a_node_whose_name_is_a_prefix_is_not_confused(self):
        text = "controller_node_extra:\n  ros__parameters:\n    v_max: 0.1\n"
        new_text, _ = self.edit([("controller_node", "v_max", 0.5)], text=text)
        self.assertEqual(new_text, text + "\ncontroller_node:\n  ros__parameters:\n    v_max: 0.50\n")

    def test_the_comment_character_inside_a_comment_line_is_not_a_key(self):
        text = "controller_node:\n  ros__parameters:\n    # v_max: 9.0\n    v_max: 0.3\n"
        new_text, _ = self.edit([("controller_node", "v_max", 0.5)], text=text)
        self.assertEqual(new_text, "controller_node:\n  ros__parameters:\n    # v_max: 9.0\n    v_max: 0.50\n")


class RelationTests(unittest.TestCase):
    def apply(self, changes, text=ROBOT_YAML):
        return nav_config.apply_changes(text, [change(*entry) for entry in changes])

    def test_the_stop_zone_must_fit_inside_the_slow_zone(self):
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("obstacle_monitor", "stop_zone_x_m", 3.0)])  # the slow zone is the code default 2.5
        self.apply([("obstacle_monitor", "stop_zone_x_m", 3.0), ("obstacle_monitor", "slow_zone_x_m", 4.0)])
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("obstacle_monitor", "slow_zone_y_half_m", 0.3)])  # the stop zone half width is the code default 0.4

    def test_v_max_must_not_be_below_v_slow(self):
        with self.assertRaises(nav_config.NavConfigRequestError):
            self.apply([("controller_node", "v_max", 0.2)])  # v_slow is the code default 0.25
        self.apply([("controller_node", "v_max", 0.25)])

    def test_a_relation_that_the_change_does_not_touch_is_not_checked(self):
        broken = ROBOT_YAML.replace("stop_zone_x_m: 0.3", "stop_zone_x_m: 9.0")
        self.apply([("controller_node", "w_max", 0.5)], text=broken)


if __name__ == "__main__":
    unittest.main()
