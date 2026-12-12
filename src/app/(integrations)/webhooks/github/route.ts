import { applyPullRequestEvent } from '@/application/tasks/pullRequests'
import {
  isValidSignature,
  MAX_BODY_BYTES,
  parsePullRequestEvent,
  readBodyWithin,
  SIGNATURE_FORMAT,
} from '@/features/github/webhook'
import { getPayloadClient, getUserByEmail } from '@/infrastructure/auth/session'
import { createAppContext } from '@/infrastructure/container'

/*
 * GitHub webhook for `pull_request` events. Set it up per repository (Settings > Webhooks):
 * payload URL `<origin>/webhooks/github`, content type application/json, the secret in
 * GITHUB_WEBHOOK_SECRET, and the "Pull requests" event. It acts as the user in
 * GITHUB_WEBHOOK_USER_EMAIL, so it only ever sees and changes that user's tasks.
 *
 * The response lists what happened to each referenced task; GitHub shows it under
 * Recent Deliveries, which is where to look when a task was not updated.
 */

export const POST = async (request: Request): Promise<Response> => {
  const secret = process.env.GITHUB_WEBHOOK_SECRET
  // Off unless configured: no hint that the endpoint exists.
  if (!secret) return new Response('Not found', { status: 404 })

  // Cheap checks first, so an unsigned or oversized request is refused before its body is read.
  const signature = request.headers.get('x-hub-signature-256')
  if (!signature || !SIGNATURE_FORMAT.test(signature)) {
    return Response.json({ error: 'invalid signature' }, { status: 401 })
  }
  // GitHub always sends Content-Length; the read below enforces the limit whatever the header says.
  const declared = Number(request.headers.get('content-length'))
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
    return Response.json({ error: 'body too large or without Content-Length' }, { status: 413 })
  }
  const body = await readBodyWithin(request)
  if (!body) return Response.json({ error: 'body too large' }, { status: 413 })
  if (!isValidSignature(secret, body, signature)) {
    return Response.json({ error: 'invalid signature' }, { status: 401 })
  }
  const rawBody = new TextDecoder().decode(body)

  const event = request.headers.get('x-github-event')
  if (event === 'ping') return Response.json({ ok: true })
  if (event !== 'pull_request') return Response.json({ ignored: `event ${event ?? '(none)'}` }, { status: 202 })

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return Response.json({ error: 'body is not JSON; set the content type to application/json' }, { status: 400 })
  }
  const pullRequest = parsePullRequestEvent(payload)
  if (!pullRequest) return Response.json({ error: 'not a pull_request payload' }, { status: 400 })

  const user = await getUserByEmail(process.env.GITHUB_WEBHOOK_USER_EMAIL ?? '')
  if (!user) {
    console.error('[github-webhook] GITHUB_WEBHOOK_USER_EMAIL is unset or matches no user')
    return Response.json({ error: 'webhook user is not configured' }, { status: 500 })
  }

  const outcomes = await applyPullRequestEvent(createAppContext(await getPayloadClient(), user), pullRequest)
  // A failure answers 500 so the delivery shows as failed in GitHub; redelivering it is safe.
  const failed = outcomes.some((o) => o.result === 'failed')
  return Response.json({ action: pullRequest.action, tasks: outcomes }, { status: failed ? 500 : 200 })
}
