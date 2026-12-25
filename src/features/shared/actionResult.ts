import { unstable_rethrow } from 'next/navigation'

import type { AppContext } from '@/application/context'

import { isDomainError, ValidationError } from '@/domain/shared/errors'
import { findAppContext } from './server'

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | {
      ok: false
      error: string
      field?: string
      /** Set when there is no session. Don't reload the page then: that ends on /login. */
      sessionExpired?: true
    }

export const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Sign in again in a new tab, then try again here.'

/**
 * Runs a use case from a server action and converts business-rule failures into a
 * serializable result. Unexpected errors are logged and hidden from the client.
 *
 * Without a session it returns an error too: a redirect to /login would unmount the form that called
 * the action, and what the user typed with it.
 */
export const runAction = async <T>(execute: (ctx: AppContext) => Promise<T>): Promise<ActionResult<T>> => {
  try {
    const ctx = await findAppContext()
    if (!ctx) return { ok: false, error: SESSION_EXPIRED_MESSAGE, sessionExpired: true }
    return { ok: true, data: await execute(ctx) }
  } catch (error) {
    unstable_rethrow(error) // let Next.js redirect / notFound through
    if (isDomainError(error)) {
      return { ok: false, error: error.message, field: error instanceof ValidationError ? error.field : undefined }
    }
    console.error(error)
    return { ok: false, error: 'Something went wrong. Please try again.' }
  }
}
