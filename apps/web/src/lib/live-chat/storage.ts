// Private WebViews can throw SecurityError before any Storage method is called.
export function chatStorage(key: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window[key]
  } catch {
    return null
  }
}
