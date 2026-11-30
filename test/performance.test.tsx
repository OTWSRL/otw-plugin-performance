import { definePlugin, type RequestTrace, type User } from '@otwdesign/sdk'
import { createTestKernel, type TestKernel } from '@otwdesign/testing'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import performance from '../src'
import performanceAdmin from '../src/admin'
import { RequestPage, RequestsPage } from '../src/admin-screens'
import { PrerenderedPerformanceBar } from '../src/prerendered'

// A page that runs the same query once per item: the N+1 the bar should point out. Plain SQL,
// not drizzle's sql``: the CMS's packages are linked from a checkout, with a drizzle of their own.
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
  await site?.close()
  site = undefined
})

/** As the admin and the API boot it; `{ admin: false }`, as the site's pages do. */
const boot = async ({ admin = true } = {}) =>
  (site = await createTestKernel({
    plugins: [performance, catalog],
    admin: admin ? [performanceAdmin] : undefined,
    tracing: true,
  }))

type BarProps = { traceId: string | null; endpoint: string; available: boolean; historyUrl: string }

/** Renders the site's footer as a page would, inside a request, and returns the bar's props. */
async function footer(harness: TestKernel, user: User | null, path = '/catalog') {
  let element: ReactElement<BarProps> | null = null
  const id = await harness.inRequest(path, async () => {
    await harness.kernel.resolvePage(path)
    const [Fill] = harness.kernel.slot('site.footer')
    element = (await Fill!({ user })) as ReactElement<BarProps> | null
  })
  return { id, bar: element as ReactElement<BarProps> | null }
}

describe('the performance bar', () => {
  it('records requests once active, and shows the bar only to people who may see it', async () => {
    const harness = await boot({ admin: false })
    expect(harness.traces!.enabled).toBe(true)
    const admin = await harness.signIn()
    const customer = await harness.signIn('customer')

    expect((await footer(harness, null)).bar).toBeNull()
    expect((await footer(harness, customer.user)).bar).toBeNull()
    const { id, bar } = await footer(harness, admin.user)
    expect(bar!.props).toEqual({
      traceId: id,
      endpoint: '/api/p/performance/traces',
      available: true,
      historyUrl: '/admin/performance',
    })
  })

  it('ends every admin screen too, where the admin entry is loaded', async () => {
    expect((await boot({ admin: false })).kernel.slot('admin.footer')).toEqual([])
    await site!.close()
    const harness = await boot()
    const admin = await harness.signIn()
    let bar: ReactElement<BarProps> | null = null
    await harness.inRequest('/admin/performance', async () => {
      const [Fill] = harness.kernel.slot('admin.footer')
      bar = (await Fill!({ user: admin.user })) as ReactElement<BarProps> | null
    })
    expect(bar!.props.historyUrl).toBe('/admin/performance')
  })

  it('keeps the trace of a request it was shown on, with its repeated queries', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const { id } = await footer(harness, admin.user)

    const response = await harness.request('GET', `/api/p/performance/traces/${id}`, {
      cookie: admin.cookie,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const trace = (await response.json()) as RequestTrace
    expect(trace).toMatchObject({ id, method: 'GET', path: '/catalog' })
    expect(trace.duration).toBeGreaterThan(0)
    const queries = trace.spans.filter((span) => span.kind === 'query' && span.plugin === 'catalog')
    expect(queries).toHaveLength(3)

    const html = renderToStaticMarkup(<RequestPage trace={trace} />)
    expect(html).toContain('Repeated queries')
    expect(html).toContain('SELECT 1 AS id')
    expect(html).toContain('× 3')
  })

  it('doesn’t keep requests nobody looked at', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const { id } = await footer(harness, null)
    expect(
      (await harness.request('GET', `/api/p/performance/traces/${id}`, { cookie: admin.cookie }))
        .status,
    ).toBe(404)
  })
})

describe('the traces API', () => {
  it('answers only people who may see performance, and only for kept traces', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const customer = await harness.signIn('customer')
    const { id } = await footer(harness, admin.user)
    const path = `/api/p/performance/traces/${id}`

    expect((await harness.request('GET', path)).status).toBe(401)
    expect((await harness.request('GET', path, { cookie: customer.cookie })).status).toBe(403)
    expect(
      (
        await harness.request('GET', '/api/p/performance/traces/not-an-id', {
          cookie: admin.cookie,
        })
      ).status,
    ).toBe(404)
    expect((await harness.request('GET', path, { cookie: admin.cookie })).status).toBe(200)
  })
})

describe('prerendered pages', () => {
  it('get no HTML from the bar: it’s the same page for everyone', () => {
    expect(renderToStaticMarkup(<PrerenderedPerformanceBar />)).toBe('')
  })

  it('learn from the server whether the viewer may see the bar, and where it fetches from', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const customer = await harness.signIn('customer')
    const path = '/api/p/performance/viewer'

    expect((await harness.request('GET', path)).status).toBe(401)
    expect((await harness.request('GET', path, { cookie: customer.cookie })).status).toBe(403)
    const response = await harness.request('GET', path, { cookie: admin.cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      endpoint: '/api/p/performance/traces',
      historyUrl: '/admin/performance',
    })
  })
})

describe('the admin pages', () => {
  it('list recent requests and show each in full', async () => {
    const harness = await boot()
    const admin = await harness.signIn()
    const { id } = await footer(harness, admin.user)

    const list = await harness.kernel.resolveAdminPage('/admin/performance', {}, admin.user)
    expect(list.kind).toBe('page')
    const traces = harness.traces!.list().filter((trace) => trace.duration !== null)
    const html = renderToStaticMarkup(
      <RequestsPage traces={traces} detailUrl={(trace) => `/t/${trace}`} />,
    )
    expect(html).toContain(`href="/t/${id}"`)
    expect(html).toContain('GET /catalog')

    const detail = await harness.kernel.resolveAdminPage(
      `/admin/performance/requests/${id}`,
      {},
      admin.user,
    )
    expect(detail.kind).toBe('page')
    const missing = await harness.kernel.resolveAdminPage(
      '/admin/performance/requests/nope',
      {},
      admin.user,
    )
    expect(missing.kind).toBe('not-found')
    const customer = await harness.signIn('customer')
    expect(
      (await harness.kernel.resolveAdminPage('/admin/performance', {}, customer.user)).kind,
    ).toBe('forbidden')
  })
})
