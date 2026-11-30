'use client'

import { lazy, Suspense, useLayoutEffect, useSyncExternalStore, type ComponentProps } from 'react'
import type { PerformanceBar as Bar } from './bar'

// The bar's code is a chunk of its own, downloaded only where the bar renders. This wrapper is
// what every page's browser gets instead (about 0.2 KB compressed, once, with the site's other
// scripts): Next.js sends a page every client component its layout's modules import, shown or
// not, and a site's layout imports every active plugin. Importing it from the server with
// `await import()` changes nothing, and makes the slot's answer a promise, which adds to the
// page. So this file imports nothing of the plugin's and stays as small as it can be.
const PerformanceBar = lazy(() => import('./bar'))

const never = () => () => {}

/**
 * The performance bar, drawn in the browser only. The server sends its settings and none of its
 * markup or styles, which were 6 KB in every page its viewer opened and a third of a millisecond
 * of the server's time to draw; the bar measures the page, so it shouldn't be a part of what it
 * measures.
 */
export function LazyPerformanceBar(props: ComponentProps<typeof Bar>) {
  // As the page hydrates, before the bar's own code arrives: HYDRATED in ./hydrated, whose first
  // mark is the one read. Written out here so that module stays in the bar's chunk.
  useLayoutEffect(() => void performance.mark('performance:hydrated'), [])
  // False on the server and while the page hydrates, true from then on.
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  )
  return inBrowser ? (
    <Suspense fallback={null}>
      <PerformanceBar {...props} />
    </Suspense>
  ) : null
}
