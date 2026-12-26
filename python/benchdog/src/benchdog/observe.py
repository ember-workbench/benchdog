"""The Observe rules of spec/OBSERVE.md: typed events, exposure dedupe, consent, redaction,
replay masks, issue fingerprints and code links. The TypeScript and Ruby cores have the same
functions."""

import hashlib
import hmac
import re
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any, Final
from urllib.parse import quote, urlsplit

from .audit import canonical_json
from .values import to_utf8

OBSERVE_VERSION: Final = "0.7"
"""The version of spec/OBSERVE_VERSION that this package follows."""

MASK: Final = "[REDACTED]"
"""The text that ``mask`` puts in place of a value or a match."""


def _utf16(text: str) -> bytes:
    return text.encode("utf-16-be")


def _ascii_lower(text: str) -> str:
    return re.sub(r"[A-Z]", lambda m: m.group(0).lower(), text)


# ---- Typed events (section 1) ----


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


_TYPES: dict[str, Callable[[Any], bool]] = {
    "string": lambda v: isinstance(v, str),
    "number": _is_number,
    "integer": lambda v: _is_number(v) and float(v).is_integer(),
    "boolean": lambda v: isinstance(v, bool),
    "null": lambda v: v is None,
    "array": lambda v: isinstance(v, list),
    "object": lambda v: isinstance(v, dict),
}


def _json_equal(a: Any, b: Any) -> bool:
    if _is_number(a) and _is_number(b):
        return bool(a == b)
    return type(a) is type(b) and bool(a == b)


def _pointer(path: str, name: str | int) -> str:
    return f"{path}/{str(name).replace('~', '~0').replace('/', '~1')}"


_Errors = list[dict[str, str]]


def _type_ok(schema: dict[str, Any], value: Any) -> bool:
    if "type" not in schema:
        return True
    types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
    return any(_TYPES[t](value) for t in types)


def _enum_ok(schema: dict[str, Any], value: Any) -> bool:
    return "enum" not in schema or any(_json_equal(item, value) for item in schema["enum"])


_Child = tuple[dict[str, Any], Any, str]


def _object_children(
    schema: dict[str, Any], value: dict[str, Any], path: str, errors: _Errors
) -> Iterator[_Child]:
    for key in schema.get("required", []):
        if key not in value:
            errors.append({"path": _pointer(path, key), "code": "REQUIRED"})
    properties = schema.get("properties", {})
    for key, v in value.items():
        if key in properties:
            yield properties[key], v, _pointer(path, key)
        elif schema.get("additionalProperties") is False:
            errors.append({"path": _pointer(path, key), "code": "ADDITIONAL"})


def _children(schema: dict[str, Any], value: Any, path: str, errors: _Errors) -> Iterator[_Child]:
    """The schema, the value and the path of each part of ``value`` that is checked next.

    It adds the errors of an object (``REQUIRED``, ``ADDITIONAL``) as it goes. It does not
    call ``_check_value``: a level of the value costs one stack frame.
    """
    if isinstance(value, dict):
        yield from _object_children(schema, value, path, errors)
    if isinstance(value, list) and "items" in schema:
        for i, v in enumerate(value):
            yield schema["items"], v, _pointer(path, i)


def _check_value(schema: dict[str, Any], value: Any, path: str, errors: _Errors) -> None:
    if not _type_ok(schema, value):
        errors.append({"path": path, "code": "TYPE"})
        return
    if not _enum_ok(schema, value):
        errors.append({"path": path, "code": "ENUM"})
        return
    for child, v, child_path in _children(schema, value, path, errors):
        _check_value(child, v, child_path, errors)


def validate_event(file: dict[str, Any], name: str, properties: Any) -> dict[str, Any]:
    """Checks one event against the events file (OBSERVE.md section 1.2)."""
    schema = file["events"].get(name)
    if schema is None:
        return {"valid": False, "errors": [{"path": "", "code": "UNKNOWN_EVENT"}]}
    errors: _Errors = []
    _check_value({"type": "object", **schema}, properties, "", errors)
    if not errors:
        return {"valid": True}
    errors.sort(key=lambda e: (_utf16(e["path"]), _utf16(e["code"])))
    return {"valid": False, "errors": errors}


# ---- Exposure dedupe (section 2) ----


def should_expose(seen: set[str], evaluation: dict[str, Any]) -> bool:
    """Is this the first exposure for its actor, flag and session? It adds the key to ``seen``.

    shortcut: ``seen`` has no size limit, upgrade to a bounded set in the RUM core (Phase 24).
    """
    if evaluation["actor"] is None or evaluation["variation"] is None:
        return False
    key = canonical_json([evaluation["actor"], evaluation["flag"], evaluation["session"]])
    if key in seen:
        return False
    seen.add(key)
    return True


# ---- Consent (section 3) ----

_CONSENT: dict[str, tuple[list[str], str]] = {
    "consent": ([], "full"),
    **{k: (["analytics"], "anonymous") for k in ("page_view", "web_vital", "error")},
    **{k: (["analytics"], "drop") for k in ("event", "exposure", "identify", "span", "log")},
    "replay": (["analytics", "replay"], "drop"),
    "marketing": (["marketing"], "drop"),
}


def consent_decision(state: dict[str, Any], kind: str) -> str:
    """``full``, ``anonymous`` or ``drop`` for one kind of record (OBSERVE.md section 3.1)."""
    if kind not in _CONSENT:
        return "drop"
    needs, otherwise = _CONSENT[kind]
    choice = state.get("choice") or {}
    gpc = state.get("gpc") is True

    def granted(category: str) -> bool:
        return choice.get(category) is True and not (category == "marketing" and gpc)

    return "full" if all(granted(c) for c in needs) else otherwise


# ---- Redaction (section 4) ----

# OBSERVE.md section 4.3, in the order that the detectors run.
_DETECTORS: dict[str, re.Pattern[str]] = {
    name: re.compile(source)
    for name, source in {
        "email": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}",
        "jwt": r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*",
        "api_key": r"(?<![A-Za-z0-9_-])(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}"
        r"|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}"
        r"|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{20,})"
        r"(?![A-Za-z0-9_-])",
        "card": r"(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])",
        "ipv6": r"(?<![0-9A-Za-z:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}"
        r"|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}"
        r"|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}"
        r"|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}"
        r"|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}"
        r"|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}"
        r"|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6})(?![0-9A-Za-z:])",
        "ipv4": r"(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}"
        r"(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?![0-9]|\.[0-9])",
        "phone": r"(?<![0-9A-Za-z+])(?:(?:\+[0-9]{1,3}[ .-]?)?(?:\([0-9]{1,4}\)[ .-]?"
        r"|[0-9]{1,4}[ .-])[0-9]{2,4}[ .-][0-9]{3,4}|\+[0-9]{7,15})(?![0-9A-Za-z])",
    }.items()
}

_DROP: Final = object()


def _luhn(text: str) -> bool:
    digits = [int(c) for c in text if c.isascii() and c.isdigit()][::-1]
    total = sum(
        d if i % 2 == 0 else (d * 2 - 9 if d * 2 > 9 else d * 2) for i, d in enumerate(digits)
    )
    return total % 10 == 0


def _replace(rule: dict[str, Any], salt: str, text: str) -> str:
    if rule["action"] == "mask":
        return MASK
    return hmac.new(salt.encode("utf-8"), to_utf8(text), hashlib.sha256).hexdigest()


def _value_patterns(rule: dict[str, Any]) -> list[tuple[re.Pattern[str], bool]]:
    """The patterns of a value rule, each with a flag for a card check."""
    if "pattern" in rule:
        return [(re.compile(rule["pattern"]), False)]
    return [(p, n == "card") for n, p in _DETECTORS.items() if n in rule["detect"]]


def _key_matches(lower: str, entries: list[str]) -> bool:
    """``lower`` is a key in lower case."""
    for k in entries:
        entry = _ascii_lower(k)
        if lower == entry or lower.endswith(f".{entry}"):
            return True
    return False


def _check_salt(rule_list: list[dict[str, Any]], salt: str) -> None:
    if any(r["action"] == "hash" for r in rule_list) and not salt:
        raise ValueError("A redaction rule set with a hash rule needs a salt")


class _Redactor:
    def __init__(self, rules: dict[str, Any]):
        rule_list: list[dict[str, Any]] = rules.get("redact", [])
        self.salt = rules.get("salt") or ""
        _check_salt(rule_list, self.salt)
        self.key_rules = [r for r in rule_list if "keys" in r]
        self.value_rules = [(r, _value_patterns(r)) for r in rule_list if "keys" not in r]

    def replace(self, rule: dict[str, Any], text: str) -> str:
        return _replace(rule, self.salt, text)

    def key_rule(self, key: str) -> dict[str, Any] | None:
        lower = _ascii_lower(key)  # Read for each key, also when there is no key rule.
        for r in self.key_rules:
            if _key_matches(lower, r["keys"]):
                return r
        return None

    def apply_rule(self, rule: dict[str, Any], patterns: list[Any], value: str) -> Any:
        current = value
        for pattern, card in patterns:
            matches = [m for m in pattern.finditer(current) if not card or _luhn(m.group(0))]
            if not matches:
                continue
            if rule["action"] == "drop":
                return _DROP
            current = self.replace_matches(rule, matches, current)
        return current

    def replace_matches(self, rule: dict[str, Any], matches: list[re.Match[str]], text: str) -> str:
        out, at = "", 0
        for m in matches:
            out += text[at : m.start()] + self.replace(rule, m.group(0))
            at = m.end()
        return out + text[at:]

    def text(self, value: str) -> Any:
        current = value
        for rule, patterns in self.value_rules:
            current = self.apply_rule(rule, patterns, current)
            if current is _DROP:
                return _DROP
        return current

    def walk(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, list):
            return [v for v in (self.walk(item) for item in value) if v is not _DROP]
        if isinstance(value, dict):
            return self.obj(value)
        return value

    def obj(self, value: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, v in value.items():
            rule = self.key_rule(key)
            if rule is None:
                result = self.walk(v)
                if result is not _DROP:
                    out[key] = result
            elif rule["action"] != "drop":
                out[key] = self.replace(rule, v if isinstance(v, str) else canonical_json(v))
        return out


def redact(attributes: dict[str, Any], rules: dict[str, Any]) -> dict[str, Any]:
    """Redacts a dict of attributes (OBSERVE.md section 4.5). Returns a new dict."""
    return _Redactor(rules).obj(attributes)


# ---- Replay masks (section 5) ----

_SELECTOR = re.compile(
    r"([A-Za-z][A-Za-z0-9-]*)?"
    r'((?:#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[A-Za-z0-9_:.-]+(?:="[^"]*")?\])*)'
)
_PART = re.compile(r'#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[([A-Za-z0-9_:.-]+)(?:="([^"]*)")?\]')


def _part_matches(attrs: dict[str, str], groups: tuple[Any, ...]) -> bool:
    id_, cls, attr, value = groups
    if id_ is not None:
        return bool(attrs.get("id") == id_)
    if cls is not None:
        return cls in re.split(r"[ \t\n\f\r]+", attrs.get("class", ""))
    return bool(attr in attrs and (value is None or attrs[attr] == value))


def _matches(selector: str, element: dict[str, Any]) -> bool:
    m = _SELECTOR.fullmatch(selector)
    if m is None or selector == "":
        return False
    tag, parts = m.group(1), m.group(2)
    if tag is not None and _ascii_lower(tag) != _ascii_lower(element["tag"]):
        return False
    attrs: dict[str, str] = element["attrs"]
    return all(_part_matches(attrs, p.groups()) for p in _PART.finditer(parts))


def _secret_field(element: dict[str, Any]) -> bool:
    """A password or card field: no rule unmasks it."""
    attrs = element["attrs"]
    if (
        _ascii_lower(element["tag"]) == "input"
        and _ascii_lower(attrs.get("type", "")) == "password"
    ):
        return True
    return bool(attrs.get("autocomplete", "").startswith("cc-"))


def replay_masked(unmask: list[str], path: list[dict[str, Any]]) -> bool:
    """Must replay mask the text and value of the last element of ``path``?"""
    if not path:
        return True
    if _secret_field(path[-1]):
        return True
    for e in reversed(path):
        if "data-benchdog-mask" in e["attrs"]:
            return True
        if "data-benchdog-unmask" in e["attrs"] or any(_matches(s, e) for s in unmask):
            return False
    return True


# ---- Issue fingerprints (section 6) ----

_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


def _normal_file(file: str) -> str:
    file = re.sub(r"[?#].*\Z", "", file, flags=re.DOTALL)
    file = re.sub(r"\A[A-Za-z][A-Za-z0-9+.-]*://[^/]*", "", file)
    return re.sub(r"[.-][0-9a-f]{8,}(?=\.[^./]+\Z)", "", file, count=1)


def _normal_message(message: str) -> str:
    message = _UUID.sub("<uuid>", message)
    message = re.sub(r"[0-9a-f]{8,}", "<hex>", message)
    return re.sub(r"[0-9]+", "<n>", message)


def _frame_where(frame: dict[str, Any]) -> str:
    if frame.get("module") is not None:
        return str(frame["module"])
    return _normal_file(frame["file"]) if frame.get("file") is not None else "?"


def _frame_line(frame: dict[str, Any]) -> str:
    function = frame["function"] if frame.get("function") is not None else "?"
    return f"{_frame_where(frame)}|{function}"


def _fingerprint_frames(error: dict[str, Any]) -> list[dict[str, Any]]:
    """The first 5 in-app frames, or the first 5 frames when no frame is in the app."""
    every: list[dict[str, Any]] = error.get("frames") or []
    in_app = [f for f in every if f.get("inApp") is True]
    return (in_app or every)[:5]


def fingerprint_text(error: dict[str, Any]) -> str:
    """The text that the fingerprint hashes (OBSERVE.md section 6)."""
    frames = _fingerprint_frames(error)
    lines = [error["type"] if error.get("type") is not None else "Error"]
    if not frames:
        lines.append(_normal_message(error.get("message") or ""))
    return "\n".join([*lines, *map(_frame_line, frames)])


def fingerprint(error: dict[str, Any]) -> str:
    """The lowercase hex SHA-256 of :func:`fingerprint_text`."""
    return hashlib.sha256(to_utf8(fingerprint_text(error))).hexdigest()


# ---- Code origin and code links (section 11) ----

MAX_FRAMES: Final = 50
"""The most frames in ``benchdog.frames``."""
CONTEXT_FRAMES: Final = 5
"""The in-app frames that keep their context lines."""
CONTEXT_LINE_CHARS: Final = 200
"""The most characters of one context line."""

_COMMIT = re.compile(r"\A[0-9a-fA-F]{7,40}\Z")
_HOSTS: Final = {"github.com": "github", "gitlab.com": "gitlab", "bitbucket.org": "bitbucket"}
_LIBRARY_PARTS: Final = (
    "node_modules/",
    "site-packages/",
    "dist-packages/",
    "gems/",
    "vendor/bundle/",
    "lib/ruby/",
    "lib/python3",
)


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value != "" else None


def _whole(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, str) and re.fullmatch(r"[0-9]+", value):
        value = int(value)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return value if isinstance(value, int) and value >= 1 else None


def code_origin(attributes: dict[str, Any]) -> dict[str, Any] | None:
    """The code origin of the attributes, with the old names as a fallback (section 11.1)."""

    def pick(name: str, old: str) -> Any:
        return attributes[name] if attributes.get(name) is not None else attributes.get(old)

    file = _text(pick("code.file.path", "code.filepath"))
    if file is None:
        return None
    origin: dict[str, Any] = {}
    function = _text(pick("code.function.name", "code.function"))
    if function is not None:
        origin["function"] = function
    origin["file"] = file
    line = _whole(pick("code.line.number", "code.lineno"))
    if line is not None:
        origin["line"] = line
    column = _whole(pick("code.column.number", "code.column"))
    if column is not None:
        origin["column"] = column
    return origin


def in_app(file: str) -> bool:
    """``False`` for a file in a library (section 11.2)."""
    if not file or file.startswith(("node:", "internal/", "<")):
        return False
    return not any(f"/{part}" in file or file.startswith(part) for part in _LIBRARY_PARTS)


def frame_list(frames: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The frame list of ``benchdog.frames`` (section 11.3)."""
    out: list[dict[str, Any]] = []
    with_context = 0
    for frame in frames[:MAX_FRAMES]:
        item = {k: v for k, v in frame.items() if k not in ("column", "context")}
        if frame.get("column") is not None:
            item["column"] = frame["column"]
        if frame.get("context") and frame.get("inApp") and with_context < CONTEXT_FRAMES:
            item["context"] = frame["context"]
            with_context += 1
        out.append(item)
    return out


def context_window(lines: list[str], hit: int) -> dict[str, Any] | None:
    """3 lines before line ``hit``, the line and 1 line after (section 11.3)."""
    if isinstance(hit, bool) or not isinstance(hit, int) or hit < 1 or hit > len(lines):
        return None
    start = max(1, hit - 3)
    end = min(len(lines), hit + 1)
    return {
        "start": start,
        "hit": hit,
        "lines": [line[:CONTEXT_LINE_CHARS] for line in lines[start - 1 : end]],
    }


def source_path(file: str) -> str:
    """The normal form of the path of a browser source (section 11.4)."""
    file = re.sub(r"\?.*\Z", "", file, flags=re.DOTALL)
    file = re.sub(r"\Awebpack://[^/]*/", "", file)
    return re.sub(r"\A(\./)+", "", file)


def map_path(file: str, path_maps: list[dict[str, str]]) -> str:
    """The path in the repository: the first path map that matches (section 11.4)."""
    for m in path_maps:
        if m["from"] and file.startswith(m["from"]):
            file = m["to"] + file[len(m["from"]) :]
            break
    return file.lstrip("/")


def _trim_repository(path: str) -> str:
    path = path.rstrip("/")
    path = path.removesuffix(".git")
    return path.rstrip("/")


def code_host(repository_url: str, hosts: dict[str, str] | None = None) -> dict[str, str] | None:
    """The base URL and the kind of an allowed https repository URL (section 11.5)."""
    try:
        url = urlsplit(repository_url)
    except ValueError:
        return None
    if url.scheme != "https" or not url.netloc:
        return None
    host = url.netloc.lower().removesuffix(":443")
    kind = _HOSTS.get(host) or (hosts or {}).get(host)
    if kind is None:
        return None
    return {"base": f"https://{host}{_trim_repository(url.path)}", "kind": kind}


def host_link(
    repository_url: str, commit: str, path: str, line: int, hosts: dict[str, str] | None = None
) -> str | None:
    """The link to a line of a file at a commit on the repository host (section 11.5)."""
    host = code_host(repository_url, hosts)
    if host is None or not _COMMIT.match(commit):
        return None
    parts = path.split("/")
    if path == "" or ".." in parts:
        return None
    encoded = "/".join(quote(part, safe="-_.!~*'()") for part in parts)
    return _line_url(host, commit.lower(), encoded, line)


def _line_url(host: dict[str, str], sha: str, path: str, line: int) -> str:
    base = host["base"]
    if host["kind"] == "gitlab":
        return f"{base}/-/blob/{sha}/{path}#L{line}"
    if host["kind"] == "bitbucket":
        return f"{base}/src/{sha}/{path}#lines-{line}"
    return f"{base}/blob/{sha}/{path}#L{line}"


def https_remote(remote: str) -> str | None:
    """The https URL of a git remote (section 11.5)."""
    scp = re.fullmatch(r"[\w.-]+@([\w.-]+):(.+)", remote)
    if scp:
        return _trim_repository(f"https://{scp[1]}/{scp[2]}")
    ssh = re.fullmatch(r"ssh://[\w.-]+@([\w.-]+)(?::\d+)?/(.+)", remote)
    if ssh:
        return _trim_repository(f"https://{ssh[1]}/{ssh[2]}")
    if re.match(r"https://[^/]+", remote):
        return _trim_repository(remote)
    return None


def _release_repository(env: dict[str, str]) -> str | None:
    if env.get("BENCHDOG_REPOSITORY_URL"):
        remote = https_remote(env["BENCHDOG_REPOSITORY_URL"])
        if remote is not None:
            return remote
    if env.get("GITHUB_REPOSITORY"):
        server = (env.get("GITHUB_SERVER_URL") or "https://github.com").rstrip("/")
        return f"{server}/{env['GITHUB_REPOSITORY']}"
    if (env.get("CI_PROJECT_URL") or "").startswith("https://"):
        return env["CI_PROJECT_URL"]
    return None


def _release_commit(env: dict[str, str]) -> str | None:
    for name in ("BENCHDOG_COMMIT", "GITHUB_SHA", "CI_COMMIT_SHA", "SOURCE_VERSION"):
        value = env.get(name)
        if value is not None and _COMMIT.match(value):
            return value.lower()
    return None


def release_code(env: dict[str, str]) -> dict[str, str]:
    """The repository and the commit of a release, from the environment variables (section 11.5)."""
    out: dict[str, str] = {}
    repository = _release_repository(env)
    if repository:
        out["repositoryUrl"] = repository
    commit = _release_commit(env)
    if commit is not None:
        out["commit"] = commit
    return out


# ---- Consent defaults and Google Consent Mode v2 (sections 3.3 and 3.4) ----


def initial_consent(mode: str, gpc: bool) -> dict[str, Any]:
    """The state before the user makes a choice."""
    if mode == "opt-in":
        return {"choice": None, "gpc": gpc}
    return {"choice": {"analytics": True, "replay": False, "marketing": not gpc}, "gpc": gpc}


def consent_mode(state: dict[str, Any]) -> dict[str, str]:
    """A consent state as the four keys of Google Consent Mode v2."""
    ads = "granted" if consent_decision(state, "marketing") == "full" else "denied"
    analytics = "granted" if (state.get("choice") or {}).get("analytics") is True else "denied"
    return {
        "ad_personalization": ads,
        "ad_storage": ads,
        "ad_user_data": ads,
        "analytics_storage": analytics,
    }


# ---- Event records (section 8) ----

_SAFE_INTEGER: Final = 2**53 - 1
_IDENTITY: Final = (
    ("actor", "user.id"),
    ("anonymousId", "benchdog.anonymous_id"),
    ("session", "session.id"),
)


def _otlp_number(value: int | float) -> dict[str, Any]:
    if float(value).is_integer() and abs(value) <= _SAFE_INTEGER:
        return {"intValue": str(int(value))}
    return {"doubleValue": float(value)}


def otlp_value(value: Any) -> dict[str, Any]:
    """A JSON value as an OTLP ``AnyValue`` (OBSERVE.md section 8, step 4)."""
    if isinstance(value, str):
        return {"stringValue": value}
    if isinstance(value, bool):
        return {"boolValue": value}
    if isinstance(value, int | float):
        return _otlp_number(value)
    if isinstance(value, list):
        return {"arrayValue": {"values": [otlp_value(v) for v in value]}}
    if isinstance(value, dict):
        return {"kvlistValue": {"values": otlp_attributes(value)}}
    return {}


def otlp_attributes(mapping: dict[str, Any]) -> list[dict[str, Any]]:
    """A dict as OTLP attributes, sorted by key in UTF-16 code unit order."""
    return [{"key": k, "value": otlp_value(mapping[k])} for k in sorted(mapping, key=_utf16)]


def event_record(event: dict[str, Any]) -> dict[str, Any]:
    """The OTLP log record of an event (OBSERVE.md section 8)."""
    time = datetime.fromisoformat(event["time"].replace("Z", "+00:00"))
    ms = int(time.timestamp()) * 1000 + time.microsecond // 1000
    attributes = dict(event["properties"])
    for field, key in _IDENTITY:
        if event.get(field) is not None:
            attributes[key] = event[field]
    return {
        "timeUnixNano": str(ms * 1_000_000),
        "eventName": event["name"],
        "attributes": otlp_attributes(attributes),
    }


class Tracker:
    """``track()`` for a backend: it checks the event against the schema, redacts the
    properties, makes the event record (OBSERVE.md section 8) and gives it to ``send``."""

    def __init__(
        self,
        send: Callable[[dict[str, Any]], object],
        *,
        schema: dict[str, Any] | None = None,
        rules: dict[str, Any] | None = None,
        identity: Callable[[], dict[str, Any]] | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._send = send
        self._schema = schema
        self._rules = rules
        self._identity = identity
        self._clock = clock
        self._rejects: dict[str, int] = {}

    def track(self, name: str, properties: dict[str, Any] | None = None) -> str:
        """Returns ``sent``, or ``rejected`` when the event does not match the schema."""
        props = properties or {}
        if self._reject(name, props):
            return "rejected"
        clean = redact(props, self._rules) if self._rules else props
        now = self._clock() if self._clock else datetime.now(UTC)
        identity = self._identity() if self._identity else {}
        self._send(
            event_record(
                {
                    "name": name,
                    "properties": clean,
                    "time": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "actor": identity.get("actor"),
                    "anonymousId": identity.get("anonymousId"),
                    "session": identity.get("session"),
                }
            )
        )
        return "sent"

    def _reject(self, name: str, properties: dict[str, Any]) -> bool:
        """Checks the event, and counts it when it does not match the schema."""
        if self._schema is None:
            return False
        result = validate_event(self._schema, name, properties)
        if result["valid"]:
            return False
        first = result["errors"][0]
        key = f"{name} {first['code']} {first['path']}"
        self._rejects[key] = self._rejects.get(key, 0) + 1
        return True

    def track_event(self, event: Any) -> str:
        """Sends an event of a class that ``benchdog events codegen`` wrote."""
        return self.track(event.EVENT_NAME, event.properties())

    def rejects(self) -> dict[str, int]:
        """The count of rejected events, by ``<name> <code> <path>`` of the first error."""
        return dict(self._rejects)
