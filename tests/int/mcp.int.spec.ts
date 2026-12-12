import { createHash, randomUUID } from 'node:crypto'
import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { User } from '@/payload-types'

import { POST } from '@/app/(mcp)/mcp/route'
import { approveAuthorization, exchangeToken } from '@/application/oauth/useCases'
import { createProject } from '@/application/projects/useCases'
import { ACCESS_TOKEN_TTL_MS } from '@/domain/oauth/oauth'
import { createAppContext, createOAuthContext } from '@/infrastructure/container'
import { nodeOAuthCrypto } from '@/infrastructure/oauth/crypto'
import config from '@/payload.config'

/*
 * The `/mcp` route is the only gate between the internet and the agent tools. This drives the real
 * route handler with real tokens: OAuth access tokens (claude.ai, ChatGPT) and user API keys (Claude Code).
 */

let payload: Payload
const users: User[] = []
const apiKeys: string[] = []
const clientIds: string[] = []

const suffix = Date.now()
const REDIRECT = 'https://client.example.test/callback'
const VERIFIER = 'v'.repeat(43)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

const listProjects = (token?: string) =>
  POST(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }),
    }),
  )

/** Project names from a successful `list_projects` response (plain JSON or SSE-framed). */
const projectNames = async (response: Response): Promise<string[]> => {
  const raw = await response.text()
  const json = raw.startsWith('{') ? raw : raw.split('\n').find((l) => l.startsWith('data:'))!.slice(5)
  const { result } = JSON.parse(json)
  return JSON.parse(result.content[0].text).map((p: { name: string }) => p.name)
}

/** A fresh client and an authorization code for `user`, through the real consent step. */
const authorizationCode = async (user: User) => {
  const ctx = createOAuthContext(payload)
  // Created through the repository: the public registration endpoint is capped per hour for the whole app.
  const client = await ctx.oauth.createClient({
    clientId: `ptc_test_${randomUUID()}`,
    name: 'Test client',
    redirectUris: [REDIRECT],
    tokenEndpointAuthMethod: 'none',
    secretHash: null,
  })
  clientIds.push(client.id)
  const redirect = await approveAuthorization(ctx, String(user.id), {
    client_id: client.clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
  })
  return { ctx, clientId: client.clientId, code: new URL(redirect).searchParams.get('code')! }
}

const redeemCode = ({ ctx, clientId, code }: Awaited<ReturnType<typeof authorizationCode>>) =>
  exchangeToken(ctx, { grant_type: 'authorization_code', code, code_verifier: VERIFIER }, { clientId })

/** An OAuth access token for `user`, through the real consent and token exchange. */
const oauthToken = async (user: User): Promise<string> =>
  (await redeemCode(await authorizationCode(user))).access_token

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  for (const name of ['alice', 'bob']) {
    const apiKey = randomUUID()
    const user = await payload.create({
      collection: 'users',
      data: { email: `mcp-${name}-${suffix}@example.test`, password: 'test-password', name, enableAPIKey: true, apiKey },
    })
    users.push(user)
    apiKeys.push(apiKey)
    await createProject(createAppContext(payload, user), { name: `${name} project ${suffix}` })
  }
})

afterAll(async () => {
  if (!payload) return
  // Deleting a client also deletes its grants (OAuthClients beforeDelete hook).
  for (const id of clientIds) await payload.delete({ collection: 'oauth-clients', id: Number(id) })
  if (users.length === 0) return
  await payload.delete({ collection: 'projects', where: { owner: { in: users.map((u) => u.id) } } })
  await payload.delete({ collection: 'users', where: { id: { in: users.map((u) => u.id) } } })
})

describe('MCP endpoint authentication', () => {
  it('challenges requests without a valid token so clients can start OAuth', async () => {
    const metadata = 'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"'

    const anonymous = await listProjects()
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('www-authenticate')).toBe(`Bearer ${metadata}`)

    // An unknown API key and an unknown OAuth token are both refused as invalid tokens.
    for (const token of [randomUUID(), nodeOAuthCrypto.randomToken('pta_')]) {
      const response = await listProjects(token)
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe(`Bearer ${metadata}, error="invalid_token"`)
    }
  })

  it('refuses an expired OAuth access token', async () => {
    const ctx = createOAuthContext(payload)
    const token = await oauthToken(users[0])
    const grant = await ctx.oauth.findGrant({ accessTokenHash: nodeOAuthCrypto.hash(token) })
    await payload.update({
      collection: 'oauth-grants',
      id: Number(grant!.id),
      data: { accessTokenExpiresAt: new Date(Date.now() - ACCESS_TOKEN_TTL_MS).toISOString() },
      overrideAccess: true,
    })

    expect((await listProjects(token)).status).toBe(401)
  })

  // The check of the presented code or refresh token and the write of the new pair are one SQL statement.
  // The same for codes is in 'OAuth reuse detection' below.
  it('lets one of two parallel refreshes with the same token win, then revokes the grant', async () => {
    const authorized = await authorizationCode(users[0])
    const tokens = await redeemCode(authorized)
    const refresh = () =>
      exchangeToken(
        authorized.ctx,
        { grant_type: 'refresh_token', refresh_token: tokens.refresh_token },
        { clientId: authorized.clientId },
      )
    const refreshes = await Promise.allSettled([refresh(), refresh()])
    expect(refreshes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(refreshes.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: /already used/ } })

    const winner = refreshes.find((r) => r.status === 'fulfilled')!.value
    expect((await listProjects(winner.access_token)).status).toBe(401)
    expect((await listProjects(tokens.access_token)).status).toBe(401)
  })

  it('acts as the API key owner, and only sees their data', async () => {
    const response = await listProjects(apiKeys[1])
    expect(response.status).toBe(200)
    expect(await projectNames(response)).toEqual([`bob project ${suffix}`])
  })

  it('acts as the user who approved the OAuth token, and only sees their data', async () => {
    const response = await listProjects(await oauthToken(users[0]))
    expect(response.status).toBe(200)
    expect(await projectNames(response)).toEqual([`alice project ${suffix}`])
  })
})

describe('OAuth reuse detection', () => {
  const refreshToken = (ctx: ReturnType<typeof createOAuthContext>, clientId: string, refresh_token: string) =>
    exchangeToken(ctx, { grant_type: 'refresh_token', refresh_token }, { clientId })

  /** Used credentials remembered for the grants of one client (raw SQL: the collection has no read access). */
  const usedTokens = async (clientId: string) => {
    const { rows } = await (payload.db as unknown as PostgresAdapter).drizzle.execute(sql`
      SELECT u.grant_id, u.kind FROM oauth_used_tokens u
      JOIN oauth_grants g ON g.id = u.grant_id JOIN oauth_clients c ON c.id = g.client_id
      WHERE c.client_id = ${clientId} ORDER BY u.id
    `)
    return rows as { grant_id: number; kind: string }[]
  }

  it('revokes the grant when an earlier refresh token is presented again', async () => {
    const authorization = await authorizationCode(users[0])
    const { ctx, clientId } = authorization
    const first = await redeemCode(authorization)
    const second = await refreshToken(ctx, clientId, first.refresh_token)
    expect((await usedTokens(clientId)).map((t) => t.kind)).toEqual(['code', 'refresh'])
    expect((await listProjects(second.access_token)).status).toBe(200)

    await expect(refreshToken(ctx, clientId, first.refresh_token)).rejects.toMatchObject({
      code: 'invalid_grant',
      message: expect.stringMatching(/already used/),
    })
    expect((await listProjects(second.access_token)).status).toBe(401)
    await expect(refreshToken(ctx, clientId, second.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(await usedTokens(clientId)).toEqual([])
  })

  it('lets one of two parallel code exchanges win, then revokes the grant', async () => {
    const authorization = await authorizationCode(users[0])
    const results = await Promise.allSettled([redeemCode(authorization), redeemCode(authorization)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: /already used/ } })
    const { access_token } = results.find((r) => r.status === 'fulfilled')!.value
    expect((await listProjects(access_token)).status).toBe(401)
  })

  const db = () => (payload.db as unknown as PostgresAdapter).drizzle
  const grantOf = async (clientId: string) => {
    const client = (await createOAuthContext(payload).oauth.findClient(clientId))!
    const { docs } = await payload.find({
      collection: 'oauth-grants',
      where: { client: { equals: Number(client.id) } },
      overrideAccess: true,
    })
    return docs[0].id
  }

  // Older deployments (a rollback) and raw SQL know nothing of this table: the foreign key cascades.
  it('lets any grant delete take its remembered credentials along', async () => {
    const authorization = await authorizationCode(users[0])
    const { ctx, clientId } = authorization
    await refreshToken(ctx, clientId, (await redeemCode(authorization)).refresh_token)
    const grantId = await grantOf(clientId)
    expect(await usedTokens(clientId)).toHaveLength(2)

    await db().execute(sql`DELETE FROM oauth_grants WHERE id = ${grantId}`)
    const { rows } = await db().execute(sql`SELECT count(*)::int AS n FROM oauth_used_tokens WHERE grant_id = ${grantId}`)
    expect(rows[0].n).toBe(0)
  })

  // A slow rotation holds the grant row; a revocation in the meantime must still succeed afterwards.
  it('revokes a grant whose token is being refreshed at the same moment', async () => {
    const authorization = await authorizationCode(users[0])
    const { ctx, clientId } = authorization
    const tokens = await redeemCode(authorization)
    const grantId = await grantOf(clientId)
    await db().execute(
      sql.raw(`
        CREATE FUNCTION slow_grant_update() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.5); RETURN NEW; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER slow_grant_update AFTER UPDATE ON oauth_grants
          FOR EACH ROW WHEN (NEW.id = ${Number(grantId)}) EXECUTE FUNCTION slow_grant_update();
      `),
    )
    try {
      const refreshing = refreshToken(ctx, clientId, tokens.refresh_token)
      await new Promise((resolve) => setTimeout(resolve, 150))
      await ctx.oauth.deleteGrant(String(grantId))
      const refreshed = await refreshing
      expect((await listProjects(refreshed.access_token)).status).toBe(401)
    } finally {
      await db().execute(sql.raw(`DROP TRIGGER slow_grant_update ON oauth_grants; DROP FUNCTION slow_grant_update();`))
    }
    const { rows } = await db().execute(
      sql`SELECT (SELECT count(*)::int FROM oauth_grants WHERE id = ${grantId}) AS grants,
                 (SELECT count(*)::int FROM oauth_used_tokens WHERE grant_id = ${grantId}) AS used`,
    )
    expect(rows[0]).toEqual({ grants: 0, used: 0 })
  })

  it('prunes expired remembered credentials of other grants on a rotation', async () => {
    const stale = await authorizationCode(users[1])
    await redeemCode(stale)
    const staleGrant = await grantOf(stale.clientId)
    await db().execute(sql`
      UPDATE oauth_used_tokens SET expires_at = now() - interval '1 minute' WHERE grant_id = ${staleGrant}
    `)

    const active = await authorizationCode(users[0])
    await refreshToken(active.ctx, active.clientId, (await redeemCode(active)).refresh_token)
    const { rows } = await db().execute(sql`SELECT count(*)::int AS n FROM oauth_used_tokens WHERE grant_id = ${staleGrant}`)
    expect(rows[0].n).toBe(0)
  })

  it('deletes remembered credentials with their grant when the client is deleted', async () => {
    const authorization = await authorizationCode(users[1])
    const { ctx, clientId } = authorization
    await refreshToken(ctx, clientId, (await redeemCode(authorization)).refresh_token)
    const [{ grant_id }] = await usedTokens(clientId)

    const client = (await ctx.oauth.findClient(clientId))!
    await payload.delete({ collection: 'oauth-clients', id: Number(client.id) })
    clientIds.splice(clientIds.indexOf(client.id), 1)

    const { rows } = await (payload.db as unknown as PostgresAdapter).drizzle.execute(
      sql`SELECT count(*)::int AS n FROM oauth_used_tokens WHERE grant_id = ${grant_id}`,
    )
    expect(rows[0].n).toBe(0)
  })
})
