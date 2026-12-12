import config from '@payload-config'
import { login, logout } from '@payloadcms/next/auth'
import { headers } from 'next/headers'
import { getPayload, type Payload } from 'payload'

import type { User } from '@/payload-types'

export const getPayloadClient = (): Promise<Payload> => getPayload({ config })

/** Reads the Payload auth cookie from the current request. */
export const getSessionUser = async (): Promise<User | null> => {
  const payload = await getPayloadClient()
  const { user } = await payload.auth({ headers: await headers() })
  return user ?? null
}

/**
 * Resolves a Payload user API key (Admin > Users > Enable API Key) to its user.
 * Used by non-browser clients such as MCP agents, which have no session cookie.
 */
export const getApiKeyUser = async (apiKey: string): Promise<User | null> => {
  if (!apiKey) return null
  const payload = await getPayloadClient()
  const { user } = await payload.auth({
    headers: new Headers({ Authorization: `users API-Key ${apiKey}` }),
  })
  return user ?? null
}

/** Loads a user by id with system privileges, for tokens already verified by the caller. */
export const getUserById = async (id: string): Promise<User | null> => {
  const payload = await getPayloadClient()
  const { docs } = await payload.find({
    collection: 'users',
    where: { id: { equals: Number(id) } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  // Same shape as `payload.auth()` users, which carry their collection slug.
  return docs[0] ? { ...docs[0], collection: 'users' } : null
}

/** Loads a user by email with system privileges, for integrations configured by the owner (the GitHub webhook). */
export const getUserByEmail = async (email: string): Promise<User | null> => {
  if (!email) return null
  const payload = await getPayloadClient()
  const { docs } = await payload.find({
    collection: 'users',
    where: { email: { equals: email.trim().toLowerCase() } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return docs[0] ? { ...docs[0], collection: 'users' } : null
}

/** Verifies credentials and sets the auth cookie. Throws on bad credentials. */
export const signIn = async (email: string, password: string): Promise<void> => {
  await login({ collection: 'users', config, email, password })
}

export const signOut = async (): Promise<void> => {
  await logout({ config })
}

export const hasAnyUser = async (): Promise<boolean> => {
  const payload = await getPayloadClient()
  const { totalDocs } = await payload.count({ collection: 'users' })
  return totalDocs > 0
}
