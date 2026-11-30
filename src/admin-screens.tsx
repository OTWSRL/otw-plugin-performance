import { ListTable, Notice, TableNav, Tabs } from '@otwdesign/admin-ui'
import type { RequestTrace, SearchParams } from '@otwdesign/sdk'
import { formatBytes, formatMs, summarize } from './format'
import {
  MAX_LISTED,
  parseNetwork,
  PER_PAGE,
  type RequestFilter,
  type StoredRequest,
} from './log-store'
import {
  DatabasePanel,
  HooksPanel,
  PluginsPanel,
  Rated,
  ServerPanel,
  TimelinePanel,
} from './panels'
import { parseAsn } from './request-log'
import { CSS } from './styles'

// The admin's screens, in a module of their own: the admin entry names them, and this loads the
// first time one of them is opened.

/** Performance's screens as tabs: the menu has one link for the plugin, to the first. */
export function PerformanceTabs({
  current,
  urls,
}: {
  current: 'recent' | 'log' | null
  /** `settings` is `null` for someone who may not change the site's settings. */
  urls: { recent: string; log: string; settings: string | null }
}) {
  return (
    <Tabs
      label="Performance"
      tabs={[
        { label: 'Recent requests', href: urls.recent, current: current === 'recent' },
        { label: 'Request log', href: urls.log, current: current === 'log' },
        ...(urls.settings ? [{ label: 'Settings', href: urls.settings }] : []),
      ]}
    />
  )
}

const time = (epochMs: number) => new Date(epochMs).toISOString().slice(11, 19)

/** Performance › Recent requests: the requests kept for people who can see the bar. */
export function RequestsPage({
  traces,
  detailUrl,
}: {
  traces: RequestTrace[]
  detailUrl: (id: string) => string
}) {
  return (
    <>
      <p>
        The last 100 requests made by people who can see the performance bar, kept for ten minutes
        in this server's memory. Times are UTC.
      </p>
      <ListTable
        caption="Recent requests"
        rows={traces}
        rowKey={(trace) => trace.id}
        columns={[
          {
            key: 'request',
            label: 'Request',
            render: (trace) => (
              <a href={detailUrl(trace.id)}>
                <strong>
                  {trace.method} {trace.path ?? '–'}
                </strong>
              </a>
            ),
          },
          { key: 'at', label: 'At', render: (trace) => time(trace.startedAt) },
          { key: 'status', label: 'Status', numeric: true, render: (trace) => trace.status ?? '–' },
          {
            key: 'server',
            label: 'Server time',
            numeric: true,
            render: (trace) =>
              trace.duration === null ? (
                'running'
              ) : (
                <Rated metric="server" value={trace.duration}>
                  {formatMs(trace.duration)}
                </Rated>
              ),
          },
          {
            key: 'queries',
            label: 'Queries',
            numeric: true,
            render: (trace) => {
              const { queries } = summarize(trace)
              return `${queries.count} · ${formatMs(queries.time)}`
            },
          },
          {
            key: 'memory',
            label: 'Heap',
            numeric: true,
            render: (trace) => formatBytes(trace.memory?.heapUsed),
          },
        ]}
        empty="No requests kept yet. Open a page of the site, or of the admin, and come back."
      />
    </>
  )
}

/** One request's server trace, in full. */
export function RequestPage({ trace }: { trace: RequestTrace }) {
  const summary = summarize(trace)
  return (
    <div className="otw-perf otw-perf-page">
      <style href="otw-performance" precedence="default">
        {CSS}
      </style>
      <div className="otw-perf-panel">
        <ServerPanel trace={trace} summary={summary} />
        <h3>Database</h3>
        <DatabasePanel trace={trace} summary={summary} />
        <h3>Hooks</h3>
        <HooksPanel summary={summary} />
        <h3>Plugins</h3>
        <PluginsPanel summary={summary} />
        <h3>Timeline</h3>
        <TimelinePanel trace={trace} />
      </div>
    </div>
  )
}

// ── The log of every request ─────────────────────────────────────────────────

const one = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim() ?? ''

const MAX_SEARCH = 200
const MAX_SLOWER = 600_000

/** The list's filter from the address: anything it doesn't understand is left out. */
export function parseFilter(searchParams: SearchParams): RequestFilter {
  const status = Number(one(searchParams.status))
  const slower = Number(one(searchParams.slower))
  const page = Number(one(searchParams.page))
  const path = one(searchParams.path).slice(0, MAX_SEARCH)
  const ip = parseNetwork(one(searchParams.ip).slice(0, MAX_SEARCH))
  const asn = parseAsn(one(searchParams.asn))
  return {
    ...(path ? { path } : {}),
    ...(ip ? { ip } : {}),
    ...(asn ? { asn } : {}),
    ...([2, 3, 4, 5].includes(status) ? { statusClass: status } : {}),
    ...(Number.isFinite(slower) && slower > 0 ? { slowerThan: Math.min(slower, MAX_SLOWER) } : {}),
    order: one(searchParams.order) === 'slowest' ? 'slowest' : 'newest',
    page: Number.isInteger(page) && page > 0 ? Math.min(page, Math.ceil(MAX_LISTED / PER_PAGE)) : 1,
  }
}

/** The address of the list with `filter`, on `page`. */
export function filterUrl(url: string, filter: RequestFilter, page = 1): string {
  const query = new URLSearchParams()
  if (filter.path) query.set('path', filter.path)
  if (filter.ip) query.set('ip', filter.ip)
  if (filter.asn) query.set('asn', String(filter.asn))
  if (filter.statusClass) query.set('status', String(filter.statusClass))
  if (filter.slowerThan) query.set('slower', String(filter.slowerThan))
  if (filter.order === 'slowest') query.set('order', 'slowest')
  if (page > 1) query.set('page', String(page))
  const text = query.toString()
  return text ? `${url}?${text}` : url
}

const day = (epochMs: number) => new Date(epochMs).toISOString().slice(0, 19).replace('T', ' ')
const KEPT_FOR: Record<number, string> = { 1: '1 day', 3: '3 days', 7: '7 days', 30: '1 month' }

/** Performance › Request log: a line about every request, for as long as the setting keeps them. */
export function RequestLogPage({
  days,
  filter,
  rows,
  matching,
  size,
  url,
  settingsUrl,
}: {
  /** For how many days requests are kept; 0 when they aren't. */
  days: number
  filter: RequestFilter
  rows: StoredRequest[]
  matching: number
  size: { requests: number; bytes: number; oldest: number | null }
  url: string
  /** `null` for someone who may not change the setting. */
  settingsUrl: string | null
}) {
  const filtered = Boolean(
    filter.path || filter.statusClass || filter.slowerThan || filter.ip || filter.asn,
  )
  const settings = settingsUrl ? <a href={settingsUrl}>Settings › Performance</a> : 'Settings'
  return (
    <>
      {days === 0 ? (
        <Notice type="info">
          <p>
            Request logs aren’t kept. Choose for how long in {settings}
            {size.requests > 0 && '; what is listed here is deleted within a day'}.
          </p>
        </Notice>
      ) : (
        <p>
          A line about every request the site answers, with who asked, kept for{' '}
          {KEPT_FOR[days] ?? `${days} days`}. Times are UTC; a request shows a few seconds after it
          ends.
        </p>
      )}
      <p id="performance-log-size">
        {size.requests === 0
          ? 'No requests are kept yet.'
          : `${size.requests >= MAX_LISTED ? 'About ' : ''}${size.requests.toLocaleString('en-US')} ${
              size.requests === 1 ? 'request' : 'requests'
            }${size.oldest === null ? '' : ` since ${day(size.oldest)}`}, ${formatBytes(size.bytes)} in the database.`}
      </p>
      <form method="get" action={url} role="search" className="otw-perf-log-filter">
        <label>
          Path has{' '}
          <input
            type="search"
            name="path"
            defaultValue={filter.path ?? ''}
            maxLength={MAX_SEARCH}
          />
        </label>{' '}
        <label>
          IP{' '}
          <input
            type="text"
            name="ip"
            defaultValue={filter.ip ?? ''}
            maxLength={64}
            size={18}
            placeholder="203.0.113.7 or /24"
          />
        </label>{' '}
        <label>
          ASN{' '}
          <input
            type="text"
            name="asn"
            defaultValue={filter.asn ?? ''}
            maxLength={12}
            className="small-text"
            inputMode="numeric"
          />
        </label>{' '}
        <label>
          Status{' '}
          <select name="status" defaultValue={String(filter.statusClass ?? '')}>
            <option value="">Any</option>
            {[2, 3, 4, 5].map((group) => (
              <option key={group} value={group}>
                {group}xx
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Took at least{' '}
          <input
            type="number"
            name="slower"
            min={0}
            max={MAX_SLOWER}
            step="any"
            defaultValue={filter.slowerThan ?? ''}
            className="small-text"
          />{' '}
          ms
        </label>{' '}
        <label>
          Order{' '}
          <select name="order" defaultValue={filter.order}>
            <option value="newest">Newest first</option>
            <option value="slowest">Slowest first</option>
          </select>
        </label>{' '}
        <button type="submit" className="button">
          Filter
        </button>
      </form>
      <TableNav
        total={matching}
        noun={['request', 'requests']}
        page={filter.page}
        pages={Math.max(1, Math.ceil(matching / PER_PAGE))}
        pageUrl={(page) => filterUrl(url, filter, page)}
      />
      <ListTable
        caption="Request log"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          {
            key: 'request',
            label: 'Request',
            render: (row) => (
              <>
                <strong>
                  {row.method} {row.path || '–'}
                </strong>
                {row.agent && (
                  <>
                    <br />
                    <span className="description">{row.agent}</span>
                  </>
                )}
              </>
            ),
          },
          { key: 'at', label: 'At', render: (row) => day(row.at) },
          {
            key: 'ip',
            label: 'IP',
            render: (row) =>
              row.ip ? (
                <a href={filterUrl(url, { order: 'newest', page: 1, ip: row.ip })}>{row.ip}</a>
              ) : (
                '–'
              ),
          },
          {
            key: 'asn',
            label: 'ASN',
            render: (row) =>
              row.asn ? (
                <a href={filterUrl(url, { order: 'newest', page: 1, asn: row.asn })}>AS{row.asn}</a>
              ) : (
                '–'
              ),
          },
          { key: 'status', label: 'Status', numeric: true, render: (row) => row.status ?? '–' },
          {
            key: 'server',
            label: 'Server time',
            numeric: true,
            render: (row) => (
              <Rated metric="server" value={row.duration}>
                {formatMs(row.duration)}
              </Rated>
            ),
          },
          {
            key: 'queries',
            label: 'Queries',
            numeric: true,
            render: (row) => `${row.queries} · ${formatMs(row.queryTime)}`,
          },
          { key: 'memory', label: 'Heap', numeric: true, render: (row) => formatBytes(row.heap) },
        ]}
        empty={filtered ? 'No requests match.' : 'No requests are kept yet.'}
      />
      {matching >= MAX_LISTED && (
        <p>
          The list reaches {MAX_LISTED.toLocaleString('en-US')} requests back; filter it to find
          older ones.
        </p>
      )}
    </>
  )
}
