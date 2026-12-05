"""Saved maps of lightnav (lightweight-nav-stack#134): names, the read-only scan of data/maps, and the responses of its services.

lightnav keeps the map localization reads in data/map and every saved map in data/maps/<name>/ (map.pcd, map.yaml, trajectory.csv,
keyframes.bin). A save without a name gets map-YYYYMMDD-HHMM, an active map that another one replaced is moved to
<time>-replaced, and work in progress lives in hidden directories (.saving-*, .using-*). Nothing here writes or deletes.
"""
import ast
import os
import re
import stat
from dataclasses import dataclass
from datetime import datetime, timezone

# The same rule as lightnav's describe_invalid_saved_map_name: one directory name, no '/', no '.', no "..", no quote (the name goes into a
# YAML string inside a bash command, so this check is also what keeps that command fixed).
SAVED_MAP_NAME_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,64}")
REPLACED_MAP_SUFFIX = "-replaced"
MAP_POINTS_FILE = "map.pcd"
MAP_METADATA_FILE = "map.yaml"
MAP_TRAJECTORY_FILE = "trajectory.csv"
# A Python string literal as repr() prints it (`ros2 service call` prints the response with repr): '...' or "...", with backslash escapes.
PYTHON_STRING = r"""(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")"""
SERVICE_RESPONSE_PATTERN = re.compile(
    rf"\(success=(?P<success>True|False), message=(?P<message>{PYTHON_STRING})(?P<fields>(?:, \w+={PYTHON_STRING})*)\)")
RESPONSE_FIELD_PATTERN = re.compile(rf", (?P<name>\w+)=(?P<value>{PYTHON_STRING})")


@dataclass(frozen=True)
class ServiceResponse:
    is_success: bool
    message: str
    # The string fields after message (saved_directory, replaced_directory), by name.
    fields: dict


def is_valid_saved_map_name(name):
    return isinstance(name, str) and SAVED_MAP_NAME_PATTERN.fullmatch(name) is not None


def decode_python_string(literal):
    decoded = ast.literal_eval(literal)
    if not isinstance(decoded, str):
        raise ValueError("not a string")
    return decoded


def parse_service_response(output):
    """Read `success`, `message` and the string fields after them from what `ros2 service call` prints. None when it cannot be read.

    Each string is matched as a whole literal, so a message that contains `', saved_directory='` stays in the message.
    """
    match = SERVICE_RESPONSE_PATTERN.search(output)
    if match is None:
        return None
    try:
        message = decode_python_string(match.group("message"))
        fields = {field.group("name"): decode_python_string(field.group("value")) for field in RESPONSE_FIELD_PATTERN.finditer(match.group("fields"))}
    except (SyntaxError, ValueError):
        return None
    return ServiceResponse(is_success=match.group("success") == "True", message=message, fields=fields)


def is_regular_file(path):
    """True for a regular file that is not a symbolic link."""
    try:
        return stat.S_ISREG(os.lstat(path).st_mode)
    except OSError:
        return False


def scan_saved_maps(directory):
    """The saved map directories (newest first), without links, files, hidden work directories and names lightnav would refuse.

    Raises FileNotFoundError when the directory does not exist and OSError when it cannot be read.
    """
    maps = []
    with os.scandir(directory) as entries:
        for entry in entries:
            if not is_valid_saved_map_name(entry.name) or not entry.is_dir(follow_symlinks=False):
                continue
            modified_at = entry.stat(follow_symlinks=False).st_mtime
            maps.append((modified_at, {
                "name": entry.name,
                "modified_at": datetime.fromtimestamp(modified_at, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "is_replaced": entry.name.endswith(REPLACED_MAP_SUFFIX),
                "has_map_pcd": is_regular_file(os.path.join(entry.path, MAP_POINTS_FILE)),
                "has_map_yaml": is_regular_file(os.path.join(entry.path, MAP_METADATA_FILE)),
            }))
    maps.sort(key=lambda item: (item[0], item[1]["name"]), reverse=True)
    return [entry for _, entry in maps]
