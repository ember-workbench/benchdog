"""Benchdog Observe for Python: a thin layer on the OpenTelemetry SDK.

``configure`` gives the Benchdog resource with the release code, OTLP/HTTP export with redaction
(OBSERVE.md section 4), the W3C trace context, code origins on spans and log records, and an
error record for each exception that a span records (OBSERVE.md section 11). Add the contrib
instrumentations of your host (Django, Flask, FastAPI, Celery, ...) after the call, and the hooks
of :mod:`benchdog_otel.django` or :mod:`benchdog_otel.flask`.
"""

from __future__ import annotations

import functools
import inspect
import logging
import os
from collections.abc import Awaitable, Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from time import time_ns
from types import TracebackType
from typing import TYPE_CHECKING, Any, ParamSpec, TypeVar, cast

from benchdog.observe import redact, release_code
from opentelemetry import _logs, context, propagate, trace
from opentelemetry._logs import LogRecord, SeverityNumber
from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk._logs.export import (
    BatchLogRecordProcessor,
    LogRecordExporter,
    SimpleLogRecordProcessor,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import (
    BatchSpanProcessor,
    SimpleSpanProcessor,
    SpanExporter,
    SpanExportResult,
)
from opentelemetry.trace import Link, Span, SpanKind, Status, StatusCode, Tracer

from ._code import (
    CodeOptions,
    LogCodeOrigin,
    caller_origin,
    exception_attributes,
    function_origin,
    is_lambda,
    relative,
)

if TYPE_CHECKING:
    from wsgiref.types import StartResponse, WSGIApplication, WSGIEnvironment

__all__ = [
    "JOB_CONTEXT_KEY",
    "TRACE_HEADERS",
    "BenchdogOtel",
    "CodeOptions",
    "LogCodeOrigin",
    "LogHandler",
    "RedactingSpanExporter",
    "TraceFilter",
    "Traced",
    "configure",
    "cors_allow_headers",
    "current",
    "flag_checked",
    "incoming_context",
    "log_fields",
    "server_timing",
    "server_timing_value",
    "traced",
]

TRACE_HEADERS = ("traceparent", "tracestate", "baggage")
"""The headers of the trace context, for the CORS allow-headers of the API."""

JOB_CONTEXT_KEY = "_benchdog_trace"
"""The key of the trace context in the payload of a job."""

R = TypeVar("R")
P = ParamSpec("P")

_active: BenchdogOtel | None = None


def current() -> BenchdogOtel | None:
    """The result of the newest :func:`configure`, for the hooks and :func:`traced`."""
    return _active


class RedactingSpanExporter(SpanExporter):
    """A span exporter that redacts the attributes of each span and event before the export."""

    def __init__(self, inner: SpanExporter, rules: dict[str, Any]) -> None:
        self.inner = inner
        self.rules = rules

    def _clean(self, attributes: Mapping[str, Any] | None) -> dict[str, Any]:
        return redact(dict(attributes or {}), self.rules)

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        clean = [
            ReadableSpan(
                name=span.name,
                context=span.context,
                parent=span.parent,
                resource=span.resource,
                attributes=self._clean(span.attributes),
                events=[
                    type(event)(event.name, self._clean(event.attributes), event.timestamp)
                    for event in span.events
                ],
                links=span.links,
                kind=span.kind,
                status=span.status,
                start_time=span.start_time,
                end_time=span.end_time,
                instrumentation_scope=span.instrumentation_scope,
            )
            for span in spans
        ]
        return self.inner.export(clean)

    def shutdown(self) -> None:
        self.inner.shutdown()

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return self.inner.force_flush(timeout_millis)


class _SpanScope:
    """A current span that records an exception with :meth:`BenchdogOtel.record_exception`.
    A class, not a generator, so the traceback starts at the frame of the ``with`` block."""

    def __init__(
        self,
        otel: BenchdogOtel | None,
        name: str,
        attributes: dict[str, Any] | None = None,
    ) -> None:
        self.otel = otel
        tracer: Tracer = otel.tracer if otel else trace.get_tracer("benchdog")
        self.inner = tracer.start_as_current_span(
            name,
            attributes=attributes,
            record_exception=False,
            set_status_on_exception=False,
        )
        self.span: Span | None = None

    def __enter__(self) -> Span:
        self.span = self.inner.__enter__()
        return self.span

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        tb: TracebackType | None,
    ) -> bool | None:
        if isinstance(error, Exception) and self.span is not None:
            if self.otel is not None:
                self.otel.record_exception(self.span, error)
            else:
                self.span.record_exception(error)
                self.span.set_status(Status(StatusCode.ERROR))
        return self.inner.__exit__(kind, error, tb)


class Traced:
    """A span around a block (``with traced("name"):``) or a function (``@traced("name")``).
    The span of a block has the origin of its caller. The span of a function has the origin of
    the function. An exception gives an error record."""

    def __init__(self, name: str, otel: BenchdogOtel | None = None) -> None:
        self.name = name
        self.otel = otel
        self._scopes: list[_SpanScope] = []

    def _owner(self) -> BenchdogOtel | None:
        return self.otel or _active

    def __enter__(self) -> Span:
        owner = self._owner()
        attributes = (
            caller_origin(owner.options.project_root)
            if owner is not None and owner.options.code_origin
            else {}
        )
        scope = _SpanScope(owner, self.name, attributes=attributes)
        self._scopes.append(scope)
        return scope.__enter__()

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        tb: TracebackType | None,
    ) -> bool | None:
        return self._scopes.pop().__exit__(kind, error, tb)

    def _scope(self, fn: Callable[..., Any]) -> _SpanScope:
        owner = self._owner()
        attributes = (
            function_origin(fn, owner.options.project_root)
            if owner is not None and owner.options.code_origin
            else {}
        )
        return _SpanScope(owner, self.name, attributes=attributes)

    def __call__(self, fn: Callable[P, R]) -> Callable[P, R]:
        if inspect.iscoroutinefunction(fn):
            run = cast(Callable[..., Awaitable[Any]], fn)

            @functools.wraps(fn)
            async def wait(*args: Any, **kwargs: Any) -> Any:
                with self._scope(fn):
                    return await run(*args, **kwargs)

            return cast(Callable[P, R], wait)

        @functools.wraps(fn)
        def call(*args: P.args, **kwargs: P.kwargs) -> R:
            with self._scope(fn):
                return fn(*args, **kwargs)

        return call


def traced(name: str) -> Traced:
    """A span around a block or a function, with the newest :func:`configure` (see
    :class:`Traced`). With no ``configure``, it uses the global tracer with no code origin."""
    return Traced(name)


_SEVERITIES = (
    (logging.CRITICAL, SeverityNumber.FATAL),
    (logging.ERROR, SeverityNumber.ERROR),
    (logging.WARNING, SeverityNumber.WARN),
    (logging.INFO, SeverityNumber.INFO),
    (logging.DEBUG, SeverityNumber.DEBUG),
)
_RECORD_FIELDS = frozenset(
    {
        *vars(logging.LogRecord("", 0, "", 0, "", None, None)),
        "message",
        "asctime",
        "taskName",
        "trace_id",
        "span_id",
    }
)


class BenchdogOtel:
    """The result of :func:`configure`."""

    def __init__(
        self,
        provider: TracerProvider,
        logger_provider: LoggerProvider | None = None,
        options: CodeOptions | None = None,
    ) -> None:
        self.provider = provider
        self.tracer = provider.get_tracer("benchdog")
        self.logger_provider = logger_provider or LoggerProvider(resource=provider.resource)
        self.logger = self.logger_provider.get_logger("benchdog")
        self.options = options or CodeOptions(project_root=os.getcwd())

    def flush(self) -> None:
        """Exports what is not exported yet."""
        self.provider.force_flush()
        self.logger_provider.force_flush()

    def shutdown(self) -> None:
        """Flushes, and stops the export."""
        self.provider.shutdown()
        self.logger_provider.shutdown()

    def traced(self, name: str) -> Traced:
        """A span around a block or a function (see :class:`Traced`)."""
        return Traced(name, self)

    def entry_origin(self, span: Span, fn: Callable[..., Any] | None) -> None:
        """Puts the origin of a view or a handler on its server span. A hook calls it."""
        if self.options.code_origin and span.is_recording():
            span.set_attributes(function_origin(fn, self.options.project_root))

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def emit(
        self,
        severity: SeverityNumber,
        severity_text: str,
        body: str | None,
        attributes: Mapping[str, Any],
        span: Span | None = None,
        timestamp: int | None = None,
    ) -> None:
        """Writes a log record in the span (default: the current span)."""
        ids = (span or trace.get_current_span()).get_span_context()
        self.logger.emit(
            LogRecord(
                timestamp=timestamp or time_ns(),
                observed_timestamp=time_ns(),
                trace_id=ids.trace_id if ids.is_valid else None,
                span_id=ids.span_id if ids.is_valid else None,
                trace_flags=ids.trace_flags if ids.is_valid else None,
                severity_text=severity_text,
                severity_number=severity,
                body=body,
                attributes=dict(attributes),
            )
        )

    def exception_record(self, error: BaseException, span: Span | None = None) -> None:
        """Writes the error record of an exception (FR-14): ``exception.*``,
        ``benchdog.fingerprint`` and ``benchdog.frames`` with the context lines."""
        attributes = exception_attributes(error, self.options)
        self.emit(SeverityNumber.ERROR, "ERROR", attributes["exception.message"], attributes, span)

    def record_exception(self, span: Span, error: BaseException) -> None:
        """Records the exception on the span with the error status, and writes its error
        record."""
        span.record_exception(error)
        span.set_status(Status(StatusCode.ERROR))
        self.exception_record(error, span)

    def log_handler(self, level: int = logging.NOTSET) -> LogHandler:
        """A logging handler that exports each record with its caller (see :class:`LogHandler`)."""
        return LogHandler(self, level)

    def enqueue_job(
        self, name: str, data: Mapping[str, Any], enqueue: Callable[[dict[str, Any]], R]
    ) -> R:
        """Enqueues a job in a producer span. The payload carries the trace context, so the
        worker span is in the same trace. Works with any queue (Celery:
        ``lambda payload: task.delay(payload)``)."""
        with self.tracer.start_as_current_span(
            f"send {name}",
            kind=SpanKind.PRODUCER,
            attributes={"messaging.operation.type": "send"},
        ):
            carrier: dict[str, str] = {}
            propagate.inject(carrier)
            return enqueue({**data, JOB_CONTEXT_KEY: carrier})

    def run_job(self, name: str, data: Mapping[str, Any], fn: Callable[[], R]) -> R:
        """Runs a job in a consumer span: a child of the producer span of the payload, with a
        link to it. The span has the origin of ``fn`` (of the caller for a lambda). An error ends
        the span with the error status, writes its error record, and is raised again."""
        parent = propagate.extract(data.get(JOB_CONTEXT_KEY) or {})
        producer = trace.get_current_span(parent).get_span_context()
        links = [Link(producer)] if producer.is_valid else []
        attributes: dict[str, Any] = {"messaging.operation.type": "process"}
        if self.options.code_origin:
            root = self.options.project_root
            found = {} if is_lambda(fn) else function_origin(fn, root)
            attributes.update(found or caller_origin(root))
        with self.tracer.start_as_current_span(
            f"process {name}",
            context=parent,
            kind=SpanKind.CONSUMER,
            links=links,
            attributes=attributes,
            record_exception=False,
            set_status_on_exception=False,
        ) as span:
            try:
                return fn()
            except Exception as error:
                self.record_exception(span, error)
                raise


def _release_code(repository_url: str | None, commit: str | None) -> dict[str, str]:
    """The release code of the environment, then of the given values."""
    given = {"BENCHDOG_REPOSITORY_URL": repository_url, "BENCHDOG_COMMIT": commit}
    return {
        **release_code(dict(os.environ)),
        **release_code({k: v for k, v in given.items() if v}),
    }


def _resource(
    service: str, environment: str, release: str | None, code: dict[str, str]
) -> Resource:
    attributes = {"service.name": service, "deployment.environment.name": environment}
    if release:
        attributes["service.version"] = release
    if "repositoryUrl" in code:
        attributes["vcs.repository.url.full"] = code["repositoryUrl"]
    if "commit" in code:
        attributes["vcs.ref.head.revision"] = code["commit"]
    return Resource.create(attributes)


def _tracer_provider(resource: Resource, exporter: SpanExporter, batch: bool) -> TracerProvider:
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(
        BatchSpanProcessor(exporter) if batch else SimpleSpanProcessor(exporter)
    )
    return provider


def _logger_provider(
    resource: Resource, exporter: LogRecordExporter, batch: bool
) -> LoggerProvider:
    provider = LoggerProvider(resource=resource)
    provider.add_log_record_processor(
        BatchLogRecordProcessor(exporter) if batch else SimpleLogRecordProcessor(exporter)
    )
    return provider


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def configure(
    *,
    service: str,
    environment: str,
    release: str | None = None,
    endpoint: str = "http://localhost:4318",
    rules: dict[str, Any] | None = None,
    exporter: SpanExporter | None = None,
    log_exporter: LogRecordExporter | None = None,
    batch: bool = True,
    install: bool = True,
    code_origin: bool = True,
    log_code_origin: LogCodeOrigin = "warn",
    context_lines: bool = True,
    repository_url: str | None = None,
    commit: str | None = None,
    project_root: str | None = None,
) -> BenchdogOtel:
    """Starts OpenTelemetry the Benchdog way. ``install=False`` keeps the global tracer and
    logger providers as they are (OpenTelemetry sets them only once in a process), for tests.

    ``repository_url`` and ``commit`` default to the environment (``BENCHDOG_REPOSITORY_URL``,
    ``BENCHDOG_COMMIT`` and the CI variables), and ``project_root`` to the current folder.
    """
    global _active
    rules = rules or {}
    resource = _resource(service, environment, release, _release_code(repository_url, commit))
    base = endpoint.rstrip("/")
    spans = RedactingSpanExporter(exporter or OTLPSpanExporter(endpoint=f"{base}/v1/traces"), rules)
    logs = log_exporter or OTLPLogExporter(endpoint=f"{base}/v1/logs")
    provider = _tracer_provider(resource, spans, batch)
    logger_provider = _logger_provider(resource, logs, batch)
    if install:
        trace.set_tracer_provider(provider)
        _logs.set_logger_provider(logger_provider)
    options = CodeOptions(
        code_origin=code_origin,
        log_code_origin=log_code_origin,
        context_lines=context_lines,
        project_root=os.path.abspath(project_root or os.getcwd()),
        rules=rules,
    )
    _active = BenchdogOtel(provider, logger_provider, options)
    return _active


def flag_checked(key: str, variation: str | None) -> None:
    """Adds a flag check to the current span: ``feature_flag.<key>`` is the variation. Give it
    to ``benchdog.Client(on_evaluation=flag_checked)``."""
    trace.get_current_span().set_attribute(f"feature_flag.{key}", variation or "")


def log_fields() -> dict[str, str]:
    """The ids of the current span, for a log line."""
    span = trace.get_current_span().get_span_context()
    if not span.is_valid:
        return {}
    return {"trace_id": format(span.trace_id, "032x"), "span_id": format(span.span_id, "016x")}


class TraceFilter(logging.Filter):
    """A logging filter that adds ``trace_id`` and ``span_id`` to each record. Use
    ``%(trace_id)s`` in the format.

    It also adds the caller (FR-13): ``code.function.name``, ``code.file.path`` (relative to the
    project root) and ``code.line.number``, from ``funcName``, ``pathname`` and ``lineno`` of the
    record, with no stack capture. ``log_code_origin`` and ``project_root`` default to the
    options of the newest :func:`configure` (``"warn"`` and the current folder with none).
    """

    def __init__(
        self,
        log_code_origin: LogCodeOrigin | None = None,
        project_root: str | None = None,
        name: str = "",
    ) -> None:
        super().__init__(name)
        self.log_code_origin = log_code_origin
        self.project_root = project_root

    def _level(self, options: CodeOptions | None) -> LogCodeOrigin:
        if self.log_code_origin is not None:
            return self.log_code_origin
        return options.log_code_origin if options is not None else "warn"

    def _root(self, options: CodeOptions | None) -> str:
        return self.project_root or (options.project_root if options else os.getcwd())

    def filter(self, record: logging.LogRecord) -> bool:
        fields = log_fields()
        record.trace_id = fields.get("trace_id", "")
        record.span_id = fields.get("span_id", "")
        options = _active.options if _active is not None else None
        level = self._level(options)
        if level == "all" or (level == "warn" and record.levelno >= logging.WARNING):
            record.__dict__.update(
                {
                    "code.function.name": record.funcName,
                    "code.file.path": relative(record.pathname, self._root(options)),
                    "code.line.number": record.lineno,
                }
            )
        return True


class LogHandler(logging.Handler):
    """A logging handler that exports each record as an OpenTelemetry log record, in the trace
    of the current span, with the caller of :class:`TraceFilter` and the extra fields. The body
    and the attributes pass through the redaction rules. Get it with
    :meth:`BenchdogOtel.log_handler`."""

    def __init__(self, otel: BenchdogOtel, level: int = logging.NOTSET) -> None:
        super().__init__(level)
        self.otel = otel
        self.addFilter(TraceFilter(otel.options.log_code_origin, otel.options.project_root))

    def emit(self, record: logging.LogRecord) -> None:
        try:
            attributes = {
                k: v if isinstance(v, (str, bool, int, float)) else str(v)
                for k, v in vars(record).items()
                if k not in _RECORD_FIELDS
            }
            rules = self.otel.options.rules or {}
            clean = redact({"body": record.getMessage(), **attributes}, rules)
            body = clean.pop("body", None)
            severity = next(
                (number for level, number in _SEVERITIES if record.levelno >= level),
                SeverityNumber.TRACE,
            )
            timestamp = int(record.created * 1e9)
            self.otel.emit(severity, record.levelname, body, clean, timestamp=timestamp)
        except Exception:
            self.handleError(record)


def cors_allow_headers(existing: Sequence[str]) -> list[str]:
    """Adds :data:`TRACE_HEADERS` to a CORS allow-headers list."""
    lower = {h.lower() for h in existing}
    return [*existing, *(h for h in TRACE_HEADERS if h not in lower)]


@contextmanager
def incoming_context(headers: Mapping[str, str]) -> Iterator[None]:
    """Runs the block in the trace context of incoming request headers."""
    carrier = {k.lower(): v for k, v in headers.items()}
    token = context.attach(propagate.extract(carrier))
    try:
        yield
    finally:
        context.detach(token)


def server_timing_value(span: Span | None = None) -> str | None:
    """The ``Server-Timing`` entry of the span (default: the current span), or ``None`` with no
    span: ``traceparent;desc="00-<trace>-<span>-01"`` (FR-8). The flags are ``00`` for a span
    that is not sampled. Version 00 has only the sampled flag, so the other flags are not sent."""
    ids = (span or trace.get_current_span()).get_span_context()
    if not ids.is_valid:
        return None
    trace_id, span_id = format(ids.trace_id, "032x"), format(ids.span_id, "016x")
    flags = "01" if ids.trace_flags.sampled else "00"
    return f'traceparent;desc="00-{trace_id}-{span_id}-{flags}"'


def is_html(content_type: str | None) -> bool:
    return (content_type or "").lower().startswith("text/html")


def server_timing(app: WSGIApplication) -> WSGIApplication:
    """A WSGI middleware that adds the ``Server-Timing`` entry of the current span to each
    ``text/html`` response. The RUM core reads it, and puts the page load in the trace of the
    request. Put it inside the WSGI instrumentation, so its span is current."""

    def wrapped(environ: WSGIEnvironment, start_response: StartResponse) -> Iterable[bytes]:
        value = server_timing_value()

        def start(
            status: str,
            headers: list[tuple[str, str]],
            exc_info: Any = None,
        ) -> Callable[[bytes], object]:
            types = [v for k, v in headers if k.lower() == "content-type"]
            if value is not None and types and is_html(types[0]):
                headers = [*headers, ("Server-Timing", value)]
            return start_response(status, headers, exc_info)

        return app(environ, cast("StartResponse", start))

    return wrapped
