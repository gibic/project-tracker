import { applyPullRequestEvent } from '@/application/tasks/pullRequests'
import { isValidSignature, parsePullRequestEvent } from '@/features/github/webhook'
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

  const rawBody = await request.text()
  if (!isValidSignature(secret, rawBody, request.headers.get('x-hub-signature-256'))) {
    return Response.json({ error: 'invalid signature' }, { status: 401 })
  }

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
  return Response.json({ action: pullRequest.action, tasks: outcomes })
}
