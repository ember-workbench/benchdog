import { MigrateError } from './errors.js'

/**
 * The Redis commands that a cross-store plan needs. The runtime does not import a Redis
 * client. Give `ioredisStore(client)` or `nodeRedisStore(client)` to the config of the
 * runtime, or an object of your own.
 */
export interface RedisStore {
  /** The fields of a hash. A key that is not there gives an object with no fields. */
  hGetAll(key: string): Promise<Record<string, string>>
  /** Sets fields of a hash. It does not remove the other fields. */
  hSet(key: string, values: Record<string, string>): Promise<void>
  /** Removes fields of a hash. */
  hDel(key: string, fields: readonly string[]): Promise<void>
  /** Removes keys. */
  del(keys: readonly string[]): Promise<void>
  /**
   * One step of SCAN. The first cursor is `'0'`. The scan ends when the result has the
   * cursor `'0'`.
   */
  scan(
    cursor: string,
    options: { match: string; count: number },
  ): Promise<{ cursor: string; keys: string[] }>
}

/** The part of an ioredis client that the adapter uses. */
export interface IoredisLike {
  hgetall(key: string): Promise<Record<string, string>>
  hset(key: string, values: Record<string, string>): Promise<unknown>
  hdel(key: string, ...fields: string[]): Promise<unknown>
  del(...keys: string[]): Promise<unknown>
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[cursor: string, keys: string[]]>
}

/** A Redis store from an ioredis client. */
export function ioredisStore(client: IoredisLike): RedisStore {
  return {
    hGetAll: key => client.hgetall(key),
    hSet: async (key, values) => {
      if (Object.keys(values).length > 0) await client.hset(key, values)
    },
    hDel: async (key, fields) => {
      if (fields.length > 0) await client.hdel(key, ...fields)
    },
    del: async keys => {
      if (keys.length > 0) await client.del(...keys)
    },
    scan: async (cursor, { match, count }) => {
      const [next, keys] = await client.scan(cursor, 'MATCH', match, 'COUNT', count)
      return { cursor: String(next), keys }
    },
  }
}

/**
 * The part of a node-redis client (`redis` 4 and 5) that the adapter uses. Version 4 has a
 * number for the cursor, and version 5 has a string. The adapter sends a string: the two
 * versions take it.
 */
export interface NodeRedisLike {
  hGetAll(key: string): Promise<Record<string, unknown>>
  hSet(key: string, values: Record<string, string>): Promise<unknown>
  hDel(key: string, fields: string[]): Promise<unknown>
  del(keys: string[]): Promise<unknown>
  scan(
    cursor: never,
    options: { MATCH: string; COUNT: number },
  ): Promise<{ cursor: unknown; keys: unknown[] }>
}

/** A Redis store from a node-redis client: the package `redis`, version 4 or later. */
export function nodeRedisStore(client: NodeRedisLike): RedisStore {
  return {
    hGetAll: async key => {
      const out: Record<string, string> = {}
      for (const [field, value] of Object.entries(await client.hGetAll(key))) {
        out[field] = String(value)
      }
      return out
    },
    hSet: async (key, values) => {
      if (Object.keys(values).length > 0) await client.hSet(key, values)
    },
    hDel: async (key, fields) => {
      if (fields.length > 0) await client.hDel(key, [...fields])
    },
    del: async keys => {
      if (keys.length > 0) await client.del([...keys])
    },
    scan: async (cursor, { match, count }) => {
      const page = await client.scan(cursor as never, { MATCH: match, COUNT: count })
      return { cursor: String(page.cursor), keys: page.keys.map(String) }
    },
  }
}

/** A Redis connection that the command line made from a URL. */
export interface RedisConnection {
  redis: RedisStore
  close(): Promise<void>
}

const load = async (name: string): Promise<Record<string, unknown> | null> => {
  try {
    return (await import(name)) as Record<string, unknown>
  } catch {
    return null
  }
}

/** Connects to the Redis of a URL, with `ioredis` or with `redis`: the one that the app has. */
export async function connectRedis(url: string): Promise<RedisConnection> {
  const ioredis = await load('ioredis')
  if (ioredis) {
    const Redis = (ioredis.default ?? ioredis.Redis) as new (
      url: string,
    ) => IoredisLike & { quit(): Promise<unknown> }
    const client = new Redis(url)
    return {
      redis: ioredisStore(client),
      close: async () => {
        await client.quit()
      },
    }
  }
  const redis = await load('redis')
  if (redis) {
    const createClient = redis.createClient as (options: { url: string }) => NodeRedisLike & {
      connect(): Promise<unknown>
      quit(): Promise<unknown>
    }
    const client = createClient({ url })
    await client.connect()
    return {
      redis: nodeRedisStore(client),
      close: async () => {
        await client.quit()
      },
    }
  }
  throw new MigrateError('No Redis client is there. Add `ioredis` or `redis` to the app.')
}

/** The pattern of SCAN that matches each key with a prefix. */
export function prefixPattern(prefix: string): string {
  return `${prefix.replace(/[\\*?[\]]/g, '\\$&')}:*`
}
