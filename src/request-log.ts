import type { RequestSummary } from '@otwdesign/sdk'

// The log of every request: what the listener does with each request's summary. Nothing here
// touches the database or imports anything, so the plugin's entry can hold it; rows wait in
// memory and are written together, on the server's own time, never while a visitor waits.

/** The setting's values, and the days each keeps a request. `off` keeps none. */
export const KEEP_DAYS = { off: 0, '1d': 1, '3d': 3, '7d': 7, '30d': 30 } as const

/** For how many days requests are kept, by the setting's value; 0 when they aren't. */
export function keepDays(value: unknown): number {
  return typeof value === 'string' && Object.hasOwn(KEEP_DAYS, value)
    ? KEEP_DAYS[value as keyof typeof KEEP_DAYS]
    : 0
}

/** One request as the log keeps it: its summary and nothing that says who made it. */
export interface LoggedRequest {
  /** When it arrived, in milliseconds since the epoch. */
  at: number
  method: string
  /** Without its query string. */
  path: string
  status: number | null
  /** Milliseconds. */
  duration: number
  queries: number
  /** Milliseconds. */
  queryTime: number
  /** The server's heap when it ended, in bytes. */
  heap: number
}

/** Rows written together once this many wait. */
export const BATCH = 200
/** The most rows one statement writes. */
export const MAX_WRITE = 500
/** How long a row waits for others before it's written, on a server that keeps running. */
export const WAIT_MS = 5000
/** The same on a platform that stops between requests, which is asked to stay for the write. */
export const SOON_MS = 250
/** Rows kept waiting while the database can't be written to; past it, the oldest are let go. */
export const MAX_WAITING = 5000
const MAX_PATH = 1024
const MAX_METHOD = 16

/**
 * A summary as a row, or `null` for what isn't logged: Next.js's own files (`/_next/…`), which
 * the CMS doesn't answer and a page asks for by the dozen.
 */
export function toRow(request: RequestSummary): LoggedRequest | null {
  const path = request.path ?? ''
  if (path.startsWith('/_next/')) return null
  const finite = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0)
  return {
    at: request.startedAt,
    method: request.method.slice(0, MAX_METHOD).toUpperCase(),
    path: path.slice(0, MAX_PATH),
    status:
      request.status !== null && Number.isInteger(request.status) && request.status > 0
        ? Math.min(request.status, 999)
        : null,
    duration: finite(request.duration),
    queries: Math.trunc(finite(request.queries.count)),
    queryTime: finite(request.queries.time),
    heap: Math.trunc(finite(request.heapUsed)),
  }
}

/** A platform's promise to keep the server running until `work` settles. */
export type StayAlive = (work: Promise<unknown>) => void

export interface RequestLogOptions {
  /** Whether requests are kept now: read for every request, so a change of the setting is at once. */
  keeping(): boolean
  /** Writes rows to the database. */
  write(rows: LoggedRequest[]): Promise<void>
  /** Told when rows couldn't be written or had to be let go, and how many. */
  onLost(count: number, error: unknown): void
  /**
   * On a platform that stops the server between requests, what keeps it running for a write;
   * `undefined` on a server that keeps running, where rows wait up to five seconds for others.
   */
  stayAlive?(): StayAlive | undefined
}

export interface RequestLog {
  /** Takes a request that just ended. Returns at once; it never waits for the database. */
  add(request: RequestSummary): void
  /** Writes what's waiting now, and resolves when it's written. */
  flush(): Promise<void>
  /** How many rows wait to be written. */
  readonly waiting: number
}

export function createRequestLog(options: RequestLogOptions): RequestLog {
  let rows: LoggedRequest[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> | undefined
  let soon: Promise<void> | undefined

  const later = (ms: number) => {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      void flush()
    }, ms)
    // A row waiting isn't a reason for the server to stay up.
    timer.unref?.()
  }

  async function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    // One write at a time: rows that arrive during it go with the next.
    if (writing) return writing
    if (rows.length === 0) return
    const batch = rows.splice(0, MAX_WRITE)
    writing = options
      .write(batch)
      // Not tried again: a database that's down would have every batch waiting behind this one.
      .catch((error: unknown) => options.onLost(batch.length, error))
      .finally(() => {
        writing = undefined
        if (rows.length >= BATCH) void flush()
        else if (rows.length > 0) later(WAIT_MS)
      })
    return writing
  }

  // Said once every few seconds, with how many: a database that's down mustn't also fill the
  // site's log with a line a request.
  let gone = 0
  let saidAt = 0
  const letGo = () => {
    gone++
    if (Date.now() - saidAt < WAIT_MS) return
    options.onLost(gone, new Error('Too many requests are waiting to be written'))
    gone = 0
    saidAt = Date.now()
  }

  /** One write shortly, shared by the requests that end meanwhile. */
  const flushSoon = () =>
    (soon ??= new Promise<void>((resolve) => setTimeout(resolve, SOON_MS)).then(() => {
      soon = undefined
      return flush()
    }))

  return {
    add(request) {
      if (!options.keeping()) return
      const row = toRow(request)
      if (!row) return
      if (rows.length >= MAX_WAITING) {
        rows = rows.slice(rows.length - MAX_WAITING + 1)
        letGo()
      }
      rows.push(row)
      if (rows.length >= BATCH) return void flush()
      const stay = options.stayAlive?.()
      if (stay) stay(flushSoon())
      else later(WAIT_MS)
    },
    flush,
    get waiting() {
      return rows.length
    },
  }
}

/**
 * Vercel's way to keep a function running after its response: the request's context, which its
 * runtime puts on `globalThis`. `undefined` anywhere else, and outside a request.
 */
export function vercelStayAlive(): StayAlive | undefined {
  const holder = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')]
  const context = (
    holder as { get?: () => { waitUntil?: StayAlive } | undefined } | undefined
  )?.get?.()
  return typeof context?.waitUntil === 'function' ? context.waitUntil.bind(context) : undefined
}
