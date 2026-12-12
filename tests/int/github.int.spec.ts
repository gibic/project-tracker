import { createHmac } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { AppContext } from '@/application/context'
import type { User } from '@/payload-types'

import { POST } from '@/app/(integrations)/webhooks/github/route'
import { MAX_BODY_BYTES } from '@/features/github/webhook'
import { createProject } from '@/application/projects/useCases'
import { createTask, moveTask, updateTask } from '@/application/tasks/useCases'
import { createAppContext } from '@/infrastructure/container'
import config from '@/payload.config'

/*
 * Drives the real `/webhooks/github` route: signature check, the configured user, Payload storage
 * of the pull request links, and the status change on merge.
 */

const SECRET = 'test-webhook-secret'
let payload: Payload
const users: User[] = []
let owner: AppContext
let other: AppContext
const suffix = Date.now()

const deliver = (event: string, body: unknown, { secret = SECRET, signature }: { secret?: string; signature?: string } = {}) => {
  const raw = JSON.stringify(body)
  return POST(
    new Request('http://localhost/webhooks/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-hub-signature-256': signature ?? `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
      },
      body: raw,
    }),
  )
}

const pullRequest = (taskIds: string[], overrides: Record<string, unknown> = {}, action = 'opened') => ({
  action,
  repository: { full_name: 'gibic/laci-api', default_branch: 'main' },
  pull_request: {
    number: 42,
    html_url: 'https://github.com/gibic/laci-api/pull/42',
    title: 'Add tags',
    body: taskIds.map((id) => `tracker-task:${id}`).join('\n'),
    state: 'open',
    merged: false,
    head: { ref: 'feat/tags' },
    base: { ref: 'main' },
    author_association: 'OWNER',
    ...overrides,
  },
})

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  for (const name of ['owner', 'other']) {
    users.push(
      await payload.create({
        collection: 'users',
        data: { email: `gh-${name}-${suffix}@example.test`, password: 'test-password', name },
      }),
    )
  }
  owner = createAppContext(payload, users[0])
  other = createAppContext(payload, users[1])
  process.env.GITHUB_WEBHOOK_SECRET = SECRET
  process.env.GITHUB_WEBHOOK_USER_EMAIL = users[0].email
})

afterEach(() => {
  process.env.GITHUB_WEBHOOK_SECRET = SECRET
})

afterAll(async () => {
  delete process.env.GITHUB_WEBHOOK_SECRET
  delete process.env.GITHUB_WEBHOOK_USER_EMAIL
  if (!payload || users.length === 0) return
  const owners = { owner: { in: users.map((u) => u.id) } }
  for (const collection of ['notes', 'tasks', 'projects'] as const) await payload.delete({ collection, where: owners })
  await payload.delete({ collection: 'users', where: { id: { in: users.map((u) => u.id) } } })
})

describe('GitHub webhook route', () => {
  it('links the pull request, then marks the task done when it is merged', async () => {
    const project = await createProject(owner, { name: 'API', repo: 'https://github.com/gibic/laci-api' })
    const task = await createTask(owner, { projectId: project.id, title: 'Add tags', status: 'review' })

    const opened = await deliver('pull_request', pullRequest([task.id]))
    expect(opened.status).toBe(200)
    expect((await opened.json()).tasks).toEqual([{ taskId: task.id, result: 'linked', state: 'open' }])
    expect(await owner.tasks.findById(task.id)).toMatchObject({
      status: 'review',
      pullRequests: [{ repo: 'gibic/laci-api', number: 42, state: 'open', title: 'Add tags' }],
    })

    // Ordinary edits and moves keep the links.
    await updateTask(owner, task.id, { title: 'Add tags v2' })
    await moveTask(owner, { taskId: task.id, status: 'in_progress' })
    expect((await owner.tasks.findById(task.id))?.pullRequests).toHaveLength(1)

    const merged = await deliver('pull_request', pullRequest([task.id], { state: 'closed', merged: true }, 'closed'))
    expect((await merged.json()).tasks).toEqual([{ taskId: task.id, result: 'completed' }])
    const saved = await owner.tasks.findById(task.id)
    expect(saved).toMatchObject({ status: 'done', pullRequests: [{ number: 42, state: 'merged' }] })
    expect(saved?.completedAt).not.toBeNull()
  })

  it('skips ids that cannot exist and still handles the rest', async () => {
    const project = await createProject(owner, { name: 'API 2', repo: 'gibic/laci-api' })
    const task = await createTask(owner, { projectId: project.id, title: 'Real' })
    const response = await deliver('pull_request', pullRequest(['99999999999', task.id]))
    expect(response.status).toBe(200)
    expect((await response.json()).tasks).toEqual([
      { taskId: '99999999999', result: 'skipped', reason: 'no such task' },
      { taskId: task.id, result: 'linked', state: 'open' },
    ])
  })

  it('answers 500 when a task fails unexpectedly, after handling the others', async () => {
    const project = await createProject(owner, { name: 'API 3', repo: 'gibic/laci-api' })
    const broken = await createTask(owner, { projectId: project.id, title: 'Broken' })
    const fine = await createTask(owner, { projectId: project.id, title: 'Fine' })
    // A value the admin would refuse, written straight to the database: Payload's own validation
    // then fails on the next save, which is not a domain error.
    const { pool } = payload.db as unknown as { pool: { query: (sql: string, values: unknown[]) => Promise<unknown> } }
    await pool.query('UPDATE tasks SET acceptance_criteria = $1 WHERE id = $2', ['x'.repeat(5001), Number(broken.id)])

    const error = console.error
    console.error = () => {}
    try {
      const response = await deliver('pull_request', pullRequest([broken.id, fine.id]))
      expect(response.status).toBe(500)
      expect((await response.json()).tasks).toEqual([
        { taskId: broken.id, result: 'failed', reason: expect.stringMatching(/redeliver/) },
        { taskId: fine.id, result: 'linked', state: 'open' },
      ])
    } finally {
      console.error = error
    }
  })

  it("never touches another user's task", async () => {
    const theirs = await createProject(other, { name: 'Theirs', repo: 'gibic/laci-api' })
    const task = await createTask(other, { projectId: theirs.id, title: 'Private' })
    const response = await deliver('pull_request', pullRequest([task.id], { state: 'closed', merged: true }, 'closed'))
    expect((await response.json()).tasks).toEqual([{ taskId: task.id, result: 'skipped', reason: 'no such task' }])
    expect(await other.tasks.findById(task.id)).toMatchObject({ status: 'todo', pullRequests: [] })
  })

  it('refuses bad signatures and stays hidden when not configured', async () => {
    const body = pullRequest(['1'])
    expect((await deliver('pull_request', body, { secret: 'wrong' })).status).toBe(401)
    expect((await deliver('pull_request', body, { signature: 'sha256=00' })).status).toBe(401)
    const unsigned = new Request('http://localhost/webhooks/github', { method: 'POST', body: '{}', headers: { 'x-github-event': 'pull_request' } })
    expect((await POST(unsigned)).status).toBe(401)
    const huge = new Request('http://localhost/webhooks/github', {
      method: 'POST',
      body: '{}',
      headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${'0'.repeat(64)}`, 'content-length': String(26 * 1024 * 1024) },
    })
    expect((await POST(huge)).status).toBe(413)

    // A chunked body without Content-Length is cut off at the limit instead of read in full.
    const chunk = new Uint8Array(64 * 1024)
    let sent = 0
    const endless = new Request('http://localhost/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` },
      body: new ReadableStream({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
        },
      }),
      // @ts-expect-error Node needs this for a streamed body; not in the DOM types.
      duplex: 'half',
    })
    expect((await POST(endless)).status).toBe(413)
    expect(sent).toBeLessThanOrEqual(MAX_BODY_BYTES + 2 * chunk.byteLength)

    // A malformed signature is refused without touching the body.
    const untouched = new Request('http://localhost/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': 'sha256=not-hex' },
      body: new ReadableStream({
        pull() {
          throw new Error('body was read')
        },
      }),
      // @ts-expect-error Node needs this for a streamed body; not in the DOM types.
      duplex: 'half',
    })
    expect((await POST(untouched)).status).toBe(401)
    expect((await deliver('ping', { zen: 'hi' })).status).toBe(200)
    expect((await deliver('issues', { action: 'opened' })).status).toBe(202)
    delete process.env.GITHUB_WEBHOOK_SECRET
    expect((await deliver('pull_request', body)).status).toBe(404)
  })
})
