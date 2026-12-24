// A copy of spec/schema/migrate/plan.schema.json. A test fails when it is old.
// To write it again: node packages/migrate/scripts/copy-schema.mjs
export const PLAN_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://ember-workbench.dev/benchdog/schema/migrate/plan.schema.json',
  title: 'Migration plan (Migrate 1)',
  description:
    'One stateful migration. The plan has no raw SQL operation: a transform is a set of expressions from the closed grammar, or the name of a hook in the host code.',
  type: 'object',
  required: ['id', 'spec', 'shape', 'adapter', 'source', 'target', 'transform', 'flag', 'owner'],
  additionalProperties: false,
  properties: {
    id: {
      $ref: '#/$defs/identifier',
    },
    spec: {
      const: 1,
    },
    shape: {
      enum: ['same_table', 'move_field', 'table_rewrite', 'cross_store'],
    },
    adapter: {
      type: 'object',
      required: ['migrator', 'store'],
      additionalProperties: false,
      properties: {
        migrator: {
          enum: ['rails', 'django', 'prisma', 'drizzle', 'kysely', 'alembic', 'sql', 'salesforce'],
        },
        store: {
          $ref: '#/$defs/store',
        },
      },
    },
    source: {
      type: 'object',
      required: ['table', 'columns'],
      additionalProperties: false,
      properties: {
        store: {
          $ref: '#/$defs/store',
        },
        table: {
          $ref: '#/$defs/name',
        },
        columns: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: {
            $ref: '#/$defs/name',
          },
        },
        key: {
          $ref: '#/$defs/name',
        },
      },
    },
    target: {
      type: 'object',
      required: ['table', 'columns'],
      additionalProperties: false,
      properties: {
        store: {
          $ref: '#/$defs/store',
        },
        table: {
          $ref: '#/$defs/name',
        },
        columns: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['name', 'type'],
            additionalProperties: false,
            properties: {
              name: {
                $ref: '#/$defs/name',
              },
              type: {
                enum: [
                  'text',
                  'string',
                  'integer',
                  'bigint',
                  'decimal',
                  'float',
                  'boolean',
                  'date',
                  'datetime',
                  'json',
                  'uuid',
                  'binary',
                ],
              },
              nullable: {
                type: 'boolean',
              },
              limit: {
                type: 'integer',
                minimum: 1,
              },
              precision: {
                type: 'integer',
                minimum: 1,
              },
              scale: {
                type: 'integer',
                minimum: 0,
              },
            },
          },
        },
        key: {
          $ref: '#/$defs/name',
        },
        joinKey: {
          $ref: '#/$defs/name',
        },
      },
    },
    transform: {
      type: 'object',
      required: ['forward', 'reverse'],
      additionalProperties: false,
      properties: {
        forward: {
          $ref: '#/$defs/transform',
        },
        reverse: {
          $ref: '#/$defs/transform',
        },
      },
    },
    sync: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: {
          enum: ['app', 'trigger'],
        },
        bulkGuard: {
          enum: ['patch', 'lint', 'off'],
        },
        triggerNet: {
          type: 'boolean',
        },
      },
    },
    backfill: {
      type: 'object',
      additionalProperties: false,
      properties: {
        batch: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
        },
        minBatch: {
          type: 'integer',
          minimum: 1,
        },
        maxBatch: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
        },
        targetBatchMs: {
          type: 'integer',
          minimum: 1,
        },
        sleepMs: {
          type: 'integer',
          minimum: 0,
        },
        backoffMs: {
          type: 'integer',
          minimum: 1,
        },
        runner: {
          enum: ['sidekiq', 'celery', 'bullmq', 'cli'],
        },
        throttle: {
          type: 'array',
          uniqueItems: true,
          items: {
            $ref: '#/$defs/throttle',
          },
        },
        limits: {
          type: 'object',
          additionalProperties: false,
          properties: {
            replicationLagMs: {
              type: 'integer',
              minimum: 0,
            },
            lockWaits: {
              type: 'integer',
              minimum: 0,
            },
            load: {
              type: 'number',
              minimum: 0,
              maximum: 1,
            },
            apiRemaining: {
              type: 'number',
              minimum: 0,
              maximum: 1,
            },
          },
        },
      },
    },
    verify: {
      type: 'object',
      additionalProperties: false,
      properties: {
        invariants: {
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
          },
        },
        fullDiff: {
          type: 'boolean',
        },
        shadowReads: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ramp: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'number',
                exclusiveMinimum: 0,
                maximum: 100,
              },
            },
            minSamples: {
              type: 'integer',
              minimum: 0,
            },
          },
        },
        mismatchBudget: {
          type: 'object',
          additionalProperties: false,
          properties: {
            offline: {
              type: 'integer',
              minimum: 0,
            },
            shadowRate: {
              type: 'number',
              minimum: 0,
              maximum: 1,
            },
          },
        },
        soakHours: {
          type: 'number',
          minimum: 0,
        },
        compare: {
          $ref: '#/$defs/compareRules',
        },
      },
    },
    flag: {
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9._-]*$',
    },
    owner: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
    },
    deadline: {
      type: 'string',
      format: 'date',
    },
  },
  $defs: {
    identifier: {
      type: 'string',
      pattern: '^[a-z][a-z0-9_]{0,62}$',
    },
    name: {
      type: 'string',
      pattern: '^[A-Za-z_][A-Za-z0-9_]{0,62}$',
    },
    store: {
      enum: ['postgres', 'mysql', 'sqlite', 'redis', 'salesforce'],
    },
    throttle: {
      enum: ['replication_lag', 'lock_waits', 'load', 'observe_guard', 'api_allocation', 'fixed'],
    },
    transform: {
      oneOf: [
        {
          type: 'object',
          required: ['hook'],
          additionalProperties: false,
          properties: {
            hook: {
              type: 'string',
              pattern: '^[A-Za-z_][A-Za-z0-9_.:]*$',
            },
          },
        },
        {
          type: 'object',
          required: ['columns'],
          additionalProperties: false,
          properties: {
            columns: {
              type: 'object',
              minProperties: 1,
              propertyNames: {
                pattern: '^[A-Za-z_][A-Za-z0-9_]{0,62}$',
              },
              additionalProperties: {
                type: 'string',
                minLength: 1,
              },
            },
          },
        },
      ],
    },
    compareRules: {
      type: 'object',
      additionalProperties: false,
      properties: {
        trim: {
          type: 'boolean',
        },
        emptyIsNull: {
          type: 'boolean',
        },
        caseInsensitive: {
          type: 'boolean',
        },
        numericStrings: {
          type: 'boolean',
        },
        numericScale: {
          type: 'integer',
          minimum: 0,
          maximum: 12,
        },
        timestampPrecision: {
          enum: ['s', 'ms', 'us'],
        },
      },
    },
  },
} as const
