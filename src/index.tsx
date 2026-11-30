import { definePlugin, HttpError, type ApiContext, type PluginContext } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { migrations, TABLE } from './migrations'
import {
  createRequestLog,
  headerName,
  keepDays,
  VERCEL_ASN_HEADER,
  vercelStayAlive,
} from './request-log'
import { performanceSlot, TRACE_ID } from './slot'

declare module '@otwdesign/sdk' {
  interface Capabilities {
    /** See the performance bar, the traces of recent requests and the request log. Administrators have it. */
    'performance.view': true
  }
  interface Settings {
    /**
     * For how long a line about every request is kept in the database: `off` (none are),
     * `1d`, `3d`, `7d` or `30d`.
     */
    'performance.keep_requests': string
    /** Keeps the network part of each address in the request log, not the whole address. */
    'performance.shorten_ips': boolean
    /** The request header the hosting platform puts the visitor's network number (ASN) in. */
    'performance.asn_header': string
  }
  interface Jobs {
    /** Deletes the request log's lines that are older than they're kept for. */
    'performance.cleanup': Record<string, never>
  }
}

const DAY_SECONDS = 24 * 60 * 60

export { summarize, type TraceSummary } from './format'

const NO_STORE = { 'cache-control': 'no-store' }

/** Answers 401 or 403 unless the request's user may see performance. */
async function requireViewer(cms: PluginContext, context: ApiContext): Promise<void> {
  const user = await context.user()
  if (!user) throw new HttpError(401, 'Sign in to see performance traces')
  if (!cms.auth.can(user, 'performance.view'))
    throw new HttpError(403, 'You may not see performance traces')
}

export default definePlugin({
  id: 'performance',
  version: '1.0.2',
  name: 'Performance',
  icon: 'chart',
  description:
    'How long each request takes on the server and in the browser: queries, hooks, plugins and Web Vitals, in a bar at the bottom of every page.',
  requires: { core: '^1.12.0' },
  migrations,

  settings: {
    'performance.keep_requests': {
      type: 'select',
      label: 'Keep request logs for',
      description:
        'A line about every request the site answers: when, its path without the query string, its status, how long the server took, its queries, the memory in use, the visitor’s IP address, their network’s number (ASN) where the platform says, and their browser’s agent string. An IP address is personal data in the EU: say so in the site’s privacy notice, or shorten the addresses below. About 0.35 KB a request in the database, with no limit on how many: a site that answers 100,000 requests a day adds about 35 MB a day. Lines are written a few at a time after responses have gone out, and older ones are deleted once a day.',
      // Not bare numbers, as the CMS's other time settings: `7d`, not `7`.
      options: [
        { value: 'off', label: 'Don’t keep' },
        { value: '1d', label: '1 day' },
        { value: '3d', label: '3 days' },
        { value: '7d', label: '7 days' },
        { value: '30d', label: '1 month' },
      ],
      default: 'off',
      env: 'PERFORMANCE_KEEP_REQUESTS',
    },
    'performance.shorten_ips': {
      type: 'boolean',
      label: 'Shorten IP addresses',
      description:
        'Keep the network part of each address and zero the rest (203.0.113.47 is kept as 203.0.113.0), as analytics tools do. It still shows the network and roughly where; it no longer shows which visitor. Addresses already kept stay as they are.',
      default: false,
      env: 'PERFORMANCE_SHORTEN_IPS',
    },
    'performance.asn_header': {
      type: 'text',
      label: 'Network number header',
      description:
        'The request header your hosting platform puts the visitor’s network number (ASN) in. Vercel sends x-vercel-ip-as-number. Elsewhere, name the header your CDN or proxy adds, or leave it empty: the log’s ASN column then stays empty.',
      default: VERCEL_ASN_HEADER,
      env: 'PERFORMANCE_ASN_HEADER',
      validate: (value) =>
        value.trim() === '' || headerName(value)
          ? null
          : 'A header’s name: letters, digits and hyphens',
    },
  },

  uninstall: async ({ db }) => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${TABLE}`))
  },

  setup(cms) {
    cms.traces.enable()
    cms.auth.capability('performance.view', { label: 'See request performance' })

    // The log of every request, for as long as the setting says. Each request's summary waits in
    // memory and is written with others, after responses have gone out; with "Don't keep", the
    // listener returns at its first line. The queries load with the first write.
    const kept = () => keepDays(cms.settings.get('performance.keep_requests'))
    // Read when the site starts: a new header's name is asked for from the next start.
    const asnHeader = headerName(cms.settings.get('performance.asn_header')) ?? ''
    const log = createRequestLog({
      keeping: () => kept() > 0,
      row: () => ({
        shortenIps: cms.settings.get('performance.shorten_ips') === true,
        asnHeader,
      }),
      write: async (rows) => (await import('./log-store')).insertRequests(cms.db, rows),
      onLost: (count, error) =>
        cms.logger.error('Performance: request log lines were lost', { count, error }),
      stayAlive: vercelStayAlive,
    })
    cms.traces.onRequest(log.add, {
      headers: ['user-agent', ...(asnHeader ? [asnHeader] : [])],
    })
    cms.jobs.define('performance.cleanup', {
      label: 'Delete request logs older than they’re kept for',
      everySeconds: DAY_SECONDS,
      // With "Don't keep", everything goes: the setting says none are kept.
      handler: async () => {
        const { deleteOlderThan } = await import('./log-store')
        await deleteOlderThan(cms.db, kept())
      },
    })

    // Last, after other plugins' fills: the bar belongs at the very end of the page. The admin
    // entry puts it on the admin's screens.
    cms.slots.fill('site.footer', { component: performanceSlot(cms), priority: 1000 })

    cms.routes.api({
      method: 'GET',
      path: '/traces/:id',
      async handler(_request, context) {
        await requireViewer(cms, context)
        const id = context.params.id ?? ''
        const trace = TRACE_ID.test(id) ? cms.traces.get(id) : undefined
        if (!trace) throw new HttpError(404, "That request's trace isn't kept")
        return Response.json(trace, { headers: NO_STORE })
      },
    })

    // Asked by PrerenderedPerformanceBar: prerendered pages can't tell who's viewing.
    cms.routes.api({
      method: 'GET',
      path: '/viewer',
      async handler(_request, context) {
        await requireViewer(cms, context)
        return Response.json(
          {
            endpoint: cms.routes.apiUrl('/traces'),
            historyUrl: cms.admin.url('/'),
          },
          { headers: NO_STORE },
        )
      },
    })
  },
})
