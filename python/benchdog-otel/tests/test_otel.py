from collections.abc import Iterator
from typing import Any

import pytest
from benchdog import Client, MemoryStore
from opentelemetry import _logs, trace
from opentelemetry._logs import SeverityNumber
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind
from telemetry import KeepLogs

import benchdog_otel
from benchdog_otel import BenchdogOtel

BROWSER_TRACE = "0af7651916cd43dd8448eb211c80319c"
BROWSER_SPAN = "b7ad6b7169203331"
RULES = {"redact": [{"id": "mail", "detect": ["email"], "action": "mask"}]}


@pytest.fixture
def otel() -> Iterator[tuple[BenchdogOtel, InMemorySpanExporter]]:
    exporter = InMemorySpanExporter()
    started = benchdog_otel.configure(
        service="shop-api",
        environment="production",
        release="2.0.0",
        rules=RULES,
        exporter=exporter,
        batch=False,
        install=False,
    )
    yield started, exporter
    started.shutdown()


def click_to_job(started: BenchdogOtel) -> dict[str, str]:
    """A request from a browser click: a flag check, a log line and a job, then the worker."""
    store = MemoryStore()
    flag = {"key": "new-checkout", "gates": {"boolean": True}}
    store.write(
        "production",
        {"kind": "putFlag", "flag": flag},
        {"actor": {"id": "seed"}, "source": "code"},
    )
    flags = Client(store, "production", on_evaluation=benchdog_otel.flag_checked)
    flags.refresh()
    queue: list[dict[str, Any]] = []
    fields: dict[str, str] = {}
    headers = {"Traceparent": f"00-{BROWSER_TRACE}-{BROWSER_SPAN}-01"}
    with (
        benchdog_otel.incoming_context(headers),
        started.tracer.start_as_current_span("POST /checkout", kind=SpanKind.SERVER) as span,
    ):
        span.set_attribute("enduser.email", "joe@example.com")
        flags.enabled("new-checkout")
        fields = benchdog_otel.log_fields()
        started.enqueue_job("send-receipt", {"order": 7}, queue.append)
    started.run_job("send-receipt", queue[0], lambda: None)
    return fields


def parent_name(span: ReadableSpan, spans: list[ReadableSpan]) -> str:
    if span.parent is None:
        return "root"
    if format(span.parent.span_id, "016x") == BROWSER_SPAN:
        return "browser click"
    found = [s.name for s in spans if s.context and s.context.span_id == span.parent.span_id]
    return found[0] if found else "root"


def test_keeps_one_trace_from_the_browser_click_to_the_job(
    otel: tuple[BenchdogOtel, InMemorySpanExporter],
) -> None:
    started, exporter = otel
    click_to_job(started)
    spans = list(exporter.get_finished_spans())
    tree = [f"{s.name} {s.kind.name} {parent_name(s, spans)}" for s in spans]
    assert tree == [
        "send send-receipt PRODUCER POST /checkout",
        "POST /checkout SERVER browser click",
        "process send-receipt CONSUMER send send-receipt",
    ]
    assert {format(s.context.trace_id, "032x") for s in spans if s.context} == {BROWSER_TRACE}
    job = spans[2]
    producer = spans[0].context
    assert producer is not None
    assert [link.context.span_id for link in job.links] == [producer.span_id]


def test_adds_flag_checks_redacts_and_gives_log_fields(
    otel: tuple[BenchdogOtel, InMemorySpanExporter],
) -> None:
    started, exporter = otel
    fields = click_to_job(started)
    server = next(s for s in exporter.get_finished_spans() if s.name == "POST /checkout")
    assert dict(server.attributes or {}) == {
        "enduser.email": "[REDACTED]",
        "feature_flag.new-checkout": "on",
    }
    assert server.context is not None
    assert fields == {"trace_id": BROWSER_TRACE, "span_id": format(server.context.span_id, "016x")}
    assert benchdog_otel.log_fields() == {}


def test_has_the_resource_and_the_cors_headers(
    otel: tuple[BenchdogOtel, InMemorySpanExporter],
) -> None:
    started, exporter = otel
    click_to_job(started)
    attributes = exporter.get_finished_spans()[0].resource.attributes
    assert {k: attributes[k] for k in ("service.name", "deployment.environment.name")} == {
        "service.name": "shop-api",
        "deployment.environment.name": "production",
    }
    assert attributes["service.version"] == "2.0.0"
    assert benchdog_otel.cors_allow_headers(["content-type", "traceparent"]) == [
        "content-type",
        "traceparent",
        "tracestate",
        "baggage",
    ]


def test_the_log_filter_adds_the_trace_ids(
    otel: tuple[BenchdogOtel, InMemorySpanExporter],
) -> None:
    import logging

    started, _ = otel
    record = logging.LogRecord("app", logging.INFO, __file__, 1, "paid", None, None)
    with started.tracer.start_as_current_span("work") as span:
        benchdog_otel.TraceFilter().filter(record)
        ids = format(span.get_span_context().trace_id, "032x")
    assert getattr(record, "trace_id", None) == ids


def test_configure_without_release_or_install_keeps_the_global_providers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    installed: list[object] = []
    monkeypatch.setattr(trace, "set_tracer_provider", installed.append)
    monkeypatch.setattr(_logs, "set_logger_provider", installed.append)
    exporter = InMemorySpanExporter()
    kept = benchdog_otel.configure(
        service="shop-api", environment="staging", exporter=exporter, install=False, batch=False
    )
    assert installed == []
    assert "service.version" not in kept.provider.resource.attributes
    kept.shutdown()

    started = benchdog_otel.configure(
        service="shop-api", environment="staging", exporter=exporter, batch=False
    )
    assert installed == [started.provider, started.logger_provider]
    started.shutdown()


def test_configure_exports_to_the_endpoint_and_waits_for_the_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    endpoints: list[str] = []
    kept: list[Any] = []

    class Spans(InMemorySpanExporter):
        def __init__(self, endpoint: str) -> None:
            super().__init__()
            endpoints.append(endpoint)
            kept.append(self)

    class Logs(KeepLogs):
        def __init__(self, endpoint: str) -> None:
            super().__init__()
            endpoints.append(endpoint)
            kept.append(self)

    monkeypatch.setattr(benchdog_otel, "OTLPSpanExporter", Spans)
    monkeypatch.setattr(benchdog_otel, "OTLPLogExporter", Logs)
    started = benchdog_otel.configure(
        service="shop-api", environment="staging", endpoint="http://collector:4318/", install=False
    )
    assert endpoints == ["http://collector:4318/v1/traces", "http://collector:4318/v1/logs"]
    spans, logs = kept
    with started.tracer.start_as_current_span("work"):
        started.emit(SeverityNumber.INFO, "INFO", "hello", {})
    assert spans.get_finished_spans() == ()
    assert logs.get_finished_logs() == []
    started.flush()
    assert [s.name for s in spans.get_finished_spans()] == ["work"]
    assert [r.log_record.body for r in logs.get_finished_logs()] == ["hello"]
    started.shutdown()
