import { defineAdmin, type User } from '@otwdesign/sdk'
import performance from './index'
import { keepDays } from './request-log'
import { performanceSlot, TRACE_ID } from './slot'

const VIEW = 'performance.view'
/** Who may change the plugin's setting: whoever may change the site's. */
const SETTINGS = 'core.manage_settings'

/**
 * The admin entry: Performance's screens and the bar at the end of every admin screen, by name,
 * path and menu only. Next.js loads every route's code when the server starts, the admin's
 * included, so the screens, the panels they draw and the log's queries are in modules of their
 * own, loaded the first time one of them is opened.
 *
 * One link in the menu, to Recent requests; the request log and the settings are tabs across the
 * top of Performance's screens, so every other admin screen carries one menu entry for the plugin.
 */
export default defineAdmin(performance, (cms) => {
  const screens = () => import('./admin-screens')
  const tabs = async (user: User, current: 'recent' | 'log' | null) => {
    const { PerformanceTabs } = await screens()
    return (
      <PerformanceTabs
        current={current}
        urls={{
          recent: cms.admin.url('performance.requests'),
          log: cms.admin.url('performance.log'),
          settings: cms.auth.can(user, SETTINGS) ? cms.admin.url('performance.settings') : null,
        }}
      />
    )
  }

  cms.slots.fill('admin.footer', { component: performanceSlot(cms), priority: 1000 })

  cms.admin.page({
    name: 'requests',
    path: '/',
    title: 'Recent requests',
    capability: VIEW,
    menu: { label: 'Recent requests' },
    load: () => cms.traces.list().filter((trace) => trace.duration !== null),
    component: async ({ data, user }) => {
      const { RequestsPage } = await screens()
      return (
        <>
          {await tabs(user, 'recent')}
          <RequestsPage
            traces={data}
            detailUrl={(id) => cms.admin.url('performance.request', { id })}
          />
        </>
      )
    },
  })
  cms.admin.page({
    name: 'request',
    path: '/requests/:id',
    capability: VIEW,
    load: ({ params }) =>
      TRACE_ID.test(params.id ?? '') ? (cms.traces.get(params.id!) ?? null) : null,
    title: ({ data }) => `${data.method} ${data.path ?? ''}`,
    component: async ({ data }) => {
      const { RequestPage } = await screens()
      return <RequestPage trace={data} />
    },
  })

  // ── The log of every request ───────────────────────────────────────────────

  cms.admin.page({
    name: 'log',
    path: '/log',
    title: 'Request log',
    capability: VIEW,
    load: async ({ searchParams }) => {
      const [{ parseFilter }, store] = await Promise.all([screens(), import('./log-store')])
      const filter = parseFilter(searchParams)
      return {
        filter,
        days: keepDays(cms.settings.get('performance.keep_requests')),
        ...(await store.listRequests(cms.db, filter)),
        size: await store.logSize(cms.db),
      }
    },
    component: async ({ data, user }) => {
      const { RequestLogPage } = await screens()
      return (
        <>
          {await tabs(user, 'log')}
          <RequestLogPage
            {...data}
            url={cms.admin.url('performance.log')}
            settingsUrl={
              cms.auth.can(user, SETTINGS) ? cms.admin.url('performance.settings') : null
            }
          />
        </>
      )
    },
  })

  cms.admin.settingsPage({
    name: 'settings',
    path: '/settings',
    title: 'Performance settings',
    capability: SETTINGS,
    menu: { label: 'Performance', parent: 'settings' },
  })
  cms.admin.settingsSection({
    name: 'log',
    page: 'performance.settings',
    title: 'Request log',
    fields: ['performance.keep_requests', 'performance.shorten_ips', 'performance.asn_header'],
    link: { label: 'See the request log', url: cms.admin.url('performance.log') },
  })
})
