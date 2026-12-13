export interface ShelfTabState<T> {
  activeTabKey: string
  products: T[]
  loading: boolean
}

export interface ShelfTabController<T> {
  seedTab: (tabKey: string, products: T[]) => void
  selectTab: (tabKey: string) => Promise<void>
  dispose: () => void
  revive: () => void
  getState: () => ShelfTabState<T> & { requestSeq: number; disposed: boolean }
}

/**
 * Race-safe tab switcher shared by homepage shelf carousels (`ProductShelfCarousel`
 * and `WhatsHotShowcase`):
 * - Always increments `requestSeq` and aborts any prior in-flight request BEFORE
 *   checking the cache branch, so switching `A (cached) -> slow B -> A (cached)`
 *   invalidates B's pending request and prevents late success or failure from
 *   overwriting tab A's products or loading state.
 * - Verifies BOTH `requestSeq === requestId` AND `activeTabKey === tabKey` before
 *   mutating visible state.
 */
export function createShelfTabController<T>(options: {
  initialTabKey: string
  initialProducts: T[]
  fetchTabProducts: (tabKey: string, signal: AbortSignal) => Promise<T[]>
  onStateChange: (next: ShelfTabState<T>) => void
}): ShelfTabController<T> {
  const cache = new Map<string, T[]>()
  let activeTabKey = options.initialTabKey
  let products = options.initialProducts
  let loading = false
  let requestSeq = 0
  let disposed = false
  let activeAbortController: AbortController | null = null

  if (options.initialTabKey) {
    cache.set(options.initialTabKey, options.initialProducts)
  }

  const emit = () => {
    if (disposed) return
    options.onStateChange({
      activeTabKey,
      products,
      loading,
    })
  }

  return {
    seedTab(tabKey: string, items: T[]) {
      if (!tabKey) return
      cache.set(tabKey, items)
    },

    async selectTab(tabKey: string): Promise<void> {
      if (disposed || !tabKey || tabKey === activeTabKey) return

      // Increment request sequence & abort prior request BEFORE cache check
      // so returning to a cached tab always supersedes any in-flight fetch.
      const requestId = ++requestSeq
      activeTabKey = tabKey
      if (activeAbortController) {
        activeAbortController.abort()
        activeAbortController = null
      }

      const cached = cache.get(tabKey)
      if (cached !== undefined) {
        products = cached
        loading = false
        emit()
        return
      }

      const controller = new AbortController()
      activeAbortController = controller
      loading = true
      emit()

      try {
        const next = await options.fetchTabProducts(tabKey, controller.signal)
        if (!controller.signal.aborted) {
          cache.set(tabKey, next)
        }
        if (
          !disposed &&
          requestSeq === requestId &&
          activeTabKey === tabKey
        ) {
          products = next
          loading = false
          emit()
        }
      } catch {
        if (
          !disposed &&
          requestSeq === requestId &&
          activeTabKey === tabKey
        ) {
          products = []
          loading = false
          emit()
        }
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
        }
        if (
          !disposed &&
          requestSeq === requestId &&
          activeTabKey === tabKey &&
          loading
        ) {
          loading = false
          emit()
        }
      }
    },

    dispose() {
      disposed = true
      requestSeq += 1
      if (activeAbortController) {
        activeAbortController.abort()
        activeAbortController = null
      }
    },

    revive() {
      disposed = false
    },

    getState() {
      return {
        activeTabKey,
        products,
        loading,
        requestSeq,
        disposed,
      }
    },
  }
}
