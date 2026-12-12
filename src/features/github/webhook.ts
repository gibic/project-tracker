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
export const isValidSignature = (secret: string, rawBody: string, header: string | null): boolean => {
  if (!secret || !header?.startsWith('sha256=')) return false
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`)
  const actual = Buffer.from(header)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

const pullRequestPayload = z.object({
  action: z.string(),
  repository: z.object({ full_name: z.string() }),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string().nullable().optional(),
    state: z.enum(['open', 'closed']),
    merged: z.boolean().nullable().optional(),
    head: z.object({ ref: z.string() }),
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
    state: pr.state,
    merged: pr.merged === true,
    authorAssociation: pr.author_association,
  }
}
