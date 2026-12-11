import { unstable_rethrow } from 'next/navigation'

import type { ActionResult } from './actionResult'

export const UNREACHABLE_MESSAGE = 'Could not reach the server. Check your connection and try again.'

/**
 * A server action whose request never gets an answer (connection lost) rejects instead of returning
 * a result, and an uncaught rejection replaces the page with the error screen. This returns
 * `unreachable` instead, so the screen can show its own message.
 */
export const orWhenUnreachable = async <R>(action: Promise<R>, unreachable: R): Promise<R> => {
  try {
    return await action
  } catch (error) {
    unstable_rethrow(error) // Next.js redirects (e.g. after a save, or to /login) still go through
    console.error(error)
    return unreachable
  }
}

/** `orWhenUnreachable` for actions wrapped in `runAction`. */
export const callAction = <T>(action: Promise<ActionResult<T>>): Promise<ActionResult<T>> =>
  orWhenUnreachable(action, { ok: false, error: UNREACHABLE_MESSAGE })
