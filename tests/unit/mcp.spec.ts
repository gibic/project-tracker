import { createMcpHandler } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

import { moveTask } from '@/application/tasks/useCases'
import { mcpPolicyFromEnv, type McpPolicy } from '@/features/mcp/policy'
import { createMcpServer } from '@/features/mcp/server'
import { createInMemoryContext } from './inMemoryContext'

/** Drives the MCP server over its real HTTP handler, backed by in-memory repositories. */
const setup = (policy?: McpPolicy) => {
  const env = createInMemoryContext()
  const handler = createMcpHandler(() => createMcpServer(env.ctx, policy))
  let seq = 0

  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await handler.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
      }),
    )
    const raw = await response.text()
    // Responses may be framed as SSE (`data: {...}`) or plain JSON.
    const json = raw.startsWith('{') ? raw : raw.split('\n').find((l) => l.startsWith('data:'))!.slice(5)
    return JSON.parse(json)
  }

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { result, error } = await rpc('tools/call', { name, arguments: args })
    if (error) throw new Error(error.message)
    const text: string = result.content[0].text
    return { isError: Boolean(result.isError), text, data: result.isError ? null : tryJson(text) }
  }

  /** True when the call is refused, whether by input validation or by a business rule. */
  const refused = async (name: string, args: Record<string, unknown> = {}) => {
    try {
      return (await call(name, args)).isError
    } catch {
      return true
    }
  }

  return { ...env, rpc, call, refused }
}

const OWNER_POLICY: McpPolicy = { allowDone: true, allowDelete: true }

const tryJson = (text: string) => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

describe('mcp server', () => {
  it('lists the tools', async () => {
    const { rpc } = setup()
    const { result } = await rpc('tools/list')
    const names = result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(
      expect.arrayContaining(['create_project', 'create_task', 'move_task', 'create_note', 'update_note', 'get_dashboard', 'search']),
    )
  })

  it('searches projects, tasks and notes', async () => {
    const { call } = setup()
    const project = (await call('create_project', { name: 'Launch' })).data
    await call('create_task', { projectId: project.id, title: 'Launch party' })
    await call('create_note', { title: 'Ideas', body: 'Launch on a Tuesday' })

    const all = (await call('search', { query: 'launch' })).data
    expect(all.projects).toHaveLength(1)
    expect(all.tasks[0]).toMatchObject({ task: { title: 'Launch party' }, project: { name: 'Launch' } })
    expect(all.notes[0].note.title).toBe('Ideas')

    const notes = (await call('search', { query: 'launch', kinds: ['note'] })).data
    expect(notes).toMatchObject({ projects: [], tasks: [] })
    expect((await call('search', { query: 'launch', kinds: ['people'] })).isError).toBe(true)
  })

  it('creates a project, tasks and a linked note', async () => {
    const { call } = setup(OWNER_POLICY)
    const project = (await call('create_project', { name: 'Launch', color: 'sky' })).data
    const task = (await call('create_task', { projectId: project.id, title: 'Ship', dueDate: '2026-10-25' })).data
    expect(task).toMatchObject({ status: 'todo', priority: 'medium', dueDate: '2026-10-25T12:00:00.000Z' })

    const done = (await call('update_task', { taskId: task.id, status: 'done' })).data
    expect(done).toMatchObject({ title: 'Ship', status: 'done' })
    expect(done.completedAt).not.toBeNull()

    const note = (await call('create_note', { title: 'Plan', body: 'See [[Ship log]]', taskIds: [task.id] })).data
    const edited = (await call('update_note', { noteId: note.id, tags: ['Launch Plan'] })).data
    expect(edited).toMatchObject({ title: 'Plan', taskIds: [task.id], tags: ['launch-plan'] })

    const detail = (await call('get_note', { noteId: note.id })).data
    expect(detail.note.body).toBe('See [[Ship log]]')
    expect(detail.html).toBeUndefined()
    expect(detail.wikiLinks).toEqual([{ title: 'Ship log', noteId: null }])

    const board = (await call('get_project', { projectId: project.id })).data
    expect(board.project.progress).toMatchObject({ done: 1, total: 1 })
    expect(board.notesByTask[task.id].map((n: { title: string }) => n.title)).toEqual(['Plan'])
  })

  it('edits a task checklist', async () => {
    const { call } = setup()
    const project = (await call('create_project', { name: 'Launch' })).data
    const task = (await call('create_task', { projectId: project.id, title: 'Ship', checklist: ['Build'] })).data
    const added = (await call('add_checklist_item', { taskId: task.id, text: 'Test' })).data
    const [build, test] = added.checklist

    const moved = (await call('move_checklist_item', { taskId: task.id, itemId: test.id, afterId: build.id })).data
    expect(moved.checklist.map((i: { text: string }) => i.text)).toEqual(['Test', 'Build'])

    const checked = (await call('update_checklist_item', { taskId: task.id, itemId: build.id, done: true })).data
    expect(checked.checklist[1]).toMatchObject({ text: 'Build', done: true })

    const removed = (await call('delete_checklist_item', { taskId: task.id, itemId: test.id })).data
    expect(removed.checklist).toHaveLength(1)
    expect((await call('delete_checklist_item', { taskId: task.id, itemId: test.id })).isError).toBe(true)
  })

  it('returns business-rule failures as tool errors', async () => {
    const { call } = setup()
    const project = (await call('create_project', { name: 'Old' })).data
    await call('set_project_archived', { projectId: project.id, archived: true })

    const result = await call('create_task', { projectId: project.id, title: 'Nope' })
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/archived/) })
    expect(await call('get_note', { noteId: '404' })).toMatchObject({ isError: true, text: 'Note 404 was not found' })
  })

  it('tells agents to send due dates without a time', async () => {
    const { call, store } = setup()
    const project = (await call('create_project', { name: 'Dates' })).data
    const result = await call('create_task', { projectId: project.id, title: 'Late', dueDate: '2026-12-11T00:00:00+07:00' })
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/YYYY-MM-DD/) })
    expect(store.tasks.size).toBe(0)
  })

  it('keeps done and deletes for the owner by default', async () => {
    const { rpc, call, refused, store } = setup()
    const { result } = await rpc('tools/list')
    const names: string[] = result.tools.map((t: { name: string }) => t.name)
    expect(names.filter((n) => n.startsWith('delete_'))).toEqual(['delete_checklist_item'])

    const project = (await call('create_project', { name: 'Agents' })).data
    const task = (await call('create_task', { projectId: project.id, title: 'Build it' })).data

    expect(await refused('update_task', { taskId: task.id, status: 'done' })).toBe(true)
    expect(await refused('move_task', { taskId: task.id, status: 'done' })).toBe(true)
    expect(await refused('create_task', { projectId: project.id, title: 'Sneaky', status: 'done' })).toBe(true)
    expect([...store.tasks.values()].map((t) => t.status)).toEqual(['todo'])

    const reviewed = (await call('move_task', { taskId: task.id, status: 'review' })).data
    expect(reviewed).toMatchObject({ status: 'review', completedAt: null })

    const board = (await call('get_project', { projectId: project.id })).data
    expect(board.project.progress).toMatchObject({ done: 0, total: 1, byStatus: { review: 1 } })
    const dashboard = (await call('get_dashboard')).data
    expect(dashboard.inReview.map((t: { title: string }) => t.title)).toEqual(['Build it'])
  })

  it('keeps done tasks done for agents unless the owner opts in', async () => {
    for (const policy of [undefined, OWNER_POLICY]) {
      const { ctx, call, refused, store } = setup(policy)
      const project = (await call('create_project', { name: 'Shipped' })).data
      const task = (await call('create_task', { projectId: project.id, title: 'Approved' })).data
      // The owner marks it done in the workspace.
      const done = await moveTask(ctx, { taskId: task.id, status: 'done' })
      const reopens = [
        ['move_task', 'todo'],
        ['move_task', 'in_progress'],
        ['move_task', 'review'],
        ['update_task', 'todo'],
        ['update_task', 'review'],
      ] as const

      if (!policy) {
        for (const [tool, status] of reopens) expect(await refused(tool, { taskId: task.id, status })).toBe(true)
        expect(store.tasks.get(task.id)).toMatchObject({ status: 'done', completedAt: done.completedAt })
        const { text } = await call('move_task', { taskId: task.id, status: 'review' })
        expect(text).toMatch(/Only the owner can reopen it/)
        // Other fields of a done task stay editable.
        expect((await call('update_task', { taskId: task.id, title: 'Approved, notes added' })).data).toMatchObject({
          title: 'Approved, notes added',
          status: 'done',
        })
      } else {
        expect((await call('move_task', { taskId: task.id, status: 'review' })).data).toMatchObject({
          status: 'review',
          completedAt: null,
        })
      }
    }
  })

  it('lets agents finish and delete when the owner opts in', async () => {
    const { rpc, call } = setup(OWNER_POLICY)
    const { result } = await rpc('tools/list')
    const names = result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(expect.arrayContaining(['delete_project', 'delete_task', 'delete_note']))

    const project = (await call('create_project', { name: 'Trusted' })).data
    const task = (await call('create_task', { projectId: project.id, title: 'Ship' })).data
    expect((await call('move_task', { taskId: task.id, status: 'done' })).data).toMatchObject({ status: 'done' })
    expect((await call('delete_task', { taskId: task.id })).isError).toBe(false)
  })

  it('reads the policy from the environment, restricted unless set to true', () => {
    expect(mcpPolicyFromEnv({})).toEqual({ allowDone: false, allowDelete: false })
    expect(mcpPolicyFromEnv({ MCP_ALLOW_DONE: '1', MCP_ALLOW_DELETE: 'yes' })).toEqual({ allowDone: false, allowDelete: false })
    expect(mcpPolicyFromEnv({ MCP_ALLOW_DONE: 'true', MCP_ALLOW_DELETE: 'true' })).toEqual({ allowDone: true, allowDelete: true })
  })

  it('returns a task brief with how to work on it', async () => {
    const { call } = setup()
    const project = (await call('create_project', { name: 'API', repo: 'gibic/laci-api' })).data
    expect(project.repo).toBe('gibic/laci-api')
    const task = (
      await call('create_task', {
        projectId: project.id,
        title: 'Add tags',
        description: 'Tag bookmarks',
        acceptanceCriteria: '- filter by tag',
      })
    ).data
    await call('create_note', { title: 'Spec', body: 'Details', tags: ['spec'], projectIds: [project.id] })

    const brief = (await call('get_task_brief', { taskId: task.id })).data
    expect(brief).toMatchObject({
      reference: `tracker-task:${task.id}`,
      project: { repo: 'gibic/laci-api' },
      task: { acceptanceCriteria: '- filter by tag' },
      readiness: { ready: true, missing: [], notSet: [], blocked: false },
    })
    expect(brief.specs.map((n: { body: string }) => n.body)).toEqual(['Details'])
    expect(brief.howToWork.at(-1)).toMatch(/move the task to review/)
    expect(brief.howToWork.join(' ')).toContain(`tracker-task:${task.id}`)

    const cleared = (await call('update_task', { taskId: task.id, acceptanceCriteria: '' })).data
    expect(cleared.acceptanceCriteria).toBe('')
    const vague = (await call('get_task_brief', { taskId: task.id })).data
    expect(vague.readiness.missing).toEqual(['acceptanceCriteria'])
    expect(vague.howToWork[0]).toMatch(/Ask the owner/)
  })

  it('links blockers across projects and warns agents about blocked tasks', async () => {
    const { call } = setup()
    const backend = (await call('create_project', { name: 'Backend' })).data
    const web = (await call('create_project', { name: 'Web' })).data
    const api = (await call('create_task', { projectId: backend.id, title: 'API' })).data
    const page = (
      await call('create_task', { projectId: web.id, title: 'Page', description: 'd', acceptanceCriteria: '- a' })
    ).data

    const linked = await call('add_task_blocker', { taskId: page.id, blockerId: api.id })
    expect(linked.data.blockedBy).toEqual([api.id])
    expect((await call('add_task_blocker', { taskId: api.id, blockerId: page.id })).isError).toBe(true)

    const deps = (await call('get_task_dependencies', { taskId: api.id })).data
    expect(deps.blocks).toMatchObject([{ id: page.id, title: 'Page', project: { name: 'Web' } }])

    const brief = (await call('get_task_brief', { taskId: page.id })).data
    expect(brief.readiness).toMatchObject({ ready: false, missing: [], blocked: true })
    expect(brief.dependencies.blockedBy.map((t: { title: string }) => t.title)).toEqual(['API'])
    expect(brief.howToWork.join(' ')).toMatch(/blocked/)
    expect(brief.howToWork.join(' ')).not.toMatch(/missing fields/)

    expect((await call('remove_task_blocker', { taskId: page.id, blockerId: api.id })).data.blockedBy).toEqual([])
  })

  it('refuses a repo that is neither owner/name nor a URL', async () => {
    const { call } = setup()
    const result = await call('create_project', { name: 'Bad', repo: 'not a repo' })
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/repo/) })
  })

  it('warns agents about archived projects and tasks already in review', async () => {
    const { call } = setup()
    const project = (await call('create_project', { name: 'Old' })).data
    const task = (await call('create_task', { projectId: project.id, title: 'T', status: 'review' })).data
    const inReview = (await call('get_task_brief', { taskId: task.id })).data
    expect(inReview.howToWork.join(' ')).toMatch(/already in review/)

    await call('set_project_archived', { projectId: project.id, archived: true })
    const archived = (await call('get_task_brief', { taskId: task.id })).data
    expect(archived.howToWork[0]).toMatch(/archived/)
    expect(archived.howToWork.join(' ')).toMatch(/do not write them yourself/)
  })
})
