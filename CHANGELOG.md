# @otwdesign/plugin-performance

## 1.1.0

### Minor Changes

- 52d9a40: A log of every request, kept for as long as an administrator chooses, and a bar that costs the
  pages it measures less.

  **Performance › Request log** keeps a line about every request the site answers, whoever made it:
  when, the method, the path without its query string, the status, the server's time, its queries,
  the heap, and who asked: the IP address, the network's number (ASN) and the browser's agent
  string. **Settings › Performance** says for how long (1 day, 3 days, 7 days or 1 month; the
  default keeps none), whether addresses are shortened to their network, and which header the
  hosting platform puts the ASN in (Vercel's by default). Lines are written together after responses
  have gone out, never while a visitor waits, and a job deletes the old ones once a day. There is no
  limit on how many: about 0.35 KB a request. Needs OTW CMS 1.12, for `cms.traces.onRequest()`.

  The address is the connection's own, or what a proxy the site trusts says; a header a visitor can
  write is never taken. An IP address is personal data in the EU: a site that keeps them says so in
  its privacy notice, or shortens them.

  The bar and the screens:

  - The bar is drawn in the browser. The server sent its markup and styles in every page its viewer
    opened: an admin screen carried 7.4 KB for the plugin, and now carries 1.1 KB.
  - Visitors download 0.2 KB of the plugin's script, once, where it was 0.27 KB.
  - Performance's screens are tabs (Recent requests, Request log, Settings), with one link in the
    menu; they and the panels they draw load the first time one is opened, not when the server
    starts. `RequestsPage` and `RequestPage` are no longer exported from
    `@otwdesign/plugin-performance/admin`.

## 1.0.2

### Patch Changes

- 6ede8c3: Tagged `otw-cms-plugin` on npm, so a site's Plugins › Add Plugin (OTW CMS 1.5 and later) lists it.

## 1.0.1

### Patch Changes

- 1f4ba15: The README, which is the package's npm page, starts with how to install it, then what the bar
  shows, what it costs and how prerendered pages get it.
