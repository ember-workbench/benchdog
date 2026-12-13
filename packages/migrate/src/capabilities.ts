import type { Capabilities, StoreName } from './types.js'

const SQL_THROTTLE = ['replication_lag', 'lock_waits', 'load', 'observe_guard', 'fixed'] as const

/** What each store can do. The plan validator refuses a plan that asks for more. */
export const CAPABILITIES: Readonly<Record<StoreName, Capabilities>> = {
  postgres: {
    transactionalDdl: true,
    triggerSync: true,
    serverSideTransform: true,
    partialBatchSuccess: false,
    asyncApply: false,
    softDeleteWindowDays: 0,
    throttle: [...SQL_THROTTLE],
  },
  mysql: {
    transactionalDdl: false,
    triggerSync: true,
    serverSideTransform: true,
    partialBatchSuccess: false,
    asyncApply: false,
    softDeleteWindowDays: 0,
    throttle: [...SQL_THROTTLE],
  },
  sqlite: {
    transactionalDdl: true,
    triggerSync: true,
    serverSideTransform: true,
    partialBatchSuccess: false,
    asyncApply: false,
    softDeleteWindowDays: 0,
    throttle: ['observe_guard', 'fixed'],
  },
  redis: {
    transactionalDdl: false,
    triggerSync: false,
    serverSideTransform: false,
    partialBatchSuccess: false,
    asyncApply: false,
    softDeleteWindowDays: 0,
    throttle: ['observe_guard', 'fixed'],
  },
  salesforce: {
    transactionalDdl: false,
    triggerSync: true,
    serverSideTransform: false,
    partialBatchSuccess: true,
    asyncApply: true,
    softDeleteWindowDays: 15,
    throttle: ['api_allocation', 'observe_guard', 'fixed'],
  },
}
