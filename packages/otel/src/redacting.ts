import { redact } from '@benchdog-ts/core'
import type { ObserveRules } from '@benchdog-ts/core'
import type { Attributes } from '@opentelemetry/api'
import type { ExportResult } from '@opentelemetry/core'
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'

const copyWith = <T extends object>(item: T, changes: Partial<T>): T =>
  Object.assign(Object.create(Object.getPrototypeOf(item) as object) as T, item, changes)

/** A span exporter that redacts the attributes of each span and event before the export. */
export class RedactingSpanExporter implements SpanExporter {
  constructor(
    private readonly inner: SpanExporter,
    private readonly rules: ObserveRules,
  ) {}

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    Promise.all(
      spans.map(async span =>
        copyWith(span, {
          attributes: (await redact(span.attributes, this.rules)) as Attributes,
          events: await Promise.all(
            span.events.map(async e =>
              e.attributes
                ? { ...e, attributes: (await redact(e.attributes, this.rules)) as Attributes }
                : e,
            ),
          ),
        }),
      ),
    )
      .then(clean => this.inner.export(clean, done))
      .catch((error: unknown) => done({ code: 1, error: error as Error }))
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown()
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve()
  }
}

/** A log exporter that redacts the body and the attributes of each record before the export. */
export class RedactingLogExporter implements LogRecordExporter {
  constructor(
    private readonly inner: LogRecordExporter,
    private readonly rules: ObserveRules,
  ) {}

  export(records: ReadableLogRecord[], done: (result: ExportResult) => void): void {
    Promise.all(
      records.map(async record => {
        const clean = await redact(
          { body: record.body ?? null, attributes: record.attributes },
          this.rules,
        )
        // A record is read-only after the emit, so the exporter gets a plain copy.
        const copy: ReadableLogRecord = {
          hrTime: record.hrTime,
          hrTimeObserved: record.hrTimeObserved,
          ...(record.spanContext ? { spanContext: record.spanContext } : {}),
          ...(record.severityText === undefined ? {} : { severityText: record.severityText }),
          ...(record.severityNumber === undefined ? {} : { severityNumber: record.severityNumber }),
          ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
          body: clean.body as ReadableLogRecord['body'],
          resource: record.resource,
          instrumentationScope: record.instrumentationScope,
          attributes: (clean.attributes ?? {}) as ReadableLogRecord['attributes'],
          droppedAttributesCount: record.droppedAttributesCount,
        }
        return copy
      }),
    )
      .then(clean => this.inner.export(clean, done))
      .catch((error: unknown) => done({ code: 1, error: error as Error }))
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown()
  }

  forceFlush(): Promise<void> {
    return (this.inner as { forceFlush?: () => Promise<void> }).forceFlush?.() ?? Promise.resolve()
  }
}
