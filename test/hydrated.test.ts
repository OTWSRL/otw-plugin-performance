import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { HYDRATED, hydratedAt, markHydrated } from '../src/hydrated'

describe('markHydrated', () => {
  beforeEach(() => performance.clearMarks())

  it('has nothing to say before the page hydrates', () => {
    expect(hydratedAt()).toBeNull()
  })

  it("keeps the first time: the bar mounting again later isn't the page hydrating", async () => {
    markHydrated()
    const first = hydratedAt()
    expect(first).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    markHydrated()
    expect(hydratedAt()).toBe(first)
  })
})

// The wrapper every page's browser downloads imports nothing of the plugin's, to stay small, so
// it writes the mark's name out. This keeps the two the same.
describe('the wrapper every browser downloads', () => {
  const wrapper = readFileSync(new URL('../src/lazy-bar.tsx', import.meta.url), 'utf8')

  it('marks hydration under the name the bar reads', () => {
    expect(wrapper).toContain(`performance.mark('${HYDRATED}')`)
  })

  it('imports React and the bar’s type, and nothing else', () => {
    const imports = [...wrapper.matchAll(/^import (type )?[^'"]*?from '([^']+)'/gms)]
      .filter(([, typeOnly]) => !typeOnly)
      .map(([, , from]) => from)
    expect(imports).toEqual(['react'])
    expect(wrapper).toContain("lazy(() => import('./bar'))")
  })
})
