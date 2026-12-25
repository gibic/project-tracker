const samePage = (a: URL, b: URL) => a.origin === b.origin && a.pathname === b.pathname && a.search === b.search

/** Whether going to `href` replaces the page at `current`. A hash link, or a link to the page itself, does not. */
export const leavesPage = (current: string, href: string): boolean => !samePage(new URL(current), new URL(href, current))

export interface LeaveGuard {
  /** Gets the URL the page is left for, when known. False when the user wants to stay. */
  confirmLeave: (href?: string) => boolean
  onPopState: (event: PopStateEvent) => void
}

/** The page's guard while a form on it is mounted. */
let activeGuard: LeaveGuard | null = null

/** Puts `guard` in charge until the returned function is called. */
export const registerLeaveGuard = (guard: LeaveGuard) => {
  activeGuard = guard
  return () => {
    if (activeGuard === guard) activeGuard = null
  }
}

/**
 * Call before leaving the page from code (`router.push`, signing out). True when nothing would be
 * lost, or the user agreed to lose it. Links, Back/Forward and closing the tab are covered by
 * `useUnsavedChangesGuard` itself.
 */
export const confirmLeave = (href?: string): boolean => activeGuard?.confirmLeave(href) ?? true

/**
 * Lets the guard see Back/Forward before the router does. `popstate` listeners on `window` run in
 * the order they were added (capture makes no difference), and the router's replaces the page at
 * once, so this one is added in `src/instrumentation-client.ts`, before the router starts.
 */
export const onPopState = (event: PopStateEvent): void => activeGuard?.onPopState(event)
