import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { createProject, getProjectBoard, setProjectArchived } from '@/application/projects/useCases'
import { applyPullRequestEvent, type PullRequestEvent } from '@/application/tasks/pullRequests'
import { createTask, duplicateTask, updateTask } from '@/application/tasks/useCases'
import {
  findTaskReferences,
  githubRepoName,
  MAX_PULL_REQUESTS,
  MAX_REFERENCES,
  repoMatches,
  upsertPullRequest,
  type PullRequestLink,
} from '@/domain/tasks/pullRequests'
import { isValidSignature, parsePullRequestEvent, readBodyWithin } from '@/features/github/webhook'
import { createInMemoryContext } from './inMemoryContext'

describe('pull request rules', () => {
  it('finds tracker-task references, unique and capped', () => {
    expect(findTaskReferences('Fix tags (tracker-task:73)', 'Also Tracker-Task:5 and tracker-task:73', 'tracker-task:9-branch')).toEqual([
      '73',
      '5',
      '9',
    ])
    expect(findTaskReferences('see #73, task 73, tracker-task:', null, undefined)).toEqual([])
    expect(findTaskReferences('xtracker-task:1 tracker-task:12a')).toEqual([])
    const many = Array.from({ length: 15 }, (_, i) => `tracker-task:${i + 1}`).join(' ')
    expect(findTaskReferences(many)).toHaveLength(MAX_REFERENCES)
  })

  it('matches only the GitHub repository set on the project', () => {
    expect(githubRepoName('Gibic/Laci-API')).toBe('gibic/laci-api')
    expect(githubRepoName('https://github.com/gibic/laci-api.git')).toBe('gibic/laci-api')
    expect(githubRepoName('https://github.com/gibic/laci-api/')).toBe('gibic/laci-api')
    expect(githubRepoName('https://gitlab.com/gibic/laci-api')).toBeNull()
    expect(githubRepoName('')).toBeNull()
    expect(repoMatches('gibic/laci-api', 'gibic/LACI-api')).toBe(true)
    expect(repoMatches('gibic/laci-api', 'someone/laci-api')).toBe(false)
    expect(repoMatches('', 'gibic/laci-api')).toBe(false)
  })

  it('updates a link in place and keeps only the newest ones', () => {
    const link = (number: number, state: PullRequestLink['state'] = 'open'): PullRequestLink => ({
      repo: 'a/b',
      number,
      url: `https://github.com/a/b/pull/${number}`,
      title: `PR ${number}`,
      state,
    })
    const links = upsertPullRequest(upsertPullRequest([], link(1)), link(2))
    expect(upsertPullRequest(links, link(1, 'merged')).map((l) => [l.number, l.state])).toEqual([
      [1, 'merged'],
      [2, 'open'],
    ])
    // An older delivery cannot un-merge a link.
    const merged = upsertPullRequest(links, link(1, 'merged'))
    expect(upsertPullRequest(merged, { ...link(1, 'open'), title: 'old title' })).toBe(merged)
    let full: PullRequestLink[] = []
    for (let n = 1; n <= MAX_PULL_REQUESTS + 2; n++) full = upsertPullRequest(full, link(n))
    expect(full).toHaveLength(MAX_PULL_REQUESTS)
    expect(full[0].number).toBe(3)
  })
})

describe('applyPullRequestEvent', () => {
  const setup = async () => {
    const env = createInMemoryContext()
    const project = await createProject(env.ctx, { name: 'API', repo: 'gibic/laci-api' })
    const task = await createTask(env.ctx, { projectId: project.id, title: 'Add tags', status: 'review' })
    const event = (overrides: Partial<PullRequestEvent> = {}): PullRequestEvent => ({
      action: 'opened',
      repo: 'gibic/laci-api',
      number: 12,
      url: 'https://github.com/gibic/laci-api/pull/12',
      title: 'Add tags',
      body: `Implements tracker-task:${task.id}`,
      branch: 'feat/tags',
      baseBranch: 'main',
      defaultBranch: 'main',
      state: 'open',
      merged: false,
      authorAssociation: 'OWNER',
      ...overrides,
    })
    return { ...env, project, task, event }
  }

  it('links an opened pull request without changing the status', async () => {
    const { ctx, task, event, store } = await setup()
    expect(await applyPullRequestEvent(ctx, event())).toEqual([{ taskId: task.id, result: 'linked', state: 'open' }])
    const saved = store.tasks.get(task.id)!
    expect(saved.status).toBe('review')
    expect(saved.pullRequests).toEqual([
      { repo: 'gibic/laci-api', number: 12, url: 'https://github.com/gibic/laci-api/pull/12', title: 'Add tags', state: 'open' },
    ])
  })

  it('marks the task done when the pull request is merged, once', async () => {
    const { ctx, task, event, store } = await setup()
    await applyPullRequestEvent(ctx, event())
    const merged = event({ action: 'closed', state: 'closed', merged: true, title: 'Add tags (final)' })
    expect(await applyPullRequestEvent(ctx, merged)).toEqual([{ taskId: task.id, result: 'completed' }])
    const saved = store.tasks.get(task.id)!
    expect(saved.status).toBe('done')
    expect(saved.completedAt).not.toBeNull()
    expect(saved.pullRequests).toHaveLength(1)
    expect(saved.pullRequests[0]).toMatchObject({ state: 'merged', title: 'Add tags (final)' })
    // A manual redelivery only refreshes the link.
    expect(await applyPullRequestEvent(ctx, merged)).toEqual([{ taskId: task.id, result: 'linked', state: 'merged' }])
  })

  it('does not finish a task referenced only after the merge', async () => {
    const { ctx, task, event, store } = await setup()
    // GitHub sends `edited` with merged: true when a merged pull request's description changes.
    const edited = event({ action: 'edited', state: 'closed', merged: true })
    expect(await applyPullRequestEvent(ctx, edited)).toEqual([{ taskId: task.id, result: 'linked', state: 'merged' }])
    expect(store.tasks.get(task.id)).toMatchObject({ status: 'review', pullRequests: [{ state: 'merged' }] })
  })

  it('only finishes a task when the pull request is merged into the default branch', async () => {
    const { ctx, task, event, store } = await setup()
    const stacked = event({ action: 'closed', state: 'closed', merged: true, baseBranch: 'feat/base' })
    expect(await applyPullRequestEvent(ctx, stacked)).toEqual([{ taskId: task.id, result: 'linked', state: 'merged' }])
    expect(store.tasks.get(task.id)?.status).toBe('review')
  })

  it('ignores pull requests from authors without write access', async () => {
    const { ctx, task, event, store } = await setup()
    for (const authorAssociation of ['CONTRIBUTOR', 'NONE', 'FIRST_TIME_CONTRIBUTOR']) {
      const outcomes = await applyPullRequestEvent(ctx, event({ action: 'closed', state: 'closed', merged: true, authorAssociation }))
      expect(outcomes).toEqual([{ taskId: task.id, result: 'skipped', reason: expect.stringMatching(/not the owner/) }])
    }
    expect(store.tasks.get(task.id)).toMatchObject({ status: 'review', pullRequests: [] })
  })

  it('reports an unexpected failure on one task and goes on with the others', async () => {
    const { ctx, project, task, event } = await setup()
    const second = await createTask(ctx, { projectId: project.id, title: 'Second' })
    // The lookup itself failing counts too, not just the update.
    const failing = {
      ...ctx,
      tasks: {
        ...ctx.tasks,
        findById: async (id: string) => {
          if (id === task.id) throw new Error('database went away')
          return ctx.tasks.findById(id)
        },
      },
    }
    const error = console.error
    console.error = () => {}
    try {
      const outcomes = await applyPullRequestEvent(failing, event({ body: `tracker-task:${task.id} tracker-task:${second.id}` }))
      expect(outcomes).toEqual([
        { taskId: task.id, result: 'failed', reason: expect.stringMatching(/redeliver/) },
        { taskId: second.id, result: 'linked', state: 'open' },
      ])
    } finally {
      console.error = error
    }
  })

  it('records a pull request closed without merging, and leaves the status', async () => {
    const { ctx, task, event, store } = await setup()
    await applyPullRequestEvent(ctx, event({ action: 'closed', state: 'closed', merged: false }))
    expect(store.tasks.get(task.id)).toMatchObject({ status: 'review', pullRequests: [{ state: 'closed' }] })
  })

  it('ignores other repositories, unknown tasks, archived projects and other actions', async () => {
    const { ctx, project, task, event, store } = await setup()
    expect(await applyPullRequestEvent(ctx, event({ repo: 'someone/else', merged: true, state: 'closed', action: 'closed' }))).toEqual([
      { taskId: task.id, result: 'skipped', reason: expect.stringMatching(/repo/) },
    ])
    expect(await applyPullRequestEvent(ctx, event({ body: 'tracker-task:999' }))).toEqual([
      { taskId: '999', result: 'skipped', reason: 'no such task' },
    ])
    expect(await applyPullRequestEvent(ctx, event({ action: 'labeled' }))).toEqual([])
    await setProjectArchived(ctx, project.id, true)
    expect(await applyPullRequestEvent(ctx, event())).toEqual([
      { taskId: task.id, result: 'skipped', reason: 'the project is archived' },
    ])
    expect(store.tasks.get(task.id)).toMatchObject({ status: 'review', pullRequests: [] })
  })

  it('reads references from the branch name too', async () => {
    const { ctx, task, event } = await setup()
    const outcomes = await applyPullRequestEvent(ctx, event({ body: '', branch: `tracker-task:${task.id}-tags` }))
    expect(outcomes).toEqual([{ taskId: task.id, result: 'linked', state: 'open' }])
  })

  it('does not copy links to duplicates or to the next occurrence of a repeating task', async () => {
    const { ctx, project, event } = await setup()
    const repeating = await createTask(ctx, { projectId: project.id, title: 'Weekly', recurrence: 'weekly' })
    await applyPullRequestEvent(ctx, event({ body: `tracker-task:${repeating.id}` }))
    const copy = await duplicateTask(ctx, repeating.id)
    expect(copy.pullRequests).toEqual([])
    await updateTask(ctx, repeating.id, { status: 'done' })
    const next = (await getProjectBoard(ctx, project.id)).tasks.find((t) => t.title === 'Weekly' && t.status === 'todo')
    expect(next?.pullRequests).toEqual([])
  })
})

describe('GitHub webhook plumbing', () => {
  const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

  it('accepts only the signature made with the shared secret', () => {
    const body = '{"zen":"Keep it logically awesome."}'
    expect(isValidSignature('s3cret', body, sign('s3cret', body))).toBe(true)
    expect(isValidSignature('s3cret', new TextEncoder().encode(body), sign('s3cret', body))).toBe(true)
    expect(isValidSignature('s3cret', body, sign('s3cret', body).toUpperCase())).toBe(false)
    expect(isValidSignature('s3cret', body, sign('other', body))).toBe(false)
    expect(isValidSignature('s3cret', `${body} `, sign('s3cret', body))).toBe(false)
    expect(isValidSignature('s3cret', body, null)).toBe(false)
    expect(isValidSignature('s3cret', body, 'sha1=abc')).toBe(false)
    expect(isValidSignature('', body, sign('', body))).toBe(false)
  })

  it('parses a pull_request payload and rejects other shapes', () => {
    const event = parsePullRequestEvent({
      action: 'closed',
      repository: { full_name: 'gibic/laci-api', default_branch: 'main' },
      pull_request: {
        number: 12,
        html_url: 'javascript:alert(1)',
        title: 'Add tags',
        body: null,
        state: 'closed',
        merged: true,
        head: { ref: 'feat/tags' },
        base: { ref: 'main' },
        author_association: 'OWNER',
      },
    })
    expect(event).toEqual({
      action: 'closed',
      repo: 'gibic/laci-api',
      number: 12,
      url: 'https://github.com/gibic/laci-api/pull/12',
      title: 'Add tags',
      body: '',
      branch: 'feat/tags',
      baseBranch: 'main',
      defaultBranch: 'main',
      state: 'closed',
      merged: true,
      authorAssociation: 'OWNER',
    })
    expect(parsePullRequestEvent({ zen: 'hi' })).toBeNull()
    const valid = {
      action: 'opened',
      repository: { full_name: 'a/b', default_branch: 'main' },
      pull_request: {
        number: 1,
        title: 't',
        state: 'open',
        head: { ref: 'x' },
        base: { ref: 'main' },
        author_association: 'OWNER',
      },
    }
    expect(parsePullRequestEvent(valid)).not.toBeNull()
    expect(parsePullRequestEvent({ ...valid, repository: { full_name: 'a/b"><script>', default_branch: 'main' } })).toBeNull()
  })

  it('stops reading a body as soon as it passes the limit', async () => {
    const stream = (chunks: number) =>
      new Request('http://localhost/', {
        method: 'POST',
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < chunks; i++) controller.enqueue(new Uint8Array(10))
            controller.close()
          },
        }),
        // @ts-expect-error Node needs this for a streamed body; not in the DOM types.
        duplex: 'half',
      })
    expect((await readBodyWithin(stream(3), 30))?.byteLength).toBe(30)
    expect(await readBodyWithin(stream(4), 30)).toBeNull()
  })
})
