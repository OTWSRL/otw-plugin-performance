import { definePlugin, type User } from '@otwdesign/sdk'
import { createTestKernel, type TestKernel } from '@otwdesign/testing'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import performance from '../src'
import performanceAdmin from '../src/admin'
import { filterUrl, parseFilter } from '../src/admin-screens'
import {
  deleteOlderThan,
  insertRequests,
  listRequests,
  logSize,
  MAX_LISTED,
  parseNetwork,
} from '../src/log-store'
import { WAIT_MS, type LoggedRequest } from '../src/request-log'

// Plain SQL in the page: its three queries are what the log should count.
const catalog = definePlugin({
  id: 'catalog',
  version: '1.0.0',
  setup(cms) {
    cms.routes.page({
      name: 'list',
      path: '/catalog',
      load: async () => {
        for (let item = 0; item < 3; item++) await cms.db.execute('SELECT 1 AS id')
        return {}
      },
      component: () => null,
    })
  },
})

let site: TestKernel | undefined
afterEach(async () => {
  vi.useRealTimers()
  await site?.close()
  site = undefined
})

const boot = async (keep?: string, settings: Record<string, unknown> = {}) =>
  (site = await createTestKernel({
    plugins: [performance, catalog],
    admin: [performanceAdmin],
    tracing: true,
    settings: { ...(keep ? { 'performance.keep_requests': keep } : {}), ...settings },
  }))

const all = (harness: TestKernel) => listRequests(harness.db, { order: 'newest', page: 1 })

const row = (over: Partial<LoggedRequest> = {}): LoggedRequest => ({
  at: Date.now(),
  method: 'GET',
  path: '/shop',
  status: 200,
  duration: 10,
  queries: 2,
  queryTime: 3,
  heap: 40_000_000,
  ip: '203.0.113.47',
  asn: 15169,
  agent: 'Mozilla/5.0 Test',
  ...over,
})

/** Lets the wait before a write pass, then waits for the write itself. */
async function written(harness: TestKernel, count: number) {
  await vi.advanceTimersByTimeAsync(WAIT_MS)
  vi.useRealTimers()
  await vi.waitFor(async () => expect((await all(harness)).rows).toHaveLength(count), {
    timeout: 5000,
  })
  return (await all(harness)).rows
}

async function render(harness: TestKernel, path: string, user: User, query = {}) {
  const page = await harness.kernel.resolveAdminPage(path, query, user)
  if (page.kind !== 'page') throw new Error(`${path} is ${page.kind}`)
  return renderToStaticMarkup((await page.Component(page.props)) as ReactElement)
}

describe('the log of every request', () => {
  it('keeps nothing until someone chooses for how long', async () => {
    const harness = await boot()
    expect(harness.kernel.setting('performance.keep_requests')).toBe('off')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await harness.inRequest('/catalog', () => harness.kernel.resolvePage('/catalog'))
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2)
    vi.useRealTimers()
    expect((await all(harness)).rows).toEqual([])
  })

  it('writes a line for each request a few seconds after it ends, whoever made it', async () => {
    const harness = await boot('7d')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const before = Date.now()
    // Nobody is signed in, and nothing keeps these requests' traces.
    await harness.inRequest('/catalog?token=secret-value', () =>
      harness.kernel.resolvePage('/catalog'),
    )
    await harness.inRequest('/about', async () => {})
    await harness.inRequest('/_next/static/chunks/app.js', async () => {})
    expect((await all(harness)).rows).toEqual([])

    const rows = await written(harness, 2)
    const [about, list] = rows
    expect(list).toMatchObject({ method: 'GET', path: '/catalog', queries: 3 })
    expect(list!.duration).toBeGreaterThan(0)
    expect(list!.queryTime).toBeGreaterThan(0)
    expect(list!.heap).toBeGreaterThan(1_000_000)
    expect(list!.at).toBeGreaterThanOrEqual(before - 1000)
    expect(about).toMatchObject({ path: '/about', queries: 0 })
    expect(JSON.stringify(rows)).not.toContain('secret-value')
    expect(harness.traces!.list()).toEqual([])
  })

  it('keeps who asked: the connection’s address, the platform’s network number, the agent', async () => {
    const harness = await boot('7d')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await harness.inRequest('/catalog', async () => {}, {
      address: '203.0.113.47',
      headers: {
        'user-agent': 'Mozilla/5.0 (X11; Linux) Firefox/140.0',
        'x-vercel-ip-as-number': '15169',
        // What a visitor can write changes nothing: the site trusts no proxy here.
        'x-forwarded-for': '10.9.8.7',
        'x-real-ip': '10.9.8.7',
        cookie: 'cms_session=secret-value',
      },
    })
    await harness.inRequest('/about', async () => {})
    const [about, list] = await written(harness, 2)
    expect(list).toMatchObject({
      ip: '203.0.113.47',
      asn: 15169,
      agent: 'Mozilla/5.0 (X11; Linux) Firefox/140.0',
    })
    expect(about).toMatchObject({ ip: null, asn: null, agent: null })
    expect(JSON.stringify([about, list])).not.toContain('secret-value')
  })

  it('keeps addresses shortened when the setting says, and reads the header it names', async () => {
    const harness = await boot('7d', {
      'performance.shorten_ips': true,
      'performance.asn_header': 'CF-ASN',
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await harness.inRequest('/a', async () => {}, {
      address: '203.0.113.47',
      headers: { 'cf-asn': 'AS13335', 'x-vercel-ip-as-number': '15169' },
    })
    await harness.inRequest('/b', async () => {}, { address: '2001:db8:85a3::8a2e:370:7334' })
    const rows = await written(harness, 2)
    expect(rows.map((kept) => [kept.path, kept.ip, kept.asn])).toEqual([
      ['/b', '2001:db8:85a3::', null],
      ['/a', '203.0.113.0', 13335],
    ])
  })

  it('has a daily job that deletes what is older than it’s kept for', async () => {
    const harness = await boot('3d')
    // A look at the queue is when the site first sees a repeating job, and schedules it.
    await harness.kernel.jobs.runDue()
    const { jobs } = await harness.kernel.jobs.list({ status: 'pending' })
    expect(jobs.find((job) => job.name === 'performance.cleanup')).toMatchObject({
      everySeconds: 86_400,
    })
    const daysAgo = (days: number) => Date.now() - days * 86_400_000
    await insertRequests(harness.db, [
      row({ path: '/today' }),
      row({ path: '/two-days', at: daysAgo(2) }),
      row({ path: '/four-days', at: daysAgo(4) }),
      row({ path: '/a-month', at: daysAgo(31) }),
    ])
    // Two at a time, to go round its loop.
    expect(await deleteOlderThan(harness.db, 3, 1)).toBe(2)
    expect((await all(harness)).rows.map((kept) => kept.path)).toEqual(['/today', '/two-days'])
    // "Don't keep" keeps none.
    expect(await deleteOlderThan(harness.db, 0)).toBe(2)
    expect((await all(harness)).rows).toEqual([])
  })

  it('goes with the plugin’s data', async () => {
    const harness = await boot()
    await insertRequests(harness.db, [row()])
    await performance.uninstall!({
      plugin: { id: 'performance', version: performance.version },
      db: harness.db,
      logger: harness.logger,
    })
    await expect(all(harness)).rejects.toThrow()
  })
})

describe('the list', () => {
  it('filters by path as typed, by status and by time, newest or slowest first', async () => {
    const harness = await boot()
    const minute = 60_000
    await insertRequests(harness.db, [
      row({ path: '/shop', duration: 30, at: Date.now() - 3 * minute }),
      row({ path: '/shop/100%_off', duration: 5, at: Date.now() - 2 * minute }),
      row({ path: '/missing', status: 404, duration: 2, at: Date.now() - minute }),
      row({ path: '/admin', status: 500, duration: 900, method: 'POST' }),
    ])
    const paths = async (filter: Parameters<typeof parseFilter>[0]) =>
      (await listRequests(harness.db, parseFilter(filter))).rows.map((found) => found.path)

    expect(await paths({})).toEqual(['/admin', '/missing', '/shop/100%_off', '/shop'])
    expect(await paths({ order: 'slowest' })).toEqual([
      '/admin',
      '/shop',
      '/shop/100%_off',
      '/missing',
    ])
    expect(await paths({ path: 'SHOP' })).toEqual(['/shop/100%_off', '/shop'])
    // % and _ are what was typed, not wildcards.
    expect(await paths({ path: '%' })).toEqual(['/shop/100%_off'])
    expect(await paths({ path: '_' })).toEqual(['/shop/100%_off'])
    expect(await paths({ path: "'; DROP TABLE performance_requests; --" })).toEqual([])
    expect(await paths({ status: '4' })).toEqual(['/missing'])
    expect(await paths({ status: '5', slower: '100' })).toEqual(['/admin'])
    expect(await paths({ slower: '10' })).toEqual(['/admin', '/shop'])
    expect((await all(harness)).matching).toBe(4)
  })

  it('finds one visitor’s requests, a network’s, and an ASN’s', async () => {
    const harness = await boot()
    await insertRequests(harness.db, [
      row({ path: '/one', ip: '203.0.113.47', asn: 15169 }),
      row({ path: '/neighbour', ip: '203.0.113.9', asn: 15169 }),
      row({ path: '/elsewhere', ip: '198.51.100.4', asn: 32934 }),
      row({ path: '/six', ip: '2001:db8::1', asn: null }),
      row({ path: '/unknown', ip: null, asn: null }),
    ])
    const paths = async (filter: Parameters<typeof parseFilter>[0]) =>
      (await listRequests(harness.db, parseFilter(filter))).rows.map((found) => found.path).sort()

    expect(await paths({ ip: '203.0.113.47' })).toEqual(['/one'])
    expect(await paths({ ip: ' 203.0.113.0/24 ' })).toEqual(['/neighbour', '/one'])
    expect(await paths({ ip: '2001:db8::/32' })).toEqual(['/six'])
    expect(await paths({ asn: 'AS15169' })).toEqual(['/neighbour', '/one'])
    expect(await paths({ asn: '32934', ip: '198.51.100.0/24' })).toEqual(['/elsewhere'])
    // What isn't an address or a number isn't a filter, and never reaches the database.
    expect(await paths({ ip: "1.2.3.4'; DROP TABLE performance_requests; --" })).toHaveLength(5)
    expect(await paths({ ip: '203.0.113.0/99', asn: '1 OR 1=1' })).toHaveLength(5)
    expect((await all(harness)).rows.find((found) => found.path === '/six')).toMatchObject({
      ip: '2001:db8::1',
    })
  })

  it('takes an address or a network as PostgreSQL does, and nothing else', () => {
    expect(parseNetwork(' 203.0.113.7 ')).toBe('203.0.113.7')
    expect(parseNetwork('203.0.113.0/24')).toBe('203.0.113.0/24')
    expect(parseNetwork('2001:DB8::/032')).toBe('2001:db8::/32')
    for (const not of [
      '',
      'example.com',
      '203.0.113',
      '203.0.113.0/33',
      '::1/129',
      '1.2.3.4/8/8',
    ]) {
      expect(parseNetwork(not)).toBeNull()
    }
  })

  it('reads its filter from the address, and ignores what it doesn’t understand', () => {
    expect(parseFilter({})).toEqual({ order: 'newest', page: 1 })
    expect(
      parseFilter({ path: '  /shop ', status: '4', slower: '250.5', order: 'slowest', page: '3' }),
    ).toEqual({ path: '/shop', statusClass: 4, slowerThan: 250.5, order: 'slowest', page: 3 })
    expect(parseFilter({ ip: '203.0.113.0/24', asn: 'as15169' })).toEqual({
      ip: '203.0.113.0/24',
      asn: 15169,
      order: 'newest',
      page: 1,
    })
    expect(filterUrl('/log', parseFilter({ ip: '2001:db8::/32', asn: '15169' }))).toBe(
      '/log?ip=2001%3Adb8%3A%3A%2F32&asn=15169',
    )
    expect(
      parseFilter({
        path: ['/a', '/b'],
        status: '9',
        slower: '-1',
        order: 'at; DROP',
        page: '1e9',
      }),
    ).toEqual({ path: '/a', order: 'newest', page: MAX_LISTED / 50 })
    expect(parseFilter({ path: 'x'.repeat(500), slower: '1e99', page: '0' })).toEqual({
      path: 'x'.repeat(200),
      slowerThan: 600_000,
      order: 'newest',
      page: 1,
    })
    expect(filterUrl('/admin/performance/log', parseFilter({}))).toBe('/admin/performance/log')
    expect(filterUrl('/admin/performance/log', parseFilter({ path: 'a&b', status: '5' }), 2)).toBe(
      '/admin/performance/log?path=a%26b&status=5&page=2',
    )
  })

  it('says what the log holds', async () => {
    const harness = await boot()
    expect(await logSize(harness.db)).toMatchObject({ requests: 0, oldest: null })
    const oldest = Date.now() - 86_400_000
    await insertRequests(harness.db, [row(), row({ at: oldest })])
    const size = await logSize(harness.db)
    expect(size.requests).toBe(2)
    expect(size.bytes).toBeGreaterThan(0)
    expect(Math.abs(size.oldest! - oldest)).toBeLessThan(5)
  })
})

describe('the Request log screen', () => {
  it('lists the requests, with tabs to Performance’s other screens', async () => {
    const harness = await boot('7d')
    const admin = await harness.signIn()
    await insertRequests(harness.db, [
      row({ path: '/shop/<script>', duration: 1234, agent: 'Bot <img src=x onerror=alert(1)>' }),
      row({ path: '/missing', status: 404 }),
    ])
    const html = await render(harness, '/admin/performance/log', admin.user)
    // Who asked, each a link to their other requests; an agent string is text, whatever it says.
    expect(html).toContain('href="/admin/performance/log?ip=203.0.113.47"')
    expect(html).toContain('href="/admin/performance/log?asn=15169">AS15169')
    expect(html).toContain('Bot &lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
    expect(html).toContain('kept for 7 days')
    expect(html).toContain('2 requests')
    expect(html).toContain('GET /shop/&lt;script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('1.23 s')
    expect(html).toContain('href="/admin/performance"')
    expect(html).toContain('href="/admin/performance/settings"')
    expect(html).toMatch(/aria-current="page"[^>]*>Request log|Request log<\/a>/)

    const filtered = await render(harness, '/admin/performance/log', admin.user, { status: '4' })
    expect(filtered).toContain('GET /missing')
    expect(filtered).not.toContain('/shop/')
    expect(await render(harness, '/admin/performance/log', admin.user, { path: 'zzz' })).toContain(
      'No requests match.',
    )
    // Recent requests has the tabs too.
    expect(await render(harness, '/admin/performance', admin.user)).toContain(
      'href="/admin/performance/log"',
    )
  })

  it('says when requests aren’t kept, and where to change that', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const html = await render(harness, '/admin/performance/log', admin.user)
    expect(html).toContain('Request logs aren’t kept.')
    expect(html).toContain('No requests are kept yet.')
  })

  it('is for people who may see performance; the setting, for those who may change the site’s', async () => {
    const harness = await boot()
    const customer = await harness.signIn('customer')
    for (const path of ['/admin/performance/log', '/admin/performance/settings']) {
      expect((await harness.kernel.resolveAdminPage(path, {}, customer.user)).kind).toBe(
        'forbidden',
      )
    }
    const admin = await harness.signIn()
    expect(
      (await harness.kernel.resolveAdminPage('/admin/performance/settings', {}, admin.user)).kind,
    ).toBe('settings')
  })
})
