"""Code origins and exception frames (OBSERVE.md sections 6 and 11).

The functions here use the core functions of ``benchdog.observe`` (``in_app``, ``frame_list``,
``context_window``, ``fingerprint`` and ``redact``). They add only what is specific to Python:
frames, code objects and the project root.
"""

from __future__ import annotations

import inspect
import json
import linecache
import os
import sys
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from types import CodeType, FrameType
from typing import Any, Literal

from benchdog.observe import CONTEXT_FRAMES, MASK, context_window, fingerprint, frame_list, in_app
from benchdog.observe import redact as redact_attributes

LogCodeOrigin = Literal["warn", "all", False]
"""The levels of the log records that get the caller: warning and above, all, or none."""

_SDK_DIR = os.path.dirname(os.path.abspath(__file__)) + os.sep


@dataclass(frozen=True)
class CodeOptions:
    """The code options of :func:`benchdog_otel.configure`."""

    code_origin: bool = True
    log_code_origin: LogCodeOrigin = "warn"
    context_lines: bool = True
    project_root: str = ""
    rules: dict[str, Any] | None = None


@lru_cache(maxsize=4096)
def app_file(file: str) -> bool:
    """``True`` for a file of the app: not in a library (section 11.2), and not in this SDK."""
    return in_app(file) and not file.startswith(_SDK_DIR)


@lru_cache(maxsize=4096)
def relative(file: str, root: str) -> str:
    """The file relative to the project root, with ``/``. A file out of the root stays as it is."""
    prefix = root.rstrip(os.sep) + os.sep
    if root and file.startswith(prefix):
        return file[len(prefix) :].replace(os.sep, "/")
    return file


def origin(function: str, file: str, line: int, root: str) -> dict[str, Any]:
    """The ``code.*`` attributes (section 11.1)."""
    return {
        "code.function.name": function,
        "code.file.path": relative(file, root),
        "code.line.number": line,
    }


def function_origin(fn: Callable[..., Any] | None, root: str) -> dict[str, Any]:
    """The origin of a function from its code object: no stack capture. A function of a library
    gives no origin."""
    if fn is None:
        return {}
    code = getattr(inspect.unwrap(fn), "__code__", None)
    if not isinstance(code, CodeType) or not app_file(code.co_filename):
        return {}
    return origin(code.co_qualname, code.co_filename, code.co_firstlineno, root)


def is_lambda(fn: Callable[..., Any]) -> bool:
    code = getattr(fn, "__code__", None)
    return isinstance(code, CodeType) and code.co_name == "<lambda>"


def caller_origin(root: str) -> dict[str, Any]:
    """The origin of the first frame of the app under the frames of this SDK: one capture."""
    frame: FrameType | None = sys._getframe(1)
    while frame is not None:
        file = frame.f_code.co_filename
        if app_file(file):
            return origin(frame.f_code.co_qualname, file, frame.f_lineno, root)
        frame = frame.f_back
    return {}


def redact_line(line: str, rules: dict[str, Any]) -> str:
    """One context line after the redaction rules (section 11.3). A dropped line is masked."""
    clean = redact_attributes({"line": line}, rules).get("line", MASK)
    return clean if isinstance(clean, str) else MASK


def _traceback_frames(
    error: BaseException, options: CodeOptions
) -> list[tuple[dict[str, Any], str]]:
    """The frames of the traceback with their files, innermost first."""
    found: list[tuple[dict[str, Any], str]] = []
    for frame, line in traceback.walk_tb(error.__traceback__):
        file = frame.f_code.co_filename
        item: dict[str, Any] = {
            "function": frame.f_code.co_qualname,
            "file": relative(file, options.project_root),
            "line": line,
            "inApp": app_file(file),
        }
        found.append((item, file))
    found.reverse()
    return found


def _context_of(file: str, line: int, options: CodeOptions) -> dict[str, Any] | None:
    """The redacted context lines of one frame, or ``None`` when the file has no such line."""
    lines = [text.rstrip("\r\n") for text in linecache.getlines(file)]
    window = context_window(lines, line)
    if window is not None:
        rules = options.rules or {}
        window["lines"] = [redact_line(text, rules) for text in window["lines"]]
    return window


def _add_context(found: list[tuple[dict[str, Any], str]], options: CodeOptions) -> None:
    """Adds the context lines to the first in-app frames."""
    if not options.context_lines:
        return
    with_context = 0
    for item, file in found:
        if with_context >= CONTEXT_FRAMES:
            break
        if not item["inApp"]:
            continue
        with_context += 1
        window = _context_of(file, item["line"], options)
        if window is not None:
            item["context"] = window


def exception_frames(error: BaseException, options: CodeOptions) -> list[dict[str, Any]]:
    """The frame list of the exception, innermost first (section 11.3). A Python traceback
    starts with the outermost frame, so the list is reversed (section 6)."""
    found = _traceback_frames(error, options)
    _add_context(found, options)
    return frame_list([item for item, _ in found])


def exception_attributes(error: BaseException, options: CodeOptions) -> dict[str, Any]:
    """The attributes of the error record of an exception (FR-14): the names of the browser
    error record, so the admin API groups both into issues."""
    frames = exception_frames(error, options)
    kind = type(error).__name__
    message = str(error)
    rules = options.rules or {}
    clean = redact_attributes(
        {
            "exception.message": message,
            "exception.stacktrace": "".join(traceback.format_exception(error)),
        },
        rules,
    )
    return {
        "exception.type": kind,
        **clean,
        "benchdog.fingerprint": fingerprint({"type": kind, "message": message, "frames": frames}),
        "benchdog.frames": json.dumps(frames),
    }
