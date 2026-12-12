import { describe, expect, it } from 'vitest'

import type { OAuthContext } from '@/application/context'
import type { OAuthRepository } from '@/application/ports/repositories'
import type { OAuthClient, OAuthGrant } from '@/domain/oauth/oauth'

import {
  type ClientCredentials,
  approveAuthorization,
  authenticateAccessToken,
  denyAuthorization,
  exchangeToken,
  registerClient,
  validateAuthorizationRequest,
} from '@/application/oauth/useCases'
import {
  CLIENT_REGISTRATION_WINDOW_MS,
  CLIENT_REGISTRATIONS_PER_HOUR,
  OAuthError,
  USED_TOKEN_RETENTION_MS,
  validateRedirectUri,
} from '@/domain/oauth/oauth'
import { readClientCredentials } from '@/features/oauth/http'
import { safeNextPath } from '@/features/oauth/params'
import { nodeOAuthCrypto } from '@/infrastructure/oauth/crypto'

const createInMemoryOAuth = () => {
  let seq = 0
  const clients = new Map<string, OAuthClient>()
  const grants = new Map<string, OAuthGrant>()
  const used = new Map<string, { grantId: string; until: Date }>()
  const clock = { current: new Date('2026-11-05T09:00:00.000Z') }

  const oauth: OAuthRepository = {
    async createClient(data) {
      const client = { ...data, id: String(++seq), createdAt: new Date(clock.current) }
      clients.set(client.id, client)
      return client
    },
    async findClient(clientId) {
      return [...clients.values()].find((c) => c.clientId === clientId) ?? null
    },
    async countClientsCreatedSince(since) {
      return [...clients.values()].filter((c) => c.createdAt >= since).length
    },
    async createGrant(data) {
      const grant = { ...data, id: String(++seq) }
      grants.set(grant.id, grant)
      return grant
    },
    async findGrant(by) {
      const [field, value] = Object.entries(by)[0] as [keyof OAuthGrant, string]
      return [...grants.values()].find((g) => g[field] === value) ?? null
    },
    async rotateTokens(id, current, tokens, rememberUntil) {
      const grant = grants.get(id)
      const [field, value] = Object.entries(current)[0] as [keyof OAuthGrant, string]
      if (!grant || grant[field] !== value) return false
      grants.set(id, { ...grant, ...tokens, codeHash: null, codeExpiresAt: null })
      for (const [hash, entry] of used) {
        if (entry.grantId === id && entry.until <= clock.current) used.delete(hash)
      }
      used.set(`${field}:${value}`, { grantId: id, until: rememberUntil })
      return true
    },
    async findGrantByUsedCredential(credential) {
      const [field, value] = Object.entries(credential)[0]
      const entry = used.get(`${field}:${value}`)
      return entry ? (grants.get(entry.grantId) ?? null) : null
    },
    async deleteGrant(id) {
      grants.delete(id)
      for (const [hash, entry] of used) if (entry.grantId === id) used.delete(hash)
    },
  }

  const ctx: OAuthContext = { oauth, crypto: nodeOAuthCrypto, clock: { now: () => new Date(clock.current) } }
  const advance = (ms: number) => (clock.current = new Date(clock.current.getTime() + ms))
  return { ctx, grants, used, advance }
}

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const VERIFIER = 'a'.repeat(43)
const CHALLENGE = nodeOAuthCrypto.pkceChallenge(VERIFIER)

/** Registers a client and runs the consent step; returns the code and everything needed to redeem it. */
const authorize = async (method: 'none' | 'client_secret_post' = 'none') => {
  const env = createInMemoryOAuth()
  const registration = await registerClient(env.ctx, {
    client_name: 'Claude',
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: method,
  })
  const params = {
    client_id: registration.client_id,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
  }
  const redirect = new URL(await approveAuthorization(env.ctx, '42', params))
  const credentials: ClientCredentials = { clientId: registration.client_id, clientSecret: registration.client_secret }
  return { ...env, registration, params, redirect, code: redirect.searchParams.get('code')!, credentials }
}

const refreshWith = (env: Awaited<ReturnType<typeof authorize>>, refresh_token: string) =>
  exchangeToken(env.ctx, { grant_type: 'refresh_token', refresh_token }, env.credentials)

const redeem = (env: Awaited<ReturnType<typeof authorize>>, overrides: Record<string, string> = {}) =>
  exchangeToken(
    env.ctx,
    { grant_type: 'authorization_code', code: env.code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...overrides },
    env.credentials,
  )

describe('oauth registration', () => {
  it('issues a secret only to confidential clients', async () => {
    const { ctx } = createInMemoryOAuth()
    const publicClient = await registerClient(ctx, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    const confidential = await registerClient(ctx, { redirect_uris: [REDIRECT] })
    expect(publicClient.client_secret).toBeUndefined()
    expect(confidential.client_secret).toMatch(/^pts_/)
    expect(confidential.token_endpoint_auth_method).toBe('client_secret_basic')
  })

  it('caps registrations per hour', async () => {
    const { ctx, advance } = createInMemoryOAuth()
    const register = () => registerClient(ctx, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    for (let i = 0; i < CLIENT_REGISTRATIONS_PER_HOUR; i++) await register()
    await expect(register()).rejects.toMatchObject({ code: 'temporarily_unavailable' })
    advance(CLIENT_REGISTRATION_WINDOW_MS + 1)
    await expect(register()).resolves.toMatchObject({ client_id: expect.stringMatching(/^ptc_/) })
  })

  it('accepts https, loopback http and private-use schemes only', () => {
    expect(validateRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect')).toBeTruthy()
    expect(validateRedirectUri('http://localhost:53682/callback')).toBeTruthy()
    expect(validateRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback')).toBeTruthy()
    expect(() => validateRedirectUri('http://evil.example/cb')).toThrow(OAuthError)
    expect(() => validateRedirectUri('javascript:alert(1)')).toThrow(OAuthError)
    expect(() => validateRedirectUri('https://a.example/cb#frag')).toThrow(OAuthError)
  })
})

describe('client credentials', () => {
  const basic = (value: string) =>
    new Request('https://app.example/oauth/token', {
      headers: { Authorization: `Basic ${Buffer.from(value).toString('base64')}` },
    })

  it('decodes form-encoded Basic parts and keeps malformed ones as sent', () => {
    expect(readClientCredentials(basic('ptc_a:p%2Bs'), {})).toEqual({ clientId: 'ptc_a', clientSecret: 'p+s' })
    expect(readClientCredentials(basic('ptc_a:100%'), {})).toEqual({ clientId: 'ptc_a', clientSecret: '100%' })
  })
})

describe('post-login redirect', () => {
  it('keeps same-origin paths and refuses anything a browser would send elsewhere', () => {
    expect(safeNextPath('/oauth/authorize?client_id=a&state=b')).toBe('/oauth/authorize?client_id=a&state=b')
    expect(safeNextPath('/notes/1#top')).toBe('/notes/1#top')
    for (const value of ['//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', 'https://evil.com', '', undefined]) {
      expect(safeNextPath(value)).toBe('/')
    }
  })
})

describe('oauth authorization', () => {
  it('redirects back with a code and the original state', async () => {
    const { redirect } = await authorize()
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT)
    expect(redirect.searchParams.get('code')).toMatch(/^ptk_/)
    expect(redirect.searchParams.get('state')).toBe('xyz')
  })

  it('rejects unregistered redirect URIs and missing PKCE', async () => {
    const { ctx, params } = await authorize()
    await expect(
      validateAuthorizationRequest(ctx, { ...params, redirect_uri: 'https://evil.example/cb' }),
    ).rejects.toThrow(/redirect_uri/)
    await expect(validateAuthorizationRequest(ctx, { ...params, code_challenge_method: 'plain' })).rejects.toThrow(
      /PKCE/,
    )
    await expect(validateAuthorizationRequest(ctx, { ...params, client_id: 'ptc_unknown' })).rejects.toThrow(
      /Unknown client/,
    )
  })

  it('returns access_denied when the user declines', async () => {
    const { ctx, params } = await authorize()
    const url = new URL(await denyAuthorization(ctx, params))
    expect(url.searchParams.get('error')).toBe('access_denied')
    expect(url.searchParams.get('state')).toBe('xyz')
  })
})

describe('oauth tokens', () => {
  it('exchanges a code once, with the right verifier, for a working access token', async () => {
    const env = await authorize()
    await expect(redeem(env, { code_verifier: 'b'.repeat(43) })).rejects.toThrow(/code_verifier/)

    const tokens = await redeem(env)
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' })
    expect(await authenticateAccessToken(env.ctx, tokens.access_token)).toBe('42')

    await expect(redeem(env)).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('stores only hashes', async () => {
    const env = await authorize()
    const tokens = await redeem(env)
    const stored = JSON.stringify([...env.grants.values()])
    expect(stored).not.toContain(tokens.access_token)
    expect(stored).not.toContain(tokens.refresh_token)
  })

  it('expires codes and access tokens', async () => {
    const env = await authorize()
    env.advance(11 * 60 * 1000)
    await expect(redeem(env)).rejects.toThrow(/expired/)

    const fresh = await authorize()
    const tokens = await redeem(fresh)
    fresh.advance(61 * 60 * 1000)
    expect(await authenticateAccessToken(fresh.ctx, tokens.access_token)).toBeNull()
  })

  it('rotates refresh tokens', async () => {
    const env = await authorize()
    const first = await redeem(env)
    const refresh = (token: string) =>
      exchangeToken(env.ctx, { grant_type: 'refresh_token', refresh_token: token }, env.credentials)

    const second = await refresh(first.refresh_token)
    expect(await authenticateAccessToken(env.ctx, second.access_token)).toBe('42')
    expect(await authenticateAccessToken(env.ctx, first.access_token)).toBeNull()
    await expect(refresh(first.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  // Two parallel uses of one code or refresh token are a reuse: the loser revokes the grant.
  it('lets only one of two parallel requests use the same code, then revokes the grant', async () => {
    const env = await authorize()
    const codes = await Promise.allSettled([redeem(env), redeem(env)])
    expect(codes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(codes.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: /already used/ } })
    const { access_token } = codes.find((r) => r.status === 'fulfilled')!.value
    expect(await authenticateAccessToken(env.ctx, access_token)).toBeNull()
  })

  it('lets only one of two parallel requests use the same refresh token, then revokes the grant', async () => {
    const env = await authorize()
    const { refresh_token } = await redeem(env)
    const refresh = () => exchangeToken(env.ctx, { grant_type: 'refresh_token', refresh_token }, env.credentials)
    const refreshes = await Promise.allSettled([refresh(), refresh()])
    expect(refreshes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(refreshes.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'invalid_grant', message: /already used/ },
    })
    const { access_token } = refreshes.find((r) => r.status === 'fulfilled')!.value
    expect(await authenticateAccessToken(env.ctx, access_token)).toBeNull()
  })

  it('revokes the grant when a used code is presented again with a valid request', async () => {
    const env = await authorize()
    const tokens = await redeem(env)
    await expect(redeem(env)).rejects.toMatchObject({ code: 'invalid_grant', message: /already used/ })
    expect(await authenticateAccessToken(env.ctx, tokens.access_token)).toBeNull()
    await expect(refreshWith(env, tokens.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(env.grants.size).toBe(0)
    expect(env.used.size).toBe(0)
  })

  // OAuth 2.1 section 4.1.3: otherwise someone holding only the code could cut off the real client.
  it('keeps the grant when a replayed code comes with a wrong verifier or from another client', async () => {
    const env = await authorize()
    const tokens = await redeem(env)
    await expect(redeem(env, { code_verifier: 'b'.repeat(43) })).rejects.toThrow(/code_verifier/)
    await expect(redeem(env, { redirect_uri: 'https://claude.ai/other' })).rejects.toThrow(/redirect_uri/)
    const other = await registerClient(env.ctx, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    await expect(redeem({ ...env, credentials: { clientId: other.client_id } })).rejects.toThrow(/is invalid/)
    expect(await authenticateAccessToken(env.ctx, tokens.access_token)).toBe('42')
  })

  it('revokes the grant when any earlier refresh token is presented again', async () => {
    const env = await authorize()
    const first = await redeem(env)
    const second = await refreshWith(env, first.refresh_token)
    const third = await refreshWith(env, second.refresh_token)
    await expect(refreshWith(env, first.refresh_token)).rejects.toMatchObject({
      code: 'invalid_grant',
      message: /already used/,
    })
    expect(await authenticateAccessToken(env.ctx, third.access_token)).toBeNull()
    await expect(refreshWith(env, third.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('does not let another client revoke a grant with its used refresh token', async () => {
    const env = await authorize()
    const first = await redeem(env)
    const second = await refreshWith(env, first.refresh_token)
    const other = await registerClient(env.ctx, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    await expect(
      exchangeToken(
        env.ctx,
        { grant_type: 'refresh_token', refresh_token: first.refresh_token },
        { clientId: other.client_id },
      ),
    ).rejects.toThrow(/is invalid/)
    expect(await authenticateAccessToken(env.ctx, second.access_token)).toBe('42')
  })

  it('remembers used credentials for USED_TOKEN_RETENTION_MS, then forgets them on the next rotation', async () => {
    const env = await authorize()
    const day = 24 * 60 * 60 * 1000
    const first = await redeem(env)
    const second = await refreshWith(env, first.refresh_token)
    env.advance(USED_TOKEN_RETENTION_MS - day)
    const third = await refreshWith(env, second.refresh_token)
    expect(env.used.size).toBe(3) // the code, first and second
    env.advance(2 * day)
    const fourth = await refreshWith(env, third.refresh_token)
    expect(env.used.size).toBe(2) // second and third; the code and first are past retention
    await expect(refreshWith(env, first.refresh_token)).rejects.toThrow('Refresh token is invalid')
    expect(await authenticateAccessToken(env.ctx, fourth.access_token)).toBe('42')
  })

  it('requires the secret of confidential clients and binds codes to their client', async () => {
    const env = await authorize('client_secret_post')
    await expect(redeem({ ...env, credentials: { clientId: env.credentials.clientId } })).rejects.toMatchObject({
      code: 'invalid_client',
    })

    const other = await registerClient(env.ctx, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    await expect(redeem({ ...env, credentials: { clientId: other.client_id } })).rejects.toMatchObject({
      code: 'invalid_grant',
    })
    expect((await redeem(env)).access_token).toMatch(/^pta_/)
  })

  it('ignores tokens that are not OAuth access tokens', async () => {
    const { ctx } = createInMemoryOAuth()
    expect(await authenticateAccessToken(ctx, 'some-api-key')).toBeNull()
  })
})
