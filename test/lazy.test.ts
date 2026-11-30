import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A site imports the plugin's entry when it boots, and its admin entry with every admin screen.
// Whatever they import comes along. So the screens, the panels and the log's queries are imported
// inside functions, and load with the first write to the log or the first Performance screen.
const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const imports = (file: string) =>
  [...source(file).matchAll(/^import (type )?[^'"]*?from '([^']+)'/gms)]
    .filter(([, typeOnly]) => !typeOnly)
    .map(([, , from]) => from ?? '')

describe('what the plugin loads before it’s used', () => {
  it('its entry: the SDK, its table, the log’s waiting list and the bar’s slot', () => {
    expect(imports('index.tsx')).toEqual([
      '@otwdesign/sdk',
      'drizzle-orm',
      './migrations',
      './request-log',
      './slot',
    ])
    // The waiting list imports nothing: it holds rows, and the queries come with the first write.
    expect(imports('request-log.ts')).toEqual([])
    expect(imports('slot.tsx')).toEqual(['./lazy-bar'])
  })

  it('its admin entry: names, paths and the menu', () => {
    expect(imports('admin.tsx')).toEqual(['@otwdesign/sdk', './index', './request-log', './slot'])
  })

  it('the screens and the queries: imported inside a function', () => {
    expect(source('index.tsx')).toContain("import('./log-store')")
    expect(source('admin.tsx')).toContain("import('./admin-screens')")
    expect(source('admin.tsx')).toContain("import('./log-store')")
  })
})
