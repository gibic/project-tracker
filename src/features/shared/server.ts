import { notFound, redirect } from 'next/navigation'
import { cache } from 'react'

import type { AppContext } from '@/application/context'

import { isDomainError } from '@/domain/shared/errors'
import { getPayloadClient, getSessionUser } from '@/infrastructure/auth/session'
import { createAppContext } from '@/infrastructure/container'

const sessionUser = cache(getSessionUser)

/** Signed-in user for this request, or a redirect to /login. */
export const requireUser = async () => (await sessionUser()) ?? redirect('/login')

/** Use-case context for this request, scoped to the signed-in user. Null without a session. */
export const findAppContext = cache(async (): Promise<AppContext | null> => {
  const user = await sessionUser()
  return user && createAppContext(await getPayloadClient(), user)
})

/** `findAppContext` for pages: redirects to /login without a session. */
export const getAppContext = async (): Promise<AppContext> => (await findAppContext()) ?? redirect('/login')

/** Runs a read use case for a page, turning a missing entity into a 404. */
export const loadOrNotFound = async <T>(load: (ctx: AppContext) => Promise<T>): Promise<T> => {
  const ctx = await getAppContext()
  try {
    return await load(ctx)
  } catch (error) {
    if (isDomainError(error) && error.code === 'NOT_FOUND') notFound()
    throw error
  }
}
