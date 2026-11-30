import type { Database } from '@otwdesign/sdk'
import { sql, type SQL } from 'drizzle-orm'
import type { LoggedRequest } from './request-log'

// The request log's queries. Loaded with the first write, the first look at the log, or the
// daily clean-up: never when the server starts.

/** A statement's rows: PostgreSQL's driver and the embedded database both answer `{ rows }`. */
const rowsOf = (result: unknown) =>
  ((result as { rows?: unknown[] } | null)?.rows ?? []) as Record<string, unknown>[]

/** A row as the list shows it. */
export interface StoredRequest extends LoggedRequest {
  id: string
}

/** Writes rows in one statement. */
export async function insertRequests(db: Database, rows: readonly LoggedRequest[]): Promise<void> {
  if (rows.length === 0) return
  const values = rows.map(
    (row) =>
      sql`(${new Date(row.at).toISOString()}::timestamptz, ${row.method}, ${row.path}, ${row.status}, ${row.duration}, ${row.queries}, ${row.queryTime}, ${row.heap})`,
  )
  await db.execute(sql`
    INSERT INTO performance_requests (at, method, path, status, duration, queries, query_time, heap)
    VALUES ${sql.join(values, sql`, `)}
  `)
}

/** The most rows one statement deletes: a month of a busy site isn't deleted in one long lock. */
export const DELETE_BATCH = 20_000

/**
 * Deletes requests older than `days` days; all of them when `days` is 0, which is "Don't keep".
 * In batches, the oldest first. Returns how many went.
 */
export async function deleteOlderThan(
  db: Database,
  days: number,
  batch = DELETE_BATCH,
): Promise<number> {
  const old = days > 0 ? sql`at < now() - make_interval(days => ${Math.trunc(days)})` : sql`true`
  let deleted = 0
  for (;;) {
    const result = await db.execute(sql`
      WITH gone AS (
        DELETE FROM performance_requests
        WHERE id IN (
          SELECT id FROM performance_requests WHERE ${old} ORDER BY at LIMIT ${batch}
        )
        RETURNING 1
      )
      SELECT count(*)::int AS count FROM gone
    `)
    const count = Number(rowsOf(result)[0]?.count ?? 0)
    deleted += count
    if (count < batch) return deleted
  }
}

/** Which requests the list shows. */
export interface RequestFilter {
  /** Part of the path, as typed. */
  path?: string
  /** A status class: 2, 3, 4 or 5 for 2xx to 5xx. */
  statusClass?: number
  /** Requests that took at least this many milliseconds. */
  slowerThan?: number
  order: 'newest' | 'slowest'
  page: number
}

export const PER_PAGE = 50
/** The list reaches this far back into what matches; further is for a narrower filter. */
export const MAX_LISTED = 10_000

/** `%`, `_` and `\` as themselves in a LIKE pattern. */
const literal = (text: string) => text.replace(/[\\%_]/g, (character) => `\\${character}`)

function conditions(filter: RequestFilter): SQL {
  const parts: SQL[] = []
  if (filter.path) parts.push(sql`path ILIKE ${`%${literal(filter.path)}%`}`)
  if (filter.statusClass) {
    const from = filter.statusClass * 100
    parts.push(sql`status >= ${from} AND status < ${from + 100}`)
  }
  if (filter.slowerThan && filter.slowerThan > 0) parts.push(sql`duration >= ${filter.slowerThan}`)
  return parts.length > 0 ? sql`WHERE ${sql.join(parts, sql` AND `)}` : sql``
}

/** A page of the log, and how many match, counted up to `MAX_LISTED`. */
export async function listRequests(
  db: Database,
  filter: RequestFilter,
): Promise<{ rows: StoredRequest[]; matching: number }> {
  const where = conditions(filter)
  const order = filter.order === 'slowest' ? sql`duration DESC, id DESC` : sql`at DESC, id DESC`
  const offset = (Math.max(1, Math.trunc(filter.page)) - 1) * PER_PAGE
  const found = await db.execute(sql`
    SELECT id::text AS id, (extract(epoch FROM at) * 1000)::float8 AS at, method, path, status,
           duration::float8 AS duration, queries, query_time::float8 AS "queryTime",
           heap::float8 AS heap
    FROM performance_requests ${where}
    ORDER BY ${order} LIMIT ${PER_PAGE} OFFSET ${offset}
  `)
  const counted = await db.execute(sql`
    SELECT count(*)::int AS count
    FROM (SELECT 1 FROM performance_requests ${where} LIMIT ${MAX_LISTED}) AS listed
  `)
  return {
    rows: rowsOf(found) as unknown as StoredRequest[],
    matching: Number(rowsOf(counted)[0]?.count ?? 0),
  }
}

/** What the log holds: about how many requests, from when, and the space it takes. */
export async function logSize(
  db: Database,
): Promise<{ requests: number; bytes: number; oldest: number | null }> {
  const result = await db.execute(sql`
    SELECT
      (SELECT count(*) FROM (SELECT 1 FROM performance_requests LIMIT ${MAX_LISTED}) AS few)::int AS few,
      (SELECT greatest(reltuples, 0)::float8 FROM pg_class WHERE oid = 'performance_requests'::regclass) AS estimate,
      pg_total_relation_size('performance_requests')::float8 AS bytes,
      (SELECT (extract(epoch FROM min(at)) * 1000)::float8 FROM performance_requests) AS oldest
  `)
  const row = rowsOf(result)[0] ?? {}
  const few = Number(row.few ?? 0)
  // Exact while it's small; past that, the database's own estimate, which costs nothing to ask.
  const requests = few < MAX_LISTED ? few : Math.max(few, Math.round(Number(row.estimate ?? 0)))
  return {
    requests,
    bytes: Number(row.bytes ?? 0),
    oldest: row.oldest === null || row.oldest === undefined ? null : Number(row.oldest),
  }
}
