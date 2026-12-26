"""Code origin, the log caller, exception issues and Server-Timing (OBSERVE.md section 11)."""

import inspect
import json
import logging
import statistics
import sys
import time
import traceback
from collections.abc import Callable, Iterable, Iterator, Sequence
from pathlib import Path
from typing import Any

import pytest
from benchdog.observe import fingerprint
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult
from opentelemetry.trace import SpanKind
from telemetry import Telemetry, lines

import benchdog_otel
from benchdog_otel import BenchdogOtel

REPOSITORY = "https://github.com/alder/shop"
COMMIT = "3f9a2c1d4e5f60718293a4b5c6d7e8f901234567"


@pytest.fixture
def telemetry(tmp_path: Path) -> Iterator[Telemetry]:
    started = Telemetry(tmp_path)
    yield started
    started.otel.shutdown()


# ---- The resource (FR-11) ----


def test_the_resource_has_the_release_code_of_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BENCHDOG_REPOSITORY_URL", "git@github.com:alder/shop.git")
    monkeypatch.setenv("GITHUB_SHA", COMMIT.upper())
    started = Telemetry(tmp_path)
    resource = started.otel.provider.resource.attributes
    assert resource["vcs.repository.url.full"] == REPOSITORY
    assert resource["vcs.ref.head.revision"] == COMMIT

    given = Telemetry(tmp_path, repository_url="https://gitlab.com/alder/api", commit="abc1234")
    resource = given.otel.provider.resource.attributes
    assert resource["vcs.repository.url.full"] == "https://gitlab.com/alder/api"
    assert resource["vcs.ref.head.revision"] == "abc1234"

    for name in ("BENCHDOG_REPOSITORY_URL", "GITHUB_SHA", "GITHUB_REPOSITORY", "CI_COMMIT_SHA"):
        monkeypatch.delenv(name, raising=False)
    unknown = Telemetry(tmp_path).otel.provider.resource.attributes
    assert "vcs.repository.url.full" not in unknown
    assert "vcs.ref.head.revision" not in unknown


# ---- Code origin on spans (FR-12) ----

CHARGE = lines(
    (1, "import benchdog_otel"),
    (5, "def charge(otel):"),
    (6, "    with otel.traced('PaymentService.charge'):"),
    (7, "        pass"),
    (10, "def refund():"),
    (11, "    with benchdog_otel.traced('PaymentService.refund'):"),
    (12, "        pass"),
    (15, "@benchdog_otel.traced('PaymentService.capture')"),
    (16, "def capture(amount):"),
    (17, "    return amount * 2"),
)


def test_traced_spans_have_the_origin_of_the_caller(telemetry: Telemetry) -> None:
    charge = telemetry.load("billing/payments.py", CHARGE)
    charge.charge(telemetry.otel)
    charge.refund()
    assert charge.capture(21) == 42
    assert telemetry.code("PaymentService.charge") == {
        "code.function.name": "charge",
        "code.file.path": "billing/payments.py",
        "code.line.number": 6,
    }
    # The module function uses the newest configure.
    assert telemetry.code("PaymentService.refund")["code.line.number"] == 11
    # The decorator gives the decorated function.
    assert telemetry.code("PaymentService.capture") == {
        "code.function.name": "capture",
        "code.file.path": "billing/payments.py",
        "code.line.number": 15,
    }


def test_the_origin_skips_library_frames(telemetry: Telemetry) -> None:
    library = telemetry.load(
        ".venv/lib/python3.12/site-packages/mailer/send.py",
        lines(
            (1, "def send(otel):"), (2, "    with otel.traced('mailer.send'):"), (3, "        pass")
        ),
    )
    app = telemetry.load(
        "notify/jobs.py",
        lines((1, "def deliver(otel, send):"), (2, "    send(otel)")),
    )
    app.deliver(telemetry.otel, library.send)
    assert telemetry.code("mailer.send") == {
        "code.function.name": "deliver",
        "code.file.path": "notify/jobs.py",
        "code.line.number": 2,
    }


def test_the_job_span_has_the_origin_of_the_job(telemetry: Telemetry) -> None:
    jobs = telemetry.load(
        "notify/receipts.py",
        lines((3, "def send_receipt():"), (4, "    return 'sent'")),
    )
    queue: list[dict[str, Any]] = []
    telemetry.otel.enqueue_job("send-receipt", {"order": 7}, queue.append)
    assert telemetry.otel.run_job("send-receipt", queue[0], jobs.send_receipt) == "sent"
    assert telemetry.code("process send-receipt") == {
        "code.function.name": "send_receipt",
        "code.file.path": "notify/receipts.py",
        "code.line.number": 3,
    }
    # A lambda gives the caller of run_job.
    line = sys._getframe().f_lineno + 1
    telemetry.otel.run_job("send-receipt", queue[0], lambda: None)
    origin = [
        {k: v for k, v in (s.attributes or {}).items() if k.startswith("code.")}
        for s in telemetry.spans.get_finished_spans()
        if s.name == "process send-receipt"
    ][-1]
    assert origin == {
        "code.function.name": "test_the_job_span_has_the_origin_of_the_job",
        "code.file.path": __file__,
        "code.line.number": line,
    }


def test_code_origin_false_turns_it_off(tmp_path: Path) -> None:
    started = Telemetry(tmp_path, code_origin=False)
    charge = started.load("billing/payments.py", CHARGE)
    charge.charge(started.otel)
    charge.capture(1)
    started.otel.run_job("send-receipt", {}, charge.refund)
    assert {k for s in started.spans.get_finished_spans() for k in s.attributes or {}} & {
        "code.function.name",
        "code.file.path",
        "code.line.number",
    } == set()


# ---- The log caller (FR-13, NFR-2) ----

VIEWS = lines(
    (1, "import logging"),
    (3, "log = logging.getLogger('recs')"),
    (40, "def checkout():"),
    (41, "    log.info('Checkout started')"),
    (44, "    log.warning('Card declined')"),
)


class Keep(logging.Handler):
    """A handler that keeps each record."""

    def __init__(self) -> None:
        super().__init__()
        self.records: list[logging.LogRecord] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


def code_of(record: logging.LogRecord) -> dict[str, Any]:
    return {k: v for k, v in vars(record).items() if k.startswith("code.")}


def logged(
    telemetry: Telemetry, filter: logging.Filter, handlers: Iterable[logging.Handler] = ()
) -> list[logging.LogRecord]:
    """Runs the checkout view with the filter on its logger, and gives the records."""
    views = telemetry.load("recs/views.py", VIEWS)
    keep = Keep()
    keep.addFilter(filter)
    logger = logging.getLogger("recs")
    logger.setLevel(logging.INFO)
    every = [keep, *handlers]
    for handler in every:
        logger.addHandler(handler)
    try:
        views.checkout()
    finally:
        for handler in every:
            logger.removeHandler(handler)
    return keep.records


def test_the_log_filter_adds_the_caller_at_warn_and_above(telemetry: Telemetry) -> None:
    info, warning = logged(telemetry, benchdog_otel.TraceFilter())
    assert code_of(info) == {}
    assert code_of(warning) == {
        "code.function.name": "checkout",
        "code.file.path": "recs/views.py",
        "code.line.number": 44,
    }


def test_log_code_origin_all_and_false(tmp_path: Path) -> None:
    every = Telemetry(tmp_path, log_code_origin="all")
    info, _ = logged(every, benchdog_otel.TraceFilter())
    assert code_of(info)["code.line.number"] == 41
    none = Telemetry(tmp_path, log_code_origin=False)
    assert [code_of(r) for r in logged(none, benchdog_otel.TraceFilter())] == [{}, {}]


def test_the_log_filter_arguments_win_over_the_options_of_the_wheel(tmp_path: Path) -> None:
    quiet = Telemetry(tmp_path, log_code_origin=False)
    everything = benchdog_otel.TraceFilter(
        log_code_origin="all", project_root=str(tmp_path / "recs")
    )
    info, _ = logged(quiet, everything)
    assert code_of(info) == {
        "code.function.name": "checkout",
        "code.file.path": "views.py",
        "code.line.number": 41,
    }
    warn = Telemetry(tmp_path, log_code_origin="all")
    info, warning = logged(warn, benchdog_otel.TraceFilter(log_code_origin="warn"))
    assert code_of(info) == {}
    assert code_of(warning)["code.line.number"] == 44


def test_the_log_filter_without_a_wheel_uses_warn_and_the_current_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    started = Telemetry(tmp_path)
    monkeypatch.setattr(benchdog_otel, "_active", None)
    monkeypatch.chdir(tmp_path)
    info, warning = logged(started, benchdog_otel.TraceFilter())
    assert code_of(info) == {}
    assert code_of(warning) == {
        "code.function.name": "checkout",
        "code.file.path": "recs/views.py",
        "code.line.number": 44,
    }


def test_the_log_handler_exports_the_caller(telemetry: Telemetry) -> None:
    handler = telemetry.otel.log_handler()
    with telemetry.otel.tracer.start_as_current_span("GET /checkout") as span:
        logged(telemetry, logging.Filter(), [handler])
    info, warning = (r.log_record for r in telemetry.records())
    assert info.body == "Checkout started"
    attributes = dict(warning.attributes or {})
    assert {k: v for k, v in attributes.items() if k.startswith("code.")} == {
        "code.function.name": "checkout",
        "code.file.path": "recs/views.py",
        "code.line.number": 44,
    }
    assert (warning.severity_text, warning.body) == ("WARNING", "Card declined")
    assert warning.trace_id == span.get_span_context().trace_id
    assert warning.span_id == span.get_span_context().span_id


def counting(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Counts each stack capture: the frame and stack functions of sys, inspect and traceback."""
    calls: list[str] = []
    getframe = sys._getframe

    def frame(depth: int = 0) -> Any:
        calls.append("sys._getframe")
        return getframe(depth + 1)

    monkeypatch.setattr(sys, "_getframe", frame)
    for owner, names in [
        (inspect, ["stack", "currentframe", "getouterframes", "getsourcelines"]),
        (traceback, ["extract_stack", "walk_stack", "format_stack"]),
    ]:
        for name in names:
            real: Callable[..., Any] = getattr(owner, name)

            def wrapped(*args: Any, _real: Any = real, _name: str = name, **kwargs: Any) -> Any:
                calls.append(_name)
                return _real(*args, **kwargs)

            monkeypatch.setattr(owner, name, wrapped)
    return calls


def test_the_logging_path_makes_no_extra_stack_capture(
    telemetry: Telemetry, monkeypatch: pytest.MonkeyPatch
) -> None:
    telemetry.load("recs/views.py", VIEWS)
    calls = counting(monkeypatch)
    logged(telemetry, logging.Filter())
    plain = len(calls)
    calls.clear()
    records = logged(telemetry, benchdog_otel.TraceFilter(log_code_origin="all"))
    print(f"stack captures: {plain} without the filter, {len(calls)} with it")
    assert code_of(records[0])["code.line.number"] == 41
    assert len(calls) == plain


# ---- Exception issues (FR-14) ----

PAYMENTS = lines(
    (1, "import benchdog_otel"),
    (3, "class PaymentDeclined(Exception):"),
    (4, "    pass"),
    (20, "def charge(otel, amount):"),
    (21, "    with otel.traced('PaymentService.charge'):"),
    (22, "        return authorize(amount)"),
    (24, "def authorize(amount):"),
    (25, '    api_key = "sk_live_fixture123"'),
    (26, "    if amount > 100:"),
    (27, "        raise PaymentDeclined(f'card_declined for order {amount}')"),
    (28, "    return api_key"),
)


def declined(telemetry: Telemetry, prefix: str = "") -> dict[str, Any]:
    payments = telemetry.load("billing/payments.py", prefix + PAYMENTS)
    with pytest.raises(payments.PaymentDeclined):
        payments.charge(telemetry.otel, 250)
    return telemetry.error()


def test_a_traced_exception_writes_an_error_record_with_frames(telemetry: Telemetry) -> None:
    record = declined(telemetry)
    span = telemetry.span("PaymentService.charge")
    assert span.status.status_code.name == "ERROR"
    [log] = [r.log_record for r in telemetry.records()]
    assert span.context is not None
    assert (log.trace_id, log.span_id) == (span.context.trace_id, span.context.span_id)
    assert log.severity_number is not None
    assert log.severity_number.value == 17
    assert record["exception.type"] == "PaymentDeclined"
    assert record["exception.message"] == "card_declined for order 250"
    assert "raise PaymentDeclined" in record["exception.stacktrace"]
    frames = json.loads(record["benchdog.frames"])
    assert frames[0] == {
        "function": "authorize",
        "file": "billing/payments.py",
        "line": 27,
        "inApp": True,
        "context": {
            "start": 24,
            "hit": 27,
            "lines": [
                "def authorize(amount):",
                '    api_key = "[REDACTED]"',
                "    if amount > 100:",
                "        raise PaymentDeclined(f'card_declined for order {amount}')",
                "    return api_key",
            ],
        },
    }
    assert [(f["function"], f["file"], f["line"]) for f in frames[1:2]] == [
        ("charge", "billing/payments.py", 22)
    ]
    structured = {"type": "PaymentDeclined", "message": record["exception.message"]}
    assert record["benchdog.fingerprint"] == fingerprint({**structured, "frames": frames})


def test_two_line_numbers_give_one_fingerprint(tmp_path: Path) -> None:
    first = declined(Telemetry(tmp_path / "1.0"))
    second = declined(Telemetry(tmp_path / "1.1"), prefix="\n\n\n")
    assert json.loads(second["benchdog.frames"])[0]["line"] == 30
    assert second["benchdog.fingerprint"] == first["benchdog.fingerprint"]


def test_a_secret_in_a_context_line_is_redacted(telemetry: Telemetry) -> None:
    record = declined(telemetry)
    assert "sk_live_" not in json.dumps(record)


def test_context_lines_false_turns_them_off(tmp_path: Path) -> None:
    record = declined(Telemetry(tmp_path, context_lines=False))
    frames = json.loads(record["benchdog.frames"])
    assert [f.get("context") for f in frames[:2]] == [None, None]
    assert frames[0]["line"] == 27


CHAIN = lines(
    (1, "import benchdog_otel"),
    (3, "def step(otel, depth):"),
    (4, "    if depth == 0:"),
    (5, "        raise ValueError('bottom')"),
    (6, "    return step(otel, depth - 1)"),
    (8, "def run(otel):"),
    (9, "    with otel.traced('chain'):"),
    (10, "        return step(otel, 6)"),
)


def test_only_five_app_frames_keep_their_context(telemetry: Telemetry) -> None:
    chain = telemetry.load("deep/chain.py", CHAIN)
    with pytest.raises(ValueError, match="bottom"):
        chain.run(telemetry.otel)
    frames = json.loads(telemetry.error()["benchdog.frames"])
    assert len(frames) == 8
    assert all(f["inApp"] for f in frames)
    assert ["context" in f for f in frames] == [True] * 5 + [False] * 3
    assert frames[0]["context"]["hit"] == 5


def test_a_frame_with_no_source_line_has_no_context(telemetry: Telemetry) -> None:
    missing = str(telemetry.root / "gone" / "generated.py")
    namespace: dict[str, Any] = {}
    exec(compile("def fail():\n    raise ValueError('generated')\n", missing, "exec"), namespace)
    with pytest.raises(ValueError, match="generated"), telemetry.otel.traced("generated"):
        namespace["fail"]()
    frames = json.loads(telemetry.error()["benchdog.frames"])
    assert (frames[0]["function"], frames[0]["file"], frames[0]["inApp"]) == (
        "fail",
        "gone/generated.py",
        True,
    )
    assert "context" not in frames[0]
    assert "context" in frames[1]


def test_a_failed_job_writes_an_error_record(telemetry: Telemetry) -> None:
    payments = telemetry.load("billing/payments.py", PAYMENTS)
    with pytest.raises(payments.PaymentDeclined):
        telemetry.otel.run_job("charge", {}, lambda: payments.authorize(500))
    record = telemetry.error()
    assert json.loads(record["benchdog.frames"])[0]["line"] == 27
    span = telemetry.span("process charge")
    assert span.context is not None
    [log] = [r.log_record for r in telemetry.records()]
    assert log.span_id == span.context.span_id


# ---- Server-Timing (FR-8) ----


def wsgi_app(content_type: str) -> Callable[..., Iterable[bytes]]:
    def app(environ: dict[str, Any], start_response: Callable[..., Any]) -> Iterable[bytes]:
        start_response("200 OK", [("Content-Type", content_type)])
        return [b"ok"]

    return app


def test_the_wsgi_middleware_adds_server_timing_to_html(telemetry: Telemetry) -> None:
    sent: dict[str, list[tuple[str, str]]] = {}

    def start_response(status: str, headers: list[tuple[str, str]], exc_info: Any = None) -> Any:
        sent[status] = headers

    for content_type in ("text/html; charset=utf-8", "application/json"):
        app = benchdog_otel.server_timing(wsgi_app(content_type))
        with telemetry.otel.tracer.start_as_current_span("GET /", kind=SpanKind.SERVER) as span:
            assert list(app({}, start_response)) == [b"ok"]
        context = span.get_span_context()
        timing = [v for k, v in sent.pop("200 OK") if k == "Server-Timing"]
        if content_type.startswith("text/html"):
            trace_id = format(context.trace_id, "032x")
            span_id = format(context.span_id, "016x")
            assert timing == [f'traceparent;desc="00-{trace_id}-{span_id}-01"']
        else:
            assert timing == []
    # With no span, the header is not there.
    benchdog_otel.server_timing(wsgi_app("text/html"))({}, start_response)
    assert [k for k, _ in sent["200 OK"]] == ["Content-Type"]


# ---- The cost of the code origin (NFR-2) ----


class Discard(SpanExporter):
    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        return SpanExportResult.SUCCESS


def p50_of_traced_calls(otel: BenchdogOtel, count: int) -> float:
    """The p50 time of a traced call, in µs."""
    took: list[int] = []
    for _ in range(count):
        start = time.perf_counter_ns()
        with otel.traced("work"):
            pass
        took.append(time.perf_counter_ns() - start)
    return statistics.median(took) / 1000


def test_the_code_origin_adds_30_microseconds_or_less_at_p50(tmp_path: Path) -> None:
    def started(code_origin: bool) -> BenchdogOtel:
        return benchdog_otel.configure(
            service="bench",
            environment="test",
            exporter=Discard(),
            batch=False,
            install=False,
            project_root=str(tmp_path),
            code_origin=code_origin,
        )

    on, off = started(True), started(False)
    p50_of_traced_calls(on, 1000)
    p50_of_traced_calls(off, 1000)
    with_origin = p50_of_traced_calls(on, 10_000)
    without = p50_of_traced_calls(off, 10_000)
    print(f"p50: {with_origin:.1f} µs with the code origin, {without:.1f} µs without")
    assert with_origin - without <= 30
