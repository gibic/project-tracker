import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { Payload, Where } from 'payload'

import type { OAuthRepository } from '@/application/ports/repositories'
import type { OAuthClient, OAuthGrant, TokenEndpointAuthMethod } from '@/domain/oauth/oauth'
import type { OauthClient as ClientDoc, OauthGrant as GrantDoc } from '@/payload-types'

import { sql } from '@payloadcms/db-postgres'
import { fromDbId, toDate, toDbId } from './shared'

/*
 * System-privileged on purpose: the token endpoint and bearer checks run before a user is
 * known. This is the only repository that bypasses access control (see OAuthRepository).
 */
const asSystem = { overrideAccess: true, depth: 0 } as const

/** Expired used-token rows deleted per token rotation; rotations happen far more often than rows expire. */
const USED_TOKEN_PRUNE_BATCH = 100

const toClient = (doc: ClientDoc): OAuthClient => ({
  id: fromDbId(doc.id),
  clientId: doc.clientId,
  name: doc.name,
  redirectUris: Array.isArray(doc.redirectUris) ? doc.redirectUris.map(String) : [],
  tokenEndpointAuthMethod: doc.tokenEndpointAuthMethod as TokenEndpointAuthMethod,
  secretHash: doc.secretHash ?? null,
  createdAt: new Date(doc.createdAt),
})

const toGrant = (doc: GrantDoc): OAuthGrant => ({
  id: fromDbId(doc.id),
  userId: fromDbId(doc.owner),
  client: fromDbId(doc.client),
  redirectUri: doc.redirectUri,
  codeChallenge: doc.codeChallenge,
  codeHash: doc.codeHash ?? null,
  codeExpiresAt: toDate(doc.codeExpiresAt),
  accessTokenHash: doc.accessTokenHash ?? null,
  accessTokenExpiresAt: toDate(doc.accessTokenExpiresAt),
  refreshTokenHash: doc.refreshTokenHash ?? null,
  refreshTokenExpiresAt: toDate(doc.refreshTokenExpiresAt),
})

const toGrantData = (data: Partial<Omit<OAuthGrant, 'id'>>) => {
  const { userId, client, codeExpiresAt, accessTokenExpiresAt, refreshTokenExpiresAt, ...rest } = data
  const iso = (date: Date | null | undefined) => (date === undefined ? undefined : (date?.toISOString() ?? null))
  return Object.fromEntries(
    Object.entries({
      ...rest,
      owner: userId === undefined ? undefined : toDbId(userId),
      client: client === undefined ? undefined : toDbId(client),
      codeExpiresAt: iso(codeExpiresAt),
      accessTokenExpiresAt: iso(accessTokenExpiresAt),
      refreshTokenExpiresAt: iso(refreshTokenExpiresAt),
    }).filter(([, value]) => value !== undefined),
  )
}

export const createPayloadOAuthRepository = (payload: Payload): OAuthRepository => ({
  async createClient(data) {
    const doc = await payload.create({ collection: 'oauth-clients', data, ...asSystem })
    return toClient(doc)
  },

  async findClient(clientId) {
    const { docs } = await payload.find({
      collection: 'oauth-clients',
      where: { clientId: { equals: clientId } },
      limit: 1,
      ...asSystem,
    })
    return docs[0] ? toClient(docs[0]) : null
  },

  async countClientsCreatedSince(since) {
    const { totalDocs } = await payload.count({
      collection: 'oauth-clients',
      where: { createdAt: { greater_than_equal: since.toISOString() } },
      overrideAccess: true,
    })
    return totalDocs
  },

  async createGrant(data) {
    const doc = await payload.create({
      collection: 'oauth-grants',
      data: toGrantData(data) as Omit<GrantDoc, 'id' | 'createdAt' | 'updatedAt'>,
      ...asSystem,
    })
    return toGrant(doc)
  },

  async findGrant(by) {
    const [field, value] = Object.entries(by)[0]
    const where: Where = { [field]: { equals: value } }
    const { docs } = await payload.find({ collection: 'oauth-grants', where, limit: 1, ...asSystem })
    return docs[0] ? toGrant(docs[0]) : null
  },

  // Raw SQL: Payload's update reads then writes, so two token requests could both pass a check on the
  // current hash. Here the check, the write and remembering the used credential are one statement, so
  // the request that loses always finds the credential already remembered.
  async rotateTokens(id, current, tokens, rememberUntil) {
    const db = (payload.db as unknown as PostgresAdapter).drizzle
    const [column, kind, value] =
      'codeHash' in current
        ? ['code_hash', 'code', current.codeHash]
        : ['refresh_token_hash', 'refresh', current.refreshTokenHash]
    const { rows } = await db.execute(sql`
      WITH rotated AS (
        UPDATE oauth_grants SET
          code_hash = NULL,
          code_expires_at = NULL,
          access_token_hash = ${tokens.accessTokenHash},
          access_token_expires_at = ${tokens.accessTokenExpiresAt.toISOString()},
          refresh_token_hash = ${tokens.refreshTokenHash},
          refresh_token_expires_at = ${tokens.refreshTokenExpiresAt.toISOString()},
          updated_at = now()
        WHERE id = ${toDbId(id)} AND ${sql.identifier(column)} = ${value}
        RETURNING id
      ), remembered AS (
        INSERT INTO oauth_used_tokens (grant_id, kind, token_hash, expires_at)
        SELECT id, ${kind}::enum_oauth_used_tokens_kind, ${value}, ${rememberUntil.toISOString()}::timestamptz
        FROM rotated
      ), forgotten AS (
        -- Expired rows of any grant, a batch per rotation, so abandoned grants' rows go too.
        DELETE FROM oauth_used_tokens
        WHERE id IN (
          SELECT id FROM oauth_used_tokens WHERE expires_at <= now()
          ORDER BY expires_at LIMIT ${USED_TOKEN_PRUNE_BATCH} FOR UPDATE SKIP LOCKED
        ) AND EXISTS (SELECT 1 FROM rotated)
      )
      SELECT id FROM rotated
    `)
    return rows.length > 0
  },

  // Raw SQL: `grant_id` is not a Payload field (see OAuthUsedTokens).
  async findGrantByUsedCredential(used) {
    const db = (payload.db as unknown as PostgresAdapter).drizzle
    const [kind, tokenHash] = 'codeHash' in used ? ['code', used.codeHash] : ['refresh', used.refreshTokenHash]
    const { rows } = await db.execute(sql`
      SELECT grant_id FROM oauth_used_tokens
      WHERE token_hash = ${tokenHash} AND kind = ${kind}::enum_oauth_used_tokens_kind
      LIMIT 1
    `)
    if (!rows[0]) return null
    const { docs } = await payload.find({
      collection: 'oauth-grants',
      where: { id: { equals: rows[0].grant_id } },
      limit: 1,
      ...asSystem,
    })
    return docs[0] ? toGrant(docs[0]) : null
  },

  // The grant's used credentials go with it: the foreign key cascades (see OAuthUsedTokens).
  async deleteGrant(id) {
    await payload.delete({ collection: 'oauth-grants', id: toDbId(id), ...asSystem })
  },
})
