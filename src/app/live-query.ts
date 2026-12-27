export interface LiveQueryOptions<T> {
  /** Store.subscribe: tells us the data may have changed. */
  subscribe(listener: () => void): () => void
  load(): Promise<T>
  onResult(value: T): void
  onError(error: unknown): void
  /** Runs `fn` soon, once. Defaults suit the browser: the next animation frame. */
  schedule?(fn: () => void): void
}

/**
 * Keeps one screen's data current: loads at the start and again after changes, batching bursts of changes into
 * one load, and never delivering an older load after a newer one.
 */
export function createLiveQuery<T>(options: LiveQueryOptions<T>) {
  const schedule = options.schedule ?? ((fn: () => void) => { requestAnimationFrame(() => fn()) })
  let unsubscribe: (() => void) | undefined
  let disposed = false
  let pending = false      // a refresh is scheduled
  let running = false      // a load is in flight
  let again = false        // a change arrived during the load
  let latest = 0

  async function run() {
    if (disposed) return
    if (running) { again = true; return }
    running = true
    try {
      do {
        again = false
        const mine = ++latest
        try {
          const value = await options.load()
          if (!disposed && mine === latest) options.onResult(value)
        } catch (error) {
          if (!disposed && mine === latest) options.onError(error)
        }
      } while (again && !disposed)
    } finally {
      running = false
    }
  }

  return {
    /** Loads now and starts following changes. */
    async start() {
      unsubscribe = options.subscribe(() => {
        if (disposed || pending) return
        pending = true
        schedule(() => { pending = false; void run() })
      })
      await run()
    },
    refresh: run,
    dispose() {
      disposed = true
      unsubscribe?.()
      unsubscribe = undefined
    },
  }
}
