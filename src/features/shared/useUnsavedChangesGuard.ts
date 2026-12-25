import { useEffect, useRef } from 'react'

import { leavesPage, registerLeaveGuard, type LeaveGuard } from './unsavedChanges'

/** The URL a click opens in this tab on this site, or null (new tab, download, other site, not a link). */
const clickedHref = (event: MouseEvent): string | null => {
  if (event.defaultPrevented || event.button !== 0) return null
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null
  return link.origin === window.location.origin ? link.href : null
}

/**
 * Asks before the page is left while `isDirty()` is true. Mount it once per page.
 *
 * - Links are caught by one listener for the whole window, so every link on the page is covered,
 *   not only those that remember to set `onNavigate`.
 * - Back/Forward cannot be cancelled: by `popstate` the URL has changed, but the router has not
 *   reacted yet (see `onPopState` in `unsavedChanges.ts`). On "stay" the event is hidden from it and
 *   the history moves back.
 * - Reload, closing the tab and links to other sites get the browser's own `beforeunload` prompt.
 */
export const useUnsavedChangesGuard = (isDirty: () => boolean, message: string) => {
  const latest = useRef({ isDirty, message })
  useEffect(() => {
    latest.current = { isDirty, message }
  })

  useEffect(() => {
    // Agreed to leave: don't ask a second time if that navigation turns out to be a full page load.
    let leaving = false
    let page = window.location.href
    let historyState: unknown = window.history.state
    let historyKey = window.navigation?.currentEntry?.key

    const confirmLeave: LeaveGuard['confirmLeave'] = (href) => {
      if (href !== undefined && !leavesPage(page, href)) return true
      if (!latest.current.isDirty()) return true
      leaving = confirm(latest.current.message)
      return leaving
    }

    // Still here and using the page: the navigation did not happen (yet), so protect it again.
    const rearm = () => {
      leaving = false
    }

    const onClick = (event: MouseEvent) => {
      const href = clickedHref(event)
      if (href === null || confirmLeave(href)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }

    const onPopState = (event: PopStateEvent) => {
      if (!leavesPage(page, window.location.href)) {
        // Another entry of this page, or the way back after "stay".
        page = window.location.href
        historyState = window.history.state
        historyKey = window.navigation?.currentEntry?.key
        return
      }
      if (confirmLeave()) return
      event.stopImmediatePropagation()
      if (window.navigation && historyKey) {
        // Rejects only when overtaken by another navigation, which is guarded in turn.
        window.navigation.traverseTo(historyKey).finished?.catch(() => {})
      } else {
        // Without the Navigation API the direction is unknown: add this page's entry again.
        window.history.pushState(historyState, '', page)
      }
    }

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!leaving && latest.current.isDirty()) event.preventDefault()
    }

    const unregister = registerLeaveGuard({ confirmLeave, onPopState })
    window.addEventListener('pointerdown', rearm, true)
    window.addEventListener('keydown', rearm, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      unregister()
      window.removeEventListener('pointerdown', rearm, true)
      window.removeEventListener('keydown', rearm, true)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])
}
