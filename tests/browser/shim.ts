// A tiny stand-in for vitest's describe/it/expect so the shared store contract can run inside a browser.
// Only the matchers the contract uses are implemented; an unknown matcher throws instead of passing silently.

type Test = { name: string; fn: () => Promise<void> | void }
const suites: { name: string; tests: Test[] }[] = []
let current: { name: string; tests: Test[] } | undefined

export function describe(name: string, body: () => void) {
  current = { name, tests: [] }
  suites.push(current)
  body()
  current = undefined
}
export function it(name: string, fn: () => Promise<void> | void) {
  if (!current) throw new Error('it() outside describe()')
  current.tests.push({ name, fn })
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
  if (isObject(a) && isObject(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a).filter(k => a[k] !== undefined)
    const kb = Object.keys(b).filter(k => b[k] !== undefined)
    return ka.length === kb.length && ka.every(k => deepEqual(a[k], b[k]))
  }
  return false
}
function matches(actual: unknown, subset: unknown): boolean {
  if (isObject(subset) && !Array.isArray(subset)) {
    return isObject(actual) && Object.keys(subset).every(k => matches(actual[k], subset[k]))
  }
  return deepEqual(actual, subset)
}
const show = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? `bytes(${x.length})` : x)) ?? 'undefined'
const fail = (message: string): never => { throw new Error(message) }

function matchersFor(actual: unknown) {
  return {
    toBe: (expected: unknown) => Object.is(actual, expected) || fail(`expected ${show(actual)} to be ${show(expected)}`),
    toEqual: (expected: unknown) => deepEqual(actual, expected) || fail(`expected ${show(actual)} to equal ${show(expected)}`),
    toHaveLength: (expected: number) => ((actual as { length?: number })?.length === expected) || fail(`expected length ${(actual as { length?: number })?.length} to be ${expected}`),
    toBeGreaterThan: (expected: number) => (typeof actual === 'number' && actual > expected) || fail(`expected ${show(actual)} to be greater than ${expected}`),
    toBeCloseTo: (expected: number, digits = 2) => (typeof actual === 'number' && Math.abs(actual - expected) < 10 ** -digits / 2) || fail(`expected ${show(actual)} to be close to ${expected}`),
    toBeUndefined: () => actual === undefined || fail(`expected ${show(actual)} to be undefined`),
    toMatchObject: (expected: unknown) => matches(actual, expected) || fail(`expected ${show(actual)} to match ${show(expected)}`),
  }
}

export function expect(actual: unknown) {
  return {
    ...matchersFor(actual),
    rejects: {
      async toThrow(pattern?: RegExp | string) {
        let error: unknown
        try { await (actual as Promise<unknown>) } catch (e) { error = e }
        if (error === undefined) return fail('expected the promise to reject, but it resolved')
        const message = error instanceof Error ? error.message : String(error)
        const ok = pattern === undefined || (typeof pattern === 'string' ? message.includes(pattern) : pattern.test(message))
        if (!ok) fail(`expected rejection matching ${String(pattern)}, got: ${message}`)
      },
    },
  }
}

export interface Result { suite: string; name: string; ok: boolean; error?: string; ms: number }

export async function runAll(onResult: (r: Result) => void) {
  for (const suite of suites) {
    for (const test of suite.tests) {
      const t0 = performance.now()
      try {
        await test.fn()
        onResult({ suite: suite.name, name: test.name, ok: true, ms: Math.round(performance.now() - t0) })
      } catch (e) {
        onResult({ suite: suite.name, name: test.name, ok: false, error: e instanceof Error ? e.message : String(e), ms: Math.round(performance.now() - t0) })
      }
    }
  }
}
