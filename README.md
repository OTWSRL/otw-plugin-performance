# Performance for OTW CMS

`@otwdesign/plugin-performance`: WordPress's Query Monitor, plus the browser's side, in a bar at
the bottom of every page of the site and the admin.

## Installing it

```sh
npm install @otwdesign/plugin-performance
```

Add `"@otwdesign/plugin-performance"` to `plugins` in the site's `cms.config.json`, rebuild, and
activate **Performance** on the Plugins screen. It needs OTW CMS 1.0.0 or later.

## What it shows

People with the `performance.view` capability (administrators, unless a plugin grants it to
others) get the bar. For each request, it shows:

- the server's time;
- the browser's timings: the Web Vitals (FCP, LCP, CLS, INP), and when the page was ready to use;
- the page's size, and its JavaScript memory;
- every query, with its statement (never its values) and the plugin it ran for, with repeated
  statements flagged;
- hooks, each plugin's own time, a timeline of Next.js's and the CMS's steps, resources, and the
  pages opened since.

**Performance › Recent requests** keeps the last 100 for ten minutes. The user guide is the docs
site's Performance page; how tracing works is in its Hosting › Tracing and Plugin Handbook ›
Tracing.

## The request log

**Performance › Request log** keeps a line about every request the site answers, whoever made it,
once an administrator chooses for how long in **Settings › Performance**: 1 day, 3 days, 7 days or
1 month. The default is not to keep any.

- **What a line holds:** when, the method, the path without its query string (which can hold a
  token), the status, the server's time, how many queries and their time, the heap, and who
  asked: the IP address, the network's number (ASN) and the browser's agent string. Next.js's own
  files (`/_next/…`) aren't logged.
- **The IP address** is the connection's own. Behind a proxy the site trusts (`CMS_TRUST_PROXY`)
  or on Vercel, it's what the proxy says (`X-Real-IP`, or the last address in `X-Forwarded-For`);
  a header a visitor can write is never taken. **Shorten IP addresses** keeps the network part
  only (203.0.113.47 as 203.0.113.0). An IP address is personal data in the EU: a site that keeps
  them says so in its privacy notice.
- **The ASN** comes from a header the hosting platform adds: Vercel's `x-vercel-ip-as-number` by
  default, or the one **Network number header** names. Without one, the column is empty.
- **When it's written:** lines wait in memory and are written together, 200 at a time or five
  seconds after the first, after responses have gone out. A server that's stopped loses the lines
  still waiting. On Vercel, the function is asked to stay for the write (`waitUntil`).
- **How much it holds:** about 0.35 KB a request, indexes included (5,074 requests took 1.7 MB),
  with no limit on how many: 100,000 requests a day is about 35 MB a day. A job deletes what's
  older than the setting says once a day; "Don't keep" deletes everything.
- The list filters by path, IP address or network (`203.0.113.0/24`), ASN, status and time,
  newest or slowest first; an address or an ASN in the list opens that visitor's or network's
  requests.

`PERFORMANCE_KEEP_REQUESTS` (`off`, `1d`, `3d`, `7d`, `30d`), `PERFORMANCE_SHORTEN_IPS` and
`PERFORMANCE_ASN_HEADER` set these from the environment.

## What it costs

It reads the traces the CMS records with OpenTelemetry (`cms.traces`). Measured on sites built
from npm with OTW CMS 1.12, once without the plugin and once with it:

| Where                                     | Without the plugin | With it, active | The difference                          |
| ----------------------------------------- | ------------------ | --------------- | --------------------------------------- |
| A visitor's page (HTML)                   | 11,579 B           | 11,583 B        | 4 B                                     |
| Script a visitor downloads                | 141.8 KB           | 142.1 KB        | 0.2 KB compressed, once                 |
| A visitor's page, server time             | 3.36 ms            | 3.41 ms         | The recording: at the edge of measuring |
| An admin screen, for someone with the bar | 35,100 B           | 36,201 B        | 1.1 KB (0.23 KB compressed)             |
| The same screen, server time              | 4.09 ms            | 4.27 ms         | 0.2 ms                                  |

- **Visitors** get none of the bar: a wrapper of 0.2 KB that loads it for people who may see it,
  and nothing in the page.
- **People with the bar** download it once (10 KB compressed) and one trace a page (1.5 KB). The
  bar is drawn in the browser: the server sends its settings and none of its markup.
- **The server** records every request while the plugin is active, and drops the recording when
  the request ends unless someone with the bar made it. The admin's screens load the first time
  one is opened.
- **With the request log on,** a request took no longer on a PostgreSQL server (within 0.1 ms
  either way, 400 requests of five pages, twice). On the embedded database, where the write
  shares the site's process, it took 0.1 to 0.2 ms longer.

## Prerendered pages

Prerendered pages have no request to trace and don't know who's viewing, so a site puts
`<PrerenderedPerformanceBar />` from `@otwdesign/plugin-performance/prerendered` last in the
layout's `<body>`. It shows the browser's side to people the bar has shown to elsewhere (a cookie,
`performance_bar`, marks them, and the server confirms); visitors get about a kilobyte of script
that finds no cookie and stops.

## Working on it

The published plugin takes the CMS from npm (its peer dependencies). This repo links a checkout
of the CMS next to it instead, so the plugin, the CMS and the docs site, which links this repo
too, are worked on together:

```
nextjs-cms/              the CMS
otw-plugin-performance/  this repo
```

```sh
pnpm install
pnpm dev          # the test site, at http://localhost:3000 (the first visit sets up an administrator)
pnpm check        # lint, format, typecheck, unit tests
pnpm test:e2e     # Playwright, against the test site built from scratch
pnpm test:all     # everything CI runs: check, then e2e
```

```
src/        the plugin: index.tsx (the main entry), admin.tsx (the admin entry, `./admin`: Recent
            requests and the bar on admin screens), slot.tsx (the bar's slot, for both),
            bar.tsx (the bar, a client component, loaded by lazy-bar.tsx), prerendered.tsx (for
            prerendered layouts), hint.ts (its cookie), panels.tsx (what it shows), format.ts
            and browser.ts (the numbers)
test/       unit tests, on @otwdesign/testing's kernel
site/       an OTW site with this plugin installed, for `pnpm dev` and the e2e tests
site/catalog  a test plugin with a slow page (/catalog: one query per item) for the bar to find
site/src/app/(static)  a prerendered layout and page (/about), for PrerenderedPerformanceBar
```

Two things follow from linking to a checkout, and go away once the CMS is installed from npm:

- The linked packages bring their own React and drizzle-orm. Vitest dedupes React; the tests use
  plain SQL strings rather than drizzle's `sql` helper, whose types wouldn't match the CMS's.
- `site/next.config.ts` sets Turbopack's root to the folder holding both repos.

## Releasing

Releases go out from GitHub Actions, as the CMS's do (see [.changeset/README.md](.changeset/README.md)):

- With a change that should reach npm, add a changeset: `pnpm changeset`, the bump and a line for
  the changelog. Commit it with the change.
- To release, run `pnpm version-packages` (`changeset version`, then the plugin's `version` in
  `src/index.tsx` follows `package.json`; `test/version.test.ts` checks they match), commit the
  result and push it to `main`. There's no pull request.
- After CI passes on that commit, the release workflow publishes to npm through trusted
  publishing, with provenance: no npm token is stored anywhere.

By hand, if the workflow can't run:

```sh
pnpm check && pnpm test:e2e
pnpm publish --dry-run   # this package alone: src, README.md, LICENSE, NOTICE and package.json
pnpm publish             # npm asks for your second factor
```

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright 2026 OTW SRL.
