"""Read robot.yaml and write the viewer's overrides into robot.local.yaml (Issue #27), line by line.

robot.yaml is never written (it belongs to the repository: lightweight-nav-stack docker/config/robot.yaml, and its deploy.sh stops when the copy
on the robot differs). The viewer writes the parameters of its allowlist (nav_config_items.json) into robot.local.yaml in the same directory,
in the form `node:` / `  ros__parameters:` / `    name: number`. lightnav reads robot.local.yaml after robot.yaml, so its values win.
Because the viewer owns robot.local.yaml, only that form is accepted when it is read: a quoted key, a `/**` section, a duplicate, a tab,
a key outside the allowlist or a value that is not a plain number is refused instead of guessed at. Comments and blank lines are kept.
"""
import difflib
import hashlib
import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

ITEMS_FILE = Path(__file__).with_name("nav_config_items.json")
BASE_FILE = "robot.yaml"
OVERLAY_FILE = "robot.local.yaml"
OVERLAY_HEADER = (
    "# Written by the tsukuchalle viewer (Issue #27). lightnav reads this file after robot.yaml, so these values win.\n"
    "# Only the viewer's allowlist, in the form node: / ros__parameters: / name: number. Delete a line to go back to robot.yaml.\n"
)
PARAMETERS_KEY = "ros__parameters"
MAXIMUM_CHANGE_COUNT = 32
SHA256_PATTERN = re.compile(r"[0-9a-f]{64}")
NUMBER_PATTERN = re.compile(r"[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?")
INTEGER_PATTERN = re.compile(r"[-+]?\d+")
NODE_LINE_PATTERN = re.compile(r"^(?P<node>[a-z_][a-z_0-9]*):[ ]*(#.*)?$")
PARAMETERS_LINE_PATTERN = re.compile(r"^  ros__parameters:[ ]*(#.*)?$")
KEY_LINE_PATTERN = re.compile(r"^    (?P<name>[a-z_][a-z_0-9]*):[ ]+(?P<value>[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?)([ ]+#.*|[ ]*)$")
VALUE_PATTERN = re.compile(r"^(?P<head>[ ]+)(?P<value>[^\s#]\S*)(?P<tail>(?:[ ]+#.*)?[ ]*)$")
KEY_PATTERN = re.compile(r"^(?P<key>[^\s:#'\"{}\[\]][^:#]*?):(?P<rest>(?:[ ].*)?)$")
# The values the node uses when the file does not set them (lightweight-nav-stack, feat/local-plan-layer and develop).
# They are used only to check the order of values that depend on each other (see check_relations).
CODE_DEFAULTS = {
    ("obstacle_monitor", "stop_zone_x_m"): 1.0, ("obstacle_monitor", "stop_zone_y_half_m"): 0.4,
    ("obstacle_monitor", "slow_zone_x_m"): 2.5, ("obstacle_monitor", "slow_zone_y_half_m"): 0.6,
    ("controller_node", "v_min"): 0.1, ("controller_node", "v_slow"): 0.25, ("controller_node", "v_max"): 0.6,
}
# (smaller, larger): the node refuses to configure when `smaller` is above `larger`, so a bad file would stop nav from starting.
RELATIONS = (
    (("obstacle_monitor", "stop_zone_x_m"), ("obstacle_monitor", "slow_zone_x_m")),
    (("obstacle_monitor", "stop_zone_y_half_m"), ("obstacle_monitor", "slow_zone_y_half_m")),
    (("controller_node", "v_min"), ("controller_node", "v_slow")),
    (("controller_node", "v_slow"), ("controller_node", "v_max")),
)


class NavConfigRequestError(ValueError):
    """The request asks for something outside the allowlist or the ranges (HTTP 400)."""


class NavConfigFileError(ValueError):
    """The request is valid but the file is not in a state this module can edit (HTTP 409)."""


@dataclass(frozen=True)
class NavConfigItem:
    node: str
    name: str
    value_type: str  # "float" or "integer"
    minimum: float
    maximum: float
    is_zero_allowed: bool
    decimals: int

    @property
    def key(self):
        return (self.node, self.name)


@dataclass(frozen=True)
class NavConfigChange:
    item: NavConfigItem
    value: float | int


@dataclass(frozen=True)
class SaveRequest:
    base_sha256: str
    changes: tuple


@dataclass(frozen=True)
class AppliedChange:
    item: NavConfigItem
    before: float | int | None
    after: float | int
    before_source: str | None = None  # BASE_FILE, OVERLAY_FILE or None (not set: the node's default)


def load_items(path=ITEMS_FILE):
    items = []
    for entry in json.loads(Path(path).read_text()):
        items.append(NavConfigItem(
            node=entry["node"], name=entry["name"], value_type=entry["type"], minimum=entry["minimum"], maximum=entry["maximum"],
            is_zero_allowed=entry["zero_allowed"], decimals=entry["decimals"],
        ))
    keys = [item.key for item in items]
    if len(keys) != len(set(keys)) or any(item.value_type not in ("float", "integer") for item in items):
        raise ValueError("invalid nav config items")
    return tuple(items)


def sha256_of(data):
    return hashlib.sha256(data).hexdigest()


def combined_sha256(base_data, overlay_data):
    """The hash a save has to quote: it changes when robot.yaml or robot.local.yaml changes (a missing overlay counts as empty)."""
    return sha256_of(sha256_of(base_data).encode() + b"\0" + sha256_of(overlay_data or b"").encode())


def format_number(item, value):
    """A float always has a decimal point: ROS reads `1` as an integer and the node refuses the type of a double parameter."""
    return str(value) if item.value_type == "integer" else f"{value:.{item.decimals}f}"


# ---- request ----

def parse_save_request(body, items):
    """Validate the body of POST /services/nav/config: {"base_sha256": "...", "changes": [{"node", "name", "value"}, ...]}."""
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        raise NavConfigRequestError("body must be a JSON object") from None
    if not isinstance(data, dict) or set(data) != {"base_sha256", "changes"}:
        raise NavConfigRequestError("body must have exactly base_sha256 and changes")
    base = data["base_sha256"]
    if not isinstance(base, str) or SHA256_PATTERN.fullmatch(base) is None:
        raise NavConfigRequestError("base_sha256 must be a sha256 hex digest")
    entries = data["changes"]
    if not isinstance(entries, list) or not 0 < len(entries) <= MAXIMUM_CHANGE_COUNT:
        raise NavConfigRequestError("changes must be a list of 1 to %d entries" % MAXIMUM_CHANGE_COUNT)
    allowed = {item.key: item for item in items}
    changes = []
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"node", "name", "value"}:
            raise NavConfigRequestError("each change must have exactly node, name and value")
        node, name = entry["node"], entry["name"]
        item = allowed.get((node, name)) if isinstance(node, str) and isinstance(name, str) else None
        if item is None:
            raise NavConfigRequestError("parameter is not in the allowlist")
        changes.append(NavConfigChange(item=item, value=validate_value(item, entry["value"])))
    if len({change.item.key for change in changes}) != len(changes):
        raise NavConfigRequestError("a parameter appears twice")
    return SaveRequest(base_sha256=base, changes=tuple(changes))


def validate_value(item, value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise NavConfigRequestError(f"{item.name}: value must be a number")
    if item.value_type == "integer":
        if not isinstance(value, int):
            raise NavConfigRequestError(f"{item.name}: value must be an integer")
    else:
        if not math.isfinite(value):
            raise NavConfigRequestError(f"{item.name}: value must be finite")
        value = float(value)
        if abs(value - round(value, item.decimals)) > 1e-9:
            raise NavConfigRequestError(f"{item.name}: at most {item.decimals} decimal places")
        value = round(value, item.decimals)
    if value > item.maximum or value < item.minimum or (value == 0 and not item.is_zero_allowed):
        raise NavConfigRequestError(f"{item.name}: out of range")
    return value


# ---- file layout ----

def split_lines(text):
    lines = text.splitlines(keepends=True)
    for line in lines:
        leading = line[:len(line) - len(line.lstrip(" \t"))]
        if "\t" in leading:
            raise NavConfigFileError("the file uses tab indentation")
        if line.startswith(("---", "...", "%")):
            raise NavConfigFileError("the file has a YAML document marker or directive")
    return lines


def newline_of(lines):
    return "\r\n" if lines and lines[0].endswith("\r\n") else "\n"


def is_content(line):
    stripped = line.strip()
    return stripped != "" and not stripped.startswith("#")


def indent_of(line):
    return len(line) - len(line.lstrip(" "))


@dataclass(frozen=True)
class Block:
    """Line indexes of the parameters of one node: `first` is the line after `ros__parameters:`, `end` is one past the last line."""
    section_start: int
    section_end: int
    parameters_line: int | None
    first: int
    end: int
    indent: int


def find_block(lines, node):
    """Return the Block of `node`, or None when the file has no section for it. Raise for a layout that cannot be edited safely."""
    matches = [index for index, line in enumerate(lines) if re.match(rf"^{re.escape(node)}[ ]*:", line)]
    if not matches:
        return None
    if len(matches) > 1:
        raise NavConfigFileError(f"{node} appears twice")
    start = matches[0]
    if re.fullmatch(rf"{re.escape(node)}:[ ]*(#.*)?\r?\n?", lines[start]) is None:
        raise NavConfigFileError(f"{node} is not written as a block")
    end = next((index for index in range(start + 1, len(lines)) if is_content(lines[index]) and indent_of(lines[index]) == 0), len(lines))
    contents = [index for index in range(start + 1, end) if is_content(lines[index])]
    section_indent = indent_of(lines[contents[0]]) if contents else 2
    parameter_lines = [index for index in contents if indent_of(lines[index]) == section_indent and lines[index].lstrip().startswith(PARAMETERS_KEY)]
    if not parameter_lines:
        return Block(start, end, None, end, end, section_indent)
    if len(parameter_lines) > 1 or re.fullmatch(rf" {{{section_indent}}}{PARAMETERS_KEY}:[ ]*(#.*)?\r?\n?", lines[parameter_lines[0]]) is None:
        raise NavConfigFileError(f"{node}.{PARAMETERS_KEY} is not written as a block")
    parameters_line = parameter_lines[0]
    block_end = next((index for index in range(parameters_line + 1, end) if is_content(lines[index]) and indent_of(lines[index]) <= section_indent), end)
    block_contents = [index for index in range(parameters_line + 1, block_end) if is_content(lines[index])]
    indent = indent_of(lines[block_contents[0]]) if block_contents else section_indent + 2
    if indent <= section_indent:
        raise NavConfigFileError(f"{node}.{PARAMETERS_KEY} has no indented block")
    return Block(start, end, parameters_line, parameters_line + 1, block_end, indent)


def find_key_line(lines, block, name):
    """Index of the line `name:` at the indent of the parameters, or None. Raise when the key appears twice."""
    found = []
    for index in range(block.first, block.end):
        line = lines[index].rstrip("\r\n")
        if not is_content(line) or indent_of(line) != block.indent:
            continue
        match = KEY_PATTERN.match(line[block.indent:])
        if match is not None and match.group("key").strip() == name:
            found.append(index)
    if len(found) > 1:
        raise NavConfigFileError(f"{name} appears twice")
    return found[0] if found else None


def read_value(lines, node, name):
    """The number written for the parameter, or None when the file does not set it. Raise when it is written in a form that is not a plain number."""
    block = find_block(lines, node)
    if block is None or block.parameters_line is None:
        return None
    index = find_key_line(lines, block, name)
    if index is None:
        return None
    rest = KEY_PATTERN.match(lines[index].rstrip("\r\n")[block.indent:]).group("rest")
    match = VALUE_PATTERN.match(rest)
    if match is None or NUMBER_PATTERN.fullmatch(match.group("value")) is None:
        raise NavConfigFileError(f"{node}.{name} is not a plain number")
    text = match.group("value")
    return int(text) if INTEGER_PATTERN.fullmatch(text) else float(text)


def check_overlay(lines, items):
    """Accept only the form the viewer writes into robot.local.yaml. Raise NavConfigFileError for anything else."""
    allowed = {item.key for item in items}
    nodes = {item.node for item in items}
    seen_nodes = set()
    seen_keys = set()
    node = None
    expects_parameters = False
    in_parameters = False
    for number, raw in enumerate(lines, start=1):
        line = raw.rstrip("\r\n")
        if line.strip() == "" or line.lstrip().startswith("#"):
            continue
        node_match = NODE_LINE_PATTERN.match(line)
        if node_match is not None and not expects_parameters:
            node = node_match.group("node")
            if node not in nodes or node in seen_nodes:
                raise NavConfigFileError(f"{OVERLAY_FILE} line {number}: unexpected or repeated node")
            seen_nodes.add(node)
            expects_parameters, in_parameters = True, False
        elif PARAMETERS_LINE_PATTERN.match(line) is not None and expects_parameters:
            expects_parameters, in_parameters = False, True
        elif in_parameters and (key_match := KEY_LINE_PATTERN.match(line)) is not None:
            key = (node, key_match.group("name"))
            if key not in allowed or key in seen_keys:
                raise NavConfigFileError(f"{OVERLAY_FILE} line {number}: parameter outside the allowlist or repeated")
            seen_keys.add(key)
        else:
            raise NavConfigFileError(f"{OVERLAY_FILE} line {number}: not in the form the viewer writes")
    if expects_parameters:
        raise NavConfigFileError(f"{OVERLAY_FILE}: a node without ros__parameters")
    return lines


def overlay_lines(overlay_text, items):
    """Lines of robot.local.yaml (checked), or the header alone when the file does not exist yet (overlay_text is None)."""
    if overlay_text is None:
        return OVERLAY_HEADER.splitlines(keepends=True)
    return check_overlay(split_lines(overlay_text), items)


def effective_value(base_lines, lines_of_overlay, key):
    """(value, source) of a parameter: robot.local.yaml wins over robot.yaml. (None, None) when neither sets it."""
    overlay_value = read_value(lines_of_overlay, *key)
    if overlay_value is not None:
        return overlay_value, OVERLAY_FILE
    base_value = read_value(base_lines, *key)
    return (base_value, BASE_FILE) if base_value is not None else (None, None)


def read_values(base_text, overlay_text, items):
    """What the files set for the allowlist, robot.local.yaml over robot.yaml.

    Return ({"node": {"name": number or None}}, {"node": {"name": "robot.yaml" | "robot.local.yaml" | None}}, names in a form that cannot be read).
    """
    base_lines = split_lines(base_text)
    lines_of_overlay = overlay_lines(overlay_text, items)
    values = {}
    sources = {}
    unreadable = []
    for item in items:
        try:
            value, source = effective_value(base_lines, lines_of_overlay, item.key)
        except NavConfigFileError:
            value, source = None, None
            unreadable.append(f"{item.node}.{item.name}")
        values.setdefault(item.node, {})[item.name] = value
        sources.setdefault(item.node, {})[item.name] = source
    return values, sources, unreadable


# ---- editing ----

def set_value(lines, item, value):
    """Return new lines with the parameter set. A missing key (or node section) is added at the end of its block (or of the file)."""
    text = format_number(item, value)
    newline = newline_of(lines)
    block = find_block(lines, item.node)
    if block is None:
        tail = list(lines)
        if tail and not tail[-1].endswith(("\n", "\r")):
            tail[-1] += newline
        if tail and tail[-1].strip() != "":
            tail.append(newline)
        return tail + [f"{item.node}:{newline}", f"  {PARAMETERS_KEY}:{newline}", f"    {item.name}: {text}{newline}"]
    if block.parameters_line is None:
        position = last_content_index(lines, block.section_start, block.section_end) + 1
        pad = " " * block.indent
        return lines[:position] + [f"{pad}{PARAMETERS_KEY}:{newline}", f"{pad}  {item.name}: {text}{newline}"] + lines[position:]
    index = find_key_line(lines, block, item.name)
    if index is None:
        position = last_content_index(lines, block.parameters_line, block.end) + 1
        if lines[position - 1] and not lines[position - 1].endswith(("\n", "\r")):
            lines = lines[:position - 1] + [lines[position - 1] + newline] + lines[position:]
        return lines[:position] + [" " * block.indent + f"{item.name}: {text}{newline}"] + lines[position:]
    line = lines[index]
    ending = line[len(line.rstrip("\r\n")):]
    prefix = line.rstrip("\r\n")[:block.indent]
    match = KEY_PATTERN.match(line.rstrip("\r\n")[block.indent:])
    value_match = VALUE_PATTERN.match(match.group("rest"))
    if value_match is None or NUMBER_PATTERN.fullmatch(value_match.group("value")) is None:
        raise NavConfigFileError(f"{item.node}.{item.name} is not a plain number")
    replaced = f"{prefix}{match.group('key')}:{value_match.group('head')}{text}{value_match.group('tail')}{ending}"
    return lines[:index] + [replaced] + lines[index + 1:]


def last_content_index(lines, start, end):
    """The last content line in [start, end). Comments and blank lines after it belong to whatever follows."""
    return max((index for index in range(start, end) if is_content(lines[index])), default=start)


def check_relations(base_lines, lines_of_overlay, changes):
    """Values that depend on each other must stay in order: the node refuses to configure otherwise, and nav would not start."""
    changed = {change.item.key for change in changes}
    for smaller, larger in RELATIONS:
        if smaller not in changed and larger not in changed:
            continue
        values = []
        for key in (smaller, larger):
            value, _ = effective_value(base_lines, lines_of_overlay, key)
            values.append(CODE_DEFAULTS[key] if value is None else value)
        if values[0] > values[1]:
            raise NavConfigRequestError(f"{smaller[1]} must not be above {larger[1]} (the node would refuse to start)")


def apply_changes(base_text, overlay_text, changes, items):
    """Return (new text of robot.local.yaml, applied changes). overlay_text is None when the file does not exist yet.

    Raises before anything is written when a change cannot be made. robot.yaml is only read.
    """
    base_lines = split_lines(base_text)
    lines = overlay_lines(overlay_text, items)
    applied = []
    for change in changes:
        before, source = effective_value(base_lines, lines, change.item.key)
        # A value that is already in effect, with the same kind (an integer written for a double stays wrong: node refuses its type), is left alone.
        if before is not None and float(before) == float(change.value) and isinstance(before, int) == (change.item.value_type == "integer"):
            continue
        lines = set_value(lines, change.item, change.value)
        applied.append(AppliedChange(item=change.item, before=before, after=change.value, before_source=source))
    check_relations(base_lines, lines, changes)
    # Read everything back from the new text: a change that did not land as intended must not be written.
    check_overlay(lines, items)
    for change in applied:
        written = read_value(lines, change.item.node, change.item.name)
        if written is None or float(written) != float(change.after) or (change.item.value_type == "integer") != isinstance(written, int):
            raise NavConfigFileError(f"{change.item.node}.{change.item.name} could not be set safely")
    return "".join(lines), applied


def make_diff(old_text, new_text):
    return "".join(difflib.unified_diff(
        old_text.splitlines(keepends=True), new_text.splitlines(keepends=True), fromfile=OVERLAY_FILE, tofile=f"{OVERLAY_FILE} (viewer)", n=1,
    ))
