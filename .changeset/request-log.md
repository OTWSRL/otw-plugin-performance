---
'@otwdesign/plugin-performance': minor
---

A log of every request, kept for as long as an administrator chooses, and a bar that costs the
pages it measures less.

**Performance › Request log** keeps a line about every request the site answers, whoever made it:
when, the method, the path without its query string, the status, the server's time, its queries
and the heap. **Settings › Performance › Keep request logs for** says for how long: 1 day, 3 days,
7 days or 1 month; the default keeps none. Lines are written together after responses have gone
out, never while a visitor waits, and a job deletes the old ones once a day. There is no limit on
how many: about 0.2 KB a request. Needs OTW CMS 1.12, for `cms.traces.onRequest()`.

The bar and the screens:

- The bar is drawn in the browser. The server sent its markup and styles in every page its viewer
  opened: an admin screen carried 7.4 KB for the plugin, and now carries 1.1 KB.
- Visitors download 0.2 KB of the plugin's script, once, where it was 0.27 KB.
- Performance's screens are tabs (Recent requests, Request log, Settings), with one link in the
  menu; they and the panels they draw load the first time one is opened, not when the server
  starts. `RequestsPage` and `RequestPage` are no longer exported from
  `@otwdesign/plugin-performance/admin`.
