import { createHash, randomUUID } from 'node:crypto'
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
  it('lets only one of two parallel requests use the same code or refresh token', async () => {
    const authorized = await authorizationCode(users[0])
    const codes = await Promise.allSettled([redeemCode(authorized), redeemCode(authorized)])
    expect(codes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])

    const tokens = codes.find((r) => r.status === 'fulfilled')!.value
    const refresh = () =>
      exchangeToken(
        authorized.ctx,
        { grant_type: 'refresh_token', refresh_token: tokens.refresh_token },
        { clientId: authorized.clientId },
      )
    const refreshes = await Promise.allSettled([refresh(), refresh()])
    expect(refreshes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])

    const winner = refreshes.find((r) => r.status === 'fulfilled')!.value
    expect((await listProjects(winner.access_token)).status).toBe(200)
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
