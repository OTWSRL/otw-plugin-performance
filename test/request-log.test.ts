import type { RequestSummary } from '@otwdesign/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BATCH,
  createRequestLog,
  headerName,
  keepDays,
  MAX_WAITING,
  MAX_WRITE,
  parseAsn,
  shortenIp,
  SOON_MS,
  toRow,
  vercelStayAlive,
  WAIT_MS,
  type LoggedRequest,
  type RequestLogOptions,
} from '../src/request-log'

const summary = (over: Partial<RequestSummary> = {}): RequestSummary => ({
  id: 'a'.repeat(32),
  method: 'GET',
  path: '/shop',
  status: 200,
  startedAt: 1_800_000_000_000,
  duration: 12.5,
  queries: { count: 3, time: 4.25 },
  heapUsed: 50_000_000,
  ip: '203.0.113.47',
  headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Test/1.0', 'x-vercel-ip-as-number': '15169' },
  ...over,
})

describe('how long requests are kept', () => {
  it('is the setting’s days, and none for anything else', () => {
    expect(['off', '1d', '3d', '7d', '30d'].map(keepDays)).toEqual([0, 1, 3, 7, 30])
    for (const value of [undefined, null, '', '90d', 7, 'constructor', '__proto__']) {
      expect(keepDays(value)).toBe(0)
    }
  })
})

describe('a request as a line of the log', () => {
  it('keeps the summary', () => {
    expect(toRow(summary())).toEqual({
      at: 1_800_000_000_000,
      method: 'GET',
      path: '/shop',
      status: 200,
      duration: 12.5,
      queries: 3,
      queryTime: 4.25,
      heap: 50_000_000,
      ip: '203.0.113.47',
      asn: null,
      agent: 'Mozilla/5.0 (Macintosh) Test/1.0',
    })
  })

  it('keeps who asked: the address whole or shortened, the network where a header says, the agent', () => {
    const how = { shortenIps: false, asnHeader: 'x-vercel-ip-as-number' }
    expect(toRow(summary(), how)).toMatchObject({ ip: '203.0.113.47', asn: 15169 })
    expect(toRow(summary(), { ...how, shortenIps: true })!.ip).toBe('203.0.113.0')
    expect(toRow(summary(), { ...how, asnHeader: 'cf-asn' })!.asn).toBeNull()
    expect(toRow(summary({ ip: null, headers: {} }), how)).toMatchObject({
      ip: null,
      asn: null,
      agent: null,
    })
    // An agent string is whatever a visitor sends.
    const odd = toRow(
      summary({ headers: { 'user-agent': `Bot\u0000\n\u001b[31m${'x'.repeat(900)}` } }),
    )!
    expect(odd.agent).toHaveLength(512)
    expect(odd.agent!.startsWith('Bot[31mxxx')).toBe(true)
  })

  it('shortens an address to its network', () => {
    expect(shortenIp('203.0.113.47')).toBe('203.0.113.0')
    expect(shortenIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::')
    expect(shortenIp('2001:db8::1')).toBe('2001:db8:0::')
    expect(shortenIp('::1')).toBe('0:0:0::')
    expect(shortenIp('fe80::')).toBe('fe80:0:0::')
  })

  it('reads a network’s number, and nothing else, from a header', () => {
    expect(['15169', 'AS15169', ' as32934 ', '4294967295'].map(parseAsn)).toEqual([
      15169, 15169, 32934, 4_294_967_295,
    ])
    for (const not of [undefined, '', '0', '-1', '4294967296', '1e5', '15169 OR 1=1', 'AS']) {
      expect(parseAsn(not)).toBeNull()
    }
  })

  it('takes a header’s name from the setting, lower-cased, or none', () => {
    expect(headerName(' X-Vercel-IP-As-Number ')).toBe('x-vercel-ip-as-number')
    for (const not of ['', 'two words', 'cookie: x', undefined, 'x'.repeat(65)]) {
      expect(headerName(not)).toBeNull()
    }
  })

  it('leaves out Next.js’s own files, which a page asks for by the dozen', () => {
    expect(toRow(summary({ path: '/_next/static/chunks/app.js' }))).toBeNull()
    expect(toRow(summary({ path: '/_next/image' }))).toBeNull()
    expect(toRow(summary({ path: '/_nextjs-notes' }))).not.toBeNull()
  })

  it('bounds what a request can make it hold', () => {
    const row = toRow(
      summary({
        method: 'propfind-with-a-very-long-name',
        path: `/${'x'.repeat(5000)}`,
        status: 99_999,
        duration: Number.NaN,
        queries: { count: -3, time: Number.POSITIVE_INFINITY },
        heapUsed: 1.9,
      }),
    )!
    expect(row.method).toBe('PROPFIND-WITH-A-')
    expect(row.path).toHaveLength(1024)
    expect(row).toMatchObject({ status: 999, duration: 0, queries: 0, queryTime: 0, heap: 1 })
    expect(toRow(summary({ path: null, status: null }))).toMatchObject({ path: '', status: null })
    expect(toRow(summary({ status: 0 }))!.status).toBeNull()
  })
})

describe('the log', () => {
  let written: LoggedRequest[][]
  let lost: { count: number; error: unknown }[]
  const make = (over: Partial<RequestLogOptions> = {}) =>
    createRequestLog({
      keeping: () => true,
      write: async (rows) => void written.push(rows),
      onLost: (count, error) => void lost.push({ count, error }),
      ...over,
    })

  beforeEach(() => {
    written = []
    lost = []
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('takes nothing while requests aren’t kept, and starts when the setting changes', async () => {
    let keeping = false
    const log = make({ keeping: () => keeping })
    log.add(summary())
    expect(log.waiting).toBe(0)
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2)
    expect(written).toEqual([])
    keeping = true
    log.add(summary())
    expect(log.waiting).toBe(1)
  })

  it('never writes while a request ends: rows wait, and go together a few seconds later', async () => {
    const log = make()
    log.add(summary({ path: '/a' }))
    log.add(summary({ path: '/b' }))
    expect(written).toEqual([])
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1)
    expect(written).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(written.map((rows) => rows.map((row) => row.path))).toEqual([['/a', '/b']])
    expect(log.waiting).toBe(0)
  })

  it('writes at once when enough wait, without the timer', async () => {
    const log = make()
    for (let i = 0; i < BATCH; i++) log.add(summary())
    await vi.advanceTimersByTimeAsync(0)
    expect(written.map((rows) => rows.length)).toEqual([BATCH])
  })

  it('writes one statement at a time, of a bounded size', async () => {
    const release: (() => void)[] = []
    const log = make({
      write: (rows) =>
        new Promise<void>((resolve) => {
          written.push(rows)
          release.push(resolve)
        }),
    })
    for (let i = 0; i < MAX_WRITE + BATCH + 1; i++) log.add(summary())
    await vi.advanceTimersByTimeAsync(0)
    // The first write went when BATCH waited; the rest wait for it to end.
    expect(written.map((rows) => rows.length)).toEqual([BATCH])
    release[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(written.map((rows) => rows.length)).toEqual([BATCH, MAX_WRITE])
    release[1]!()
    await vi.advanceTimersByTimeAsync(WAIT_MS)
    expect(written.map((rows) => rows.length)).toEqual([BATCH, MAX_WRITE, 1])
  })

  it('says how many lines were lost when the database refuses, and carries on', async () => {
    let down = true
    const log = make({
      write: async (rows) => {
        if (down) throw new Error('connection refused')
        written.push(rows)
      },
    })
    log.add(summary())
    await vi.advanceTimersByTimeAsync(WAIT_MS)
    expect(lost).toEqual([{ count: 1, error: new Error('connection refused') }])
    down = false
    log.add(summary({ path: '/later' }))
    await vi.advanceTimersByTimeAsync(WAIT_MS)
    expect(written.map((rows) => rows.map((row) => row.path))).toEqual([['/later']])
  })

  it('holds a bounded number while nothing can be written, letting the oldest go', async () => {
    const log = make({ write: () => new Promise<void>(() => {}) })
    for (let i = 0; i < BATCH; i++) log.add(summary({ path: '/first' }))
    // That write never ends: what arrives now can only wait.
    for (let i = 0; i < MAX_WAITING + 10; i++) log.add(summary({ path: `/${i}` }))
    expect(log.waiting).toBe(MAX_WAITING)
    // Said once, not ten times: a database that's down mustn't fill the site's log too.
    expect(lost.map((entry) => entry.count)).toEqual([1])
    await vi.advanceTimersByTimeAsync(WAIT_MS)
    log.add(summary({ path: '/after' }))
    expect(lost.map((entry) => entry.count)).toEqual([1, 10])
  })

  it('writes on demand what waits', async () => {
    const log = make()
    log.add(summary())
    await log.flush()
    expect(written).toHaveLength(1)
    await log.flush()
    expect(written).toHaveLength(1)
  })

  it('on a platform that stops between requests, asks it to stay for one write shared by the requests ending together', async () => {
    const stays: Promise<unknown>[] = []
    const log = make({ stayAlive: () => (work) => void stays.push(work) })
    log.add(summary({ path: '/a' }))
    log.add(summary({ path: '/b' }))
    expect(stays).toHaveLength(2)
    expect(stays[0]).toBe(stays[1])
    await vi.advanceTimersByTimeAsync(SOON_MS)
    await stays[0]
    expect(written.map((rows) => rows.map((row) => row.path))).toEqual([['/a', '/b']])
    // And the next request gets a write of its own.
    log.add(summary({ path: '/c' }))
    expect(stays[2]).not.toBe(stays[0])
  })
})

describe('Vercel’s way to keep a function running', () => {
  const key = Symbol.for('@vercel/request-context')
  const holder = globalThis as Record<symbol, unknown>
  afterEach(() => {
    delete holder[key]
  })

  it('is nothing anywhere else, and outside a request', () => {
    expect(vercelStayAlive()).toBeUndefined()
    holder[key] = { get: () => undefined }
    expect(vercelStayAlive()).toBeUndefined()
    holder[key] = { get: () => ({ waitUntil: 'not a function' }) }
    expect(vercelStayAlive()).toBeUndefined()
  })

  it('is the request’s waitUntil where there is one', () => {
    const waited: Promise<unknown>[] = []
    const context = {
      waited,
      waitUntil(work: Promise<unknown>) {
        this.waited.push(work)
      },
    }
    holder[key] = { get: () => context }
    const work = Promise.resolve()
    vercelStayAlive()!(work)
    expect(waited).toEqual([work])
  })
})
