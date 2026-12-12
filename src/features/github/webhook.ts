import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

import type { PullRequestEvent } from '@/application/tasks/pullRequests'

/*
 * GitHub webhook plumbing: signature check and event parsing. The rules (which tasks, when they
 * are done) live in `application/tasks/pullRequests.ts`.
 */

/**
 * Checks `X-Hub-Signature-256` (`sha256=<hex HMAC of the raw body>`) against the shared secret,
 * in constant time. https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
 */
export const isValidSignature = (secret: string, rawBody: Uint8Array | string, header: string | null): boolean => {
  if (!secret || !header || !SIGNATURE_FORMAT.test(header)) return false
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`)
  const actual = Buffer.from(header)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/** What GitHub sends in `X-Hub-Signature-256`. Anything else is refused without reading the body. */
export const SIGNATURE_FORMAT = /^sha256=[0-9a-f]{64}$/

/**
 * Largest body read before the signature can be checked. GitHub allows 25 MB per payload, but a
 * pull_request payload is far smaller (the description alone is capped at 65,536 characters), and
 * this is what an unauthenticated caller can make the server hold per request.
 */
export const MAX_BODY_BYTES = 2 * 1024 * 1024

/**
 * Reads the body, giving up as soon as it passes `max` bytes, so a request without (or lying about)
 * Content-Length cannot make the server buffer an unbounded body. Null when it is too large.
 */
export const readBodyWithin = async (request: Request, max = MAX_BODY_BYTES): Promise<Uint8Array | null> => {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

const pullRequestPayload = z.object({
  action: z.string(),
  repository: z.object({ full_name: z.string(), default_branch: z.string() }),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string().nullable().optional(),
    state: z.enum(['open', 'closed']),
    merged: z.boolean().nullable().optional(),
    head: z.object({ ref: z.string() }),
    base: z.object({ ref: z.string() }),
    author_association: z.string(),
  }),
})

/** The event as the application needs it, or null when the payload is not a pull request event. */
export const parsePullRequestEvent = (payload: unknown): PullRequestEvent | null => {
  const parsed = pullRequestPayload.safeParse(payload)
  if (!parsed.success) return null
  const { action, repository, pull_request: pr } = parsed.data
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository.full_name)) return null
  return {
    action,
    repo: repository.full_name,
    number: pr.number,
    // Built here instead of taken from the payload, so the stored link can only point at GitHub.
    url: `https://github.com/${repository.full_name}/pull/${pr.number}`,
    title: pr.title,
    body: pr.body ?? '',
    branch: pr.head.ref,
    baseBranch: pr.base.ref,
    defaultBranch: repository.default_branch,
    state: pr.state,
    merged: pr.merged === true,
    authorAssociation: pr.author_association,
  }
}
