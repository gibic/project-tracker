import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AppContext } from '@/application/context'
import type { NewTask } from '@/application/ports/repositories'
import type { User } from '@/payload-types'

import { createNote, getNote, listNotes, updateNote } from '@/application/notes/useCases'
import {
  createProject,
  deleteProject,
  getProjectBoard,
  listProjects,
  setProjectArchived,
  updateProject,
} from '@/application/projects/useCases'
import {
  addChecklistItem,
  createTask,
  deleteTask,
  moveChecklistItem,
  moveTask,
  updateChecklistItem,
  updateTask,
} from '@/application/tasks/useCases'
import { getTaskBrief } from '@/application/tasks/brief'
import { addTaskBlocker, getTaskDependencies, removeTaskBlocker } from '@/application/tasks/dependencies'
import { NotFoundError, ValidationError } from '@/domain/shared/errors'
import { createAppContext } from '@/infrastructure/container'
import config from '@/payload.config'

/*
 * Runs use cases through the real Payload repositories and Postgres.
 * Point DATABASE_URL at a disposable database: dev mode pushes the schema.
 */

let payload: Payload
const users: User[] = []
let alice: AppContext
let bob: AppContext

const suffix = Date.now()

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  for (const name of ['alice', 'bob']) {
    users.push(
      await payload.create({
        collection: 'users',
        data: { email: `${name}-${suffix}@example.test`, password: 'test-password', name },
      }),
    )
  }
  alice = createAppContext(payload, users[0])
  bob = createAppContext(payload, users[1])
})

afterAll(async () => {
  if (!payload || users.length === 0) return
  const owners = { owner: { in: users.map((u) => u.id) } }
  for (const collection of ['notes', 'tasks', 'projects'] as const) {
    await payload.delete({ collection, where: owners })
  }
  await payload.delete({ collection: 'users', where: { id: { in: users.map((u) => u.id) } } })
})

describe('Payload repositories', () => {
  it('stamps ownership and isolates users', async () => {
    const project = await createProject(alice, { name: 'Private', color: 'violet' })
    const task = await createTask(alice, { projectId: project.id, title: 'Secret task' })

    expect((await listProjects(alice)).map((p) => p.id)).toContain(project.id)
    expect(await listProjects(bob)).toEqual([])
    await expect(getProjectBoard(bob, project.id)).rejects.toThrow(NotFoundError)
    await expect(moveTask(bob, { taskId: task.id, status: 'done' })).rejects.toThrow(NotFoundError)

    const stored = await payload.findByID({ collection: 'tasks', id: Number(task.id), depth: 0 })
    expect(stored.owner).toBe(users[0].id)
  })

  it('lets a user see and change only their own account', async () => {
    const [aliceUser, bobUser] = users
    const asBob = { user: bobUser, overrideAccess: false } as const

    const { docs } = await payload.find({ collection: 'users', ...asBob })
    expect(docs.map((u) => u.id)).toEqual([bobUser.id])
    await expect(
      payload.update({ collection: 'users', id: aliceUser.id, data: { password: 'taken-over' }, ...asBob }),
    ).rejects.toThrow()
    await expect(payload.delete({ collection: 'users', id: aliceUser.id, ...asBob })).rejects.toThrow()
    await expect(
      payload.create({ collection: 'users', data: { email: `eve-${suffix}@example.test`, password: 'x' }, ...asBob }),
    ).rejects.toThrow()
    await expect(payload.update({ collection: 'users', id: bobUser.id, data: { name: 'Bob' }, ...asBob })).resolves.toMatchObject({ name: 'Bob' })
  })

  it('creates one next occurrence when a repeating task is completed twice at once', async () => {
    const project = await createProject(alice, { name: 'Routines' })
    const task = await createTask(alice, { projectId: project.id, title: 'Daily', recurrence: 'daily' })

    await Promise.all([
      moveTask(alice, { taskId: task.id, status: 'done' }),
      moveTask(alice, { taskId: task.id, status: 'done' }),
    ])
    const { tasks } = await getProjectBoard(alice, project.id)
    expect(tasks.filter((t) => t.status === 'todo').map((t) => t.recurrence)).toEqual(['daily'])
    expect(tasks.find((t) => t.id === task.id)?.recurrence).toBeNull()
  })

  it('creates the next occurrence and clears the recurrence together or not at all', async () => {
    const project = await createProject(alice, { name: 'Series' })
    const task = await createTask(alice, { projectId: project.id, title: 'Weekly', recurrence: 'weekly' })
    const blocker = await createTask(alice, { projectId: (await createProject(alice, { name: 'Elsewhere' })).id, title: 'First' })
    const next: NewTask = {
      projectId: project.id,
      title: 'Weekly',
      description: '',
      acceptanceCriteria: '',
      status: 'todo',
      priority: 'medium',
      dueDate: null,
      recurrence: 'weekly',
      checklist: [],
      pullRequests: [],
      blockedBy: [blocker.id], // writes a blocker link inside the transaction
      position: 0,
      completedAt: null,
    }
    const series = async () => (await alice.tasks.listSummaries({ projectId: project.id })).map((t) => t.recurrence)

    // Bob can neither lock nor change Alice's task.
    await expect(bob.tasks.createNextOccurrence(task.id, next)).rejects.toThrow(NotFoundError)
    // Payload refuses the next task (no such project), so the cleared recurrence rolls back with it.
    await expect(alice.tasks.createNextOccurrence(task.id, { ...next, projectId: '999999999' })).rejects.toThrow()
    expect(await series()).toEqual(['weekly'])

    await alice.tasks.createNextOccurrence(task.id, next)
    await alice.tasks.createNextOccurrence(task.id, next) // already moved: does nothing
    expect((await series()).sort()).toEqual([null, 'weekly'])
    const created = (await alice.tasks.listSummaries({ projectId: project.id })).find((t) => t.id !== task.id)!
    expect((await alice.tasks.findById(created.id))?.blockedBy).toEqual([blocker.id])
  })

  it('orders tasks and records completion', async () => {
    const project = await createProject(alice, { name: 'Board' })
    const a = await createTask(alice, { projectId: project.id, title: 'A' })
    const b = await createTask(alice, { projectId: project.id, title: 'B' })
    const c = await createTask(alice, { projectId: project.id, title: 'C', dueDate: '2026-12-24' })

    await moveTask(alice, { taskId: c.id, status: 'todo', beforeId: a.id, afterId: b.id })
    const moved = await moveTask(alice, { taskId: a.id, status: 'done' })

    const board = await getProjectBoard(alice, project.id)
    expect(board.tasks.filter((t) => t.status === 'todo').map((t) => t.title)).toEqual(['C', 'B'])
    expect(moved.completedAt).toBeInstanceOf(Date)
    expect(board.tasks.find((t) => t.id === c.id)?.dueDate?.toISOString()).toBe('2026-12-24T12:00:00.000Z')
    expect(board.project.progress).toMatchObject({ total: 3, done: 1 })
  })

  it('stores acceptance criteria and the project repo, and builds a brief from real notes', async () => {
    const project = await createProject(alice, { name: 'Brief', repo: 'gibic/laci-api' })
    const task = await createTask(alice, {
      projectId: project.id,
      title: 'Add tags',
      description: 'Tag bookmarks',
      acceptanceCriteria: '- filter by tag',
    })
    await createNote(alice, { title: 'Brief spec', body: '## Tags\n\nLowercase only.', tags: ['spec'], projectIds: [project.id] })

    const brief = await getTaskBrief(alice, task.id)
    expect(brief.project.repo).toBe('gibic/laci-api')
    expect(brief.task.acceptanceCriteria).toBe('- filter by tag')
    expect(brief.specs[0].body).toBe('## Tags\n\nLowercase only.')
    expect(brief.readiness.ready).toBe(true)

    // Summaries skip the heavy fields.
    const [summary] = await alice.tasks.listSummaries({ ids: [task.id] })
    expect(summary).not.toHaveProperty('acceptanceCriteria')
  })

  it('refuses admin values that would make later updates fail', async () => {
    const project = await createProject(alice, { name: 'Admin limits' })
    const task = await createTask(alice, { projectId: project.id, title: 'Long' })
    const asAlice = { user: users[0], overrideAccess: false }

    await expect(
      payload.update({ collection: 'projects', id: Number(project.id), data: { repo: 'github.com/gibic/x' }, ...asAlice }),
    ).rejects.toThrow()
    await expect(
      payload.update({ collection: 'tasks', id: Number(task.id), data: { acceptanceCriteria: 'x'.repeat(5001) }, ...asAlice }),
    ).rejects.toThrow()
    // Valid values still save.
    await payload.update({ collection: 'projects', id: Number(project.id), data: { repo: 'gibic/x' }, ...asAlice })
  })

  it('counts tasks per status in SQL, scoped to the owner', async () => {
    const project = await createProject(alice, { name: 'Counts' })
    const other = await createProject(bob, { name: 'Other' })
    await createTask(alice, { projectId: project.id, title: 'Open' })
    await createTask(alice, { projectId: project.id, title: 'Done 1', status: 'done' })
    await createTask(alice, { projectId: project.id, title: 'Done 2', status: 'done' })
    await createTask(alice, { projectId: project.id, title: 'Check me', status: 'review' })
    await createTask(bob, { projectId: other.id, title: 'Not yours', status: 'done' })

    expect(await alice.tasks.countByStatus([project.id, other.id])).toEqual({
      [project.id]: { todo: 1, in_progress: 0, review: 1, done: 2 },
    })
    expect(await alice.tasks.countCompletedSince([project.id], new Date(Date.now() - 60_000))).toBe(2)
  })

  it('lists task summaries without heavy fields and honours limit and completion order', async () => {
    const project = await createProject(alice, { name: 'Summaries' })
    await createTask(alice, { projectId: project.id, title: 'First', description: 'Long text', checklist: ['A'] })
    const first = await createTask(alice, { projectId: project.id, title: 'Done first', status: 'done' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const last = await createTask(alice, { projectId: project.id, title: 'Done last', status: 'done' })

    const [summary] = await alice.tasks.listSummaries({ projectId: project.id, excludeStatus: 'done' })
    expect(summary.title).toBe('First')
    expect(summary).not.toHaveProperty('description')
    expect(summary).not.toHaveProperty('checklist')

    const newest = await alice.tasks.list({ projectId: project.id, status: 'done', completedOrder: 'newest', limit: 1 })
    expect(newest.map((t) => t.id)).toEqual([last.id])
    expect(first.id).not.toBe(last.id)
  })

  it('stores an ordered checklist on the task', async () => {
    const project = await createProject(alice, { name: 'Checklist' })
    const task = await createTask(alice, { projectId: project.id, title: 'Release', checklist: ['Build', 'Test'] })
    const [build, test] = task.checklist
    const added = await addChecklistItem(alice, task.id, { text: 'Ship' })
    const ship = added.checklist[2]

    // A fractional position must survive the numeric column, and order must follow it.
    await moveChecklistItem(alice, task.id, ship.id, { beforeId: build.id, afterId: test.id })
    await updateChecklistItem(alice, task.id, build.id, { done: true })

    const { tasks } = await getProjectBoard(alice, project.id)
    const stored = tasks.find((t) => t.id === task.id)!
    expect(stored.checklist.map((i) => [i.id, i.text, i.done])).toEqual([
      [build.id, 'Build', true],
      [ship.id, 'Ship', false],
      [test.id, 'Test', false],
    ])
    expect(stored.checklist[1].position).toBe(1536)
    await expect(addChecklistItem(bob, task.id, { text: 'Hijack' })).rejects.toThrow(NotFoundError)
  })

  // Payload's update rewrites the whole row from its own earlier read, so without the row lock
  // these calls undo each other.
  it('keeps every change made to one task or note in parallel', async () => {
    const project = await createProject(alice, { name: 'Parallel' })
    const task = await createTask(alice, { projectId: project.id, title: 'Release', recurrence: 'weekly' })
    const texts = ['One', 'Two', 'Three', 'Four', 'Five']

    await Promise.all([
      updateTask(alice, task.id, { title: 'Release 1.0' }),
      updateTask(alice, task.id, { priority: 'urgent' }),
      ...texts.map((text) => addChecklistItem(alice, task.id, { text })),
    ])

    const { tasks } = await getProjectBoard(alice, project.id)
    const stored = tasks.find((t) => t.id === task.id)!
    expect(stored).toMatchObject({ title: 'Release 1.0', priority: 'urgent', recurrence: 'weekly' })
    expect(stored.checklist.map((i) => i.text).sort()).toEqual([...texts].sort())

    const note = await createNote(alice, { title: `Parallel ${suffix}`, body: 'old' })
    await Promise.all([
      updateNote(alice, note.id, { body: 'new body' }),
      updateNote(alice, note.id, { tags: ['a'] }),
      updateNote(alice, note.id, { projectIds: [project.id] }),
    ])
    expect((await getNote(alice, note.id)).note).toMatchObject({ body: 'new body', tags: ['a'], projectIds: [project.id] })

    // Bob can neither lock nor change Alice's rows.
    await expect(bob.tasks.updateChecklist(task.id, () => [])).rejects.toThrow(NotFoundError)
    await expect(bob.notes.update(note.id, { tags: [] })).rejects.toThrow(NotFoundError)
  })

  it('keeps every change made to one project in parallel', async () => {
    const project = await createProject(alice, { name: 'Racing', color: 'slate' })

    await Promise.all([
      updateProject(alice, project.id, { name: 'Racing v2' }),
      updateProject(alice, project.id, { color: 'red' }),
      updateProject(alice, project.id, { description: 'Both stay' }),
      setProjectArchived(alice, project.id, true),
    ])

    expect(await alice.projects.findById(project.id)).toMatchObject({
      name: 'Racing v2',
      color: 'red',
      description: 'Both stay',
      status: 'archived',
    })
    await expect(bob.projects.update(project.id, { name: 'Taken' })).rejects.toThrow(NotFoundError)
  })

  // Both calls pass the use case's title check before either saves; the unique index stops the second.
  it('explains a duplicate note title even when two notes are saved at once', async () => {
    const title = `Same title ${suffix}`
    const results = await Promise.allSettled([createNote(alice, { title }), createNote(alice, { title })])

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const failure = results.find((r) => r.status === 'rejected')!.reason
    expect(failure).toBeInstanceOf(ValidationError)
    expect(failure).toMatchObject({ message: `Another note is already titled "${title}"`, field: 'title' })

    // Renaming onto a taken title goes through the same index, so it gets the same message.
    const other = await createNote(alice, { title: `Other ${suffix}` })
    await expect(alice.notes.update(other.id, { title })).rejects.toThrow(`Another note is already titled "${title}"`)
  })

  it('round-trips markdown through Lexical and resolves links', async () => {
    const project = await createProject(alice, { name: 'Research' })
    const target = await createNote(alice, { title: `Target ${suffix}`, tags: 'Deep Work' })
    const source = await createNote(alice, {
      title: `Source ${suffix}`,
      body: `## Heading\n\n- **bold** item\n- see [[Target ${suffix}]]\n\n<script>alert(1)</script>`,
      tags: ['deep-work', 'reading'],
      projectIds: [project.id],
    })

    const detail = await getNote(alice, source.id)
    expect(detail.note.body).toContain('## Heading')
    expect(detail.note.body).toContain('**bold**')
    expect(detail.html).toContain('<h2')
    expect(detail.html).toContain('<strong>bold</strong>')
    expect(detail.html).not.toContain('<script>')
    expect(detail.wikiLinks).toEqual([{ title: `Target ${suffix}`, noteId: target.id }])
    expect(detail.projects.map((p) => p.id)).toEqual([project.id])

    const targetDetail = await getNote(alice, target.id)
    expect(targetDetail.backlinks.map((n) => n.id)).toEqual([source.id])

    expect((await listNotes(alice, { tag: 'reading' })).map((n) => n.id)).toEqual([source.id])
    expect((await listNotes(alice, { search: `source ${suffix}` })).map((n) => n.id)).toEqual([source.id])
    expect(await listNotes(bob, { tag: 'reading' })).toEqual([])
    await expect(createNote(alice, { title: `target ${suffix}` })).rejects.toThrow(/already titled/)

    await deleteProject(alice, project.id)
    expect((await getNote(alice, source.id)).note.projectIds).toEqual([])
  })

  // No code detaches notes: the `notes_rels` foreign keys cascade on delete.
  it('drops deleted tasks and projects from notes and keeps the notes', async () => {
    const project = await createProject(alice, { name: 'Cascade' })
    const [kept, gone, inProject] = await Promise.all(
      ['Kept', 'Gone', 'In project'].map((title) => createTask(alice, { projectId: project.id, title })),
    )
    const other = await createProject(alice, { name: 'Other' })
    const otherTask = await createTask(alice, { projectId: other.id, title: 'Elsewhere' })
    const note = await createNote(alice, {
      title: `Cascade ${suffix}`,
      body: 'body stays',
      projectIds: [project.id, other.id],
      taskIds: [kept.id, gone.id, inProject.id, otherTask.id],
    })

    await deleteTask(alice, gone.id)
    expect((await getNote(alice, note.id)).note.taskIds.sort()).toEqual([kept.id, inProject.id, otherTask.id].sort())

    await deleteProject(alice, project.id)
    expect((await getNote(alice, note.id)).note).toMatchObject({
      body: 'body stays',
      projectIds: [other.id],
      taskIds: [otherTask.id],
    })
  })

  it('checks an update precondition on the stored task, under the lock, before writing', async () => {
    const project = await createProject(alice, { name: 'Precondition' })
    const task = await createTask(alice, { projectId: project.id, title: 'Locked read' })
    await moveTask(alice, { taskId: task.id, status: 'done' })
    const seen: string[] = []
    const refuse = (current: { status: string }) => {
      seen.push(current.status)
      throw new ValidationError('refused')
    }
    await expect(alice.tasks.update(task.id, { title: 'changed' }, refuse)).rejects.toThrow('refused')
    expect(seen).toEqual(['done'])
    expect((await getProjectBoard(alice, project.id)).tasks[0]).toMatchObject({ title: 'Locked read', status: 'done' })
  })

  // A trigger makes the project delete fail after the tasks were deleted; the tasks must come back.
  it('deletes a project and its tasks all or nothing when deleting the project fails', async () => {
    const project = await createProject(alice, { name: 'Atomic' })
    await Promise.all(['One', 'Two'].map((title) => createTask(alice, { projectId: project.id, title })))
    const db = (payload.db as unknown as PostgresAdapter).drizzle
    await db.execute(
      sql.raw(`
        CREATE FUNCTION fail_atomic_delete() RETURNS trigger AS $$
          BEGIN RAISE EXCEPTION 'simulated delete failure'; END
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER fail_atomic_delete BEFORE DELETE ON projects
          FOR EACH ROW WHEN (OLD.id = ${Number(project.id)}) EXECUTE FUNCTION fail_atomic_delete();
      `),
    )
    try {
      await expect(deleteProject(alice, project.id)).rejects.toThrow()
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER fail_atomic_delete ON projects; DROP FUNCTION fail_atomic_delete();`))
    }

    const board = await getProjectBoard(alice, project.id)
    expect(board.tasks.map((task) => task.title).sort()).toEqual(['One', 'Two'])
    await deleteProject(alice, project.id)
    await expect(getProjectBoard(alice, project.id)).rejects.toThrow(NotFoundError)
  })

  // Payload's bulk delete reports a failing hook in `errors` instead of throwing, and a JavaScript error
  // leaves the transaction usable. The check on `errors` stops there with a clear message. Without it the
  // project delete still fails (tasks.project_id is NOT NULL, its foreign key SET NULL) and everything
  // rolls back, but with a raw database error.
  it('keeps the project and its tasks when a task delete hook fails', async () => {
    const project = await createProject(alice, { name: 'Hooked' })
    const [, two] = await Promise.all(['One', 'Two'].map((title) => createTask(alice, { projectId: project.id, title })))
    const hooks = payload.collections.tasks.config.hooks.beforeDelete
    const failForTwo = ({ id }: { id: number | string }) => {
      if (String(id) === two.id) throw new Error('simulated hook failure')
    }
    hooks.push(failForTwo)
    try {
      await expect(deleteProject(alice, project.id)).rejects.toThrow(/Could not delete 1 task/)
    } finally {
      hooks.splice(hooks.indexOf(failForTwo), 1)
    }

    const board = await getProjectBoard(alice, project.id)
    expect(board.tasks.map((task) => task.title).sort()).toEqual(['One', 'Two'])
    await deleteProject(alice, project.id)
    await expect(getProjectBoard(alice, project.id)).rejects.toThrow(NotFoundError)
  })

  it('stores blockers across projects, reads both sides and drops deleted tasks', async () => {
    const backend = await createProject(alice, { name: 'Deps backend', color: 'sky' })
    const web = await createProject(alice, { name: 'Deps web', color: 'pink' })
    const api = await createTask(alice, { projectId: backend.id, title: 'API' })
    const schema = await createTask(alice, { projectId: backend.id, title: 'Schema' })
    const page = await createTask(alice, { projectId: web.id, title: 'Page' })

    await addTaskBlocker(alice, { taskId: page.id, blockerId: api.id })
    await addTaskBlocker(alice, { taskId: page.id, blockerId: schema.id })
    await addTaskBlocker(alice, { taskId: api.id, blockerId: schema.id })
    // Page -> API -> Schema; Schema waiting on Page would close the loop.
    await expect(addTaskBlocker(alice, { taskId: schema.id, blockerId: page.id })).rejects.toThrow(ValidationError)

    const deps = await getTaskDependencies(alice, page.id)
    expect(deps.blockedBy.map((t) => [t.title, t.project.name])).toEqual([
      ['API', 'Deps backend'],
      ['Schema', 'Deps backend'],
    ])
    expect(deps.blocked).toBe(true)
    expect((await getTaskDependencies(alice, schema.id)).blocks.map((t) => t.title).sort()).toEqual(['API', 'Page'])

    const board = await getProjectBoard(alice, backend.id)
    expect(board.dependencies[api.id]).toMatchObject({ blocked: true, blocks: [{ id: page.id }] })
    // Summaries skip the blockers join.
    const [summary] = await alice.tasks.listSummaries({ ids: [page.id] })
    expect(summary).not.toHaveProperty('blockedBy')

    // Another user can neither read nor change these links, nor link to these tasks.
    await expect(getTaskDependencies(bob, page.id)).rejects.toThrow(NotFoundError)
    expect(await bob.tasks.listBlockerLinks({ taskIds: [page.id], blockerIds: [api.id] })).toEqual([])
    const bobProject = await createProject(bob, { name: 'Bob deps', color: 'slate' })
    const bobTask = await createTask(bob, { projectId: bobProject.id, title: 'Bob task' })
    await expect(addTaskBlocker(bob, { taskId: bobTask.id, blockerId: api.id })).rejects.toThrow(NotFoundError)

    await deleteTask(alice, schema.id)
    expect((await getTaskDependencies(alice, page.id)).blockedBy.map((t) => t.title)).toEqual(['API'])
    await removeTaskBlocker(alice, { taskId: page.id, blockerId: api.id })
    expect((await getTaskDependencies(alice, page.id)).blockedBy).toEqual([])
    expect((await alice.tasks.findById(page.id))?.blockedBy).toEqual([])
  })

  it('lets only one of two links that close a loop together through', async () => {
    const project = await createProject(alice, { name: 'Deps race', color: 'amber' })
    const a = await createTask(alice, { projectId: project.id, title: 'A' })
    const b = await createTask(alice, { projectId: project.id, title: 'B' })
    const results = await Promise.allSettled([
      addTaskBlocker(alice, { taskId: a.id, blockerId: b.id }),
      addTaskBlocker(alice, { taskId: b.id, blockerId: a.id }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    // The loop check refused it; not a deadlock or another database error.
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(refused.reason).toBeInstanceOf(ValidationError)
    const links = await alice.tasks.listBlockerLinks({ taskIds: [a.id, b.id] })
    expect(links).toHaveLength(1)
  })

  it('keeps blocker changes and ordinary edits of both tasks made in parallel', async () => {
    const project = await createProject(alice, { name: 'Deps parallel', color: 'emerald' })
    const a = await createTask(alice, { projectId: project.id, title: 'A' })
    const b = await createTask(alice, { projectId: project.id, title: 'B' })
    const c = await createTask(alice, { projectId: project.id, title: 'C' })
    await Promise.all([
      addTaskBlocker(alice, { taskId: a.id, blockerId: b.id }),
      addTaskBlocker(alice, { taskId: a.id, blockerId: c.id }),
      updateTask(alice, a.id, { priority: 'high' }),
      moveTask(alice, { taskId: b.id, status: 'in_progress' }),
      updateTask(alice, b.id, { title: 'B2' }),
      addChecklistItem(alice, a.id, { text: 'step' }),
    ])
    const stored = (await alice.tasks.findById(a.id))!
    expect(stored).toMatchObject({ priority: 'high', checklist: [{ text: 'step' }] })
    expect([...stored.blockedBy].sort()).toEqual([b.id, c.id].sort())
    expect(await alice.tasks.findById(b.id)).toMatchObject({ title: 'B2', status: 'in_progress' })
  })

  it('saves fenced code blocks with any language tag', async () => {
    const body = [
      'Intro',
      '',
      '```',
      'plain',
      '```',
      '',
      '```js',
      'const a = 1 * 2 // [[Not a link]]',
      '```',
      '',
      '```bash',
      '# a comment, not a heading',
      'echo "$HOME"',
      '```',
    ].join('\n')
    const note = await createNote(alice, { title: `Code ${suffix}`, body })
    expect((await getNote(alice, note.id)).note.body).toBe(body)
  })
})
