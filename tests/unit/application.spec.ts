import { describe, expect, it } from 'vitest'

import { getDashboard } from '@/application/dashboard/getDashboard'
import { createNote, getNote, getNoteEditorOptions, listTags, updateNote } from '@/application/notes/useCases'
import {
  BOARD_DONE_LIMIT,
  createProject,
  deleteProject,
  getProjectBoard,
  listProjects,
  setProjectArchived,
  updateProject,
} from '@/application/projects/useCases'
import { search } from '@/application/search/useCases'
import { getTaskBrief } from '@/application/tasks/brief'
import {
  addChecklistItem,
  createTask,
  deleteTask,
  duplicateTask,
  moveChecklistItem,
  moveTask,
  removeChecklistItem,
  updateChecklistItem,
  updateTask,
} from '@/application/tasks/useCases'
import { addTaskBlocker, getTaskDependencies, removeTaskBlocker } from '@/application/tasks/dependencies'
import { NotFoundError, ValidationError } from '@/domain/shared/errors'
import { createInMemoryContext } from './inMemoryContext'

const setup = async () => {
  const env = createInMemoryContext()
  const project = await createProject(env.ctx, { name: 'Launch', color: 'sky' })
  return { ...env, project }
}

describe('tasks', () => {
  it('appends new tasks to the bottom of their column', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B' })
    const done = await createTask(ctx, { projectId: project.id, title: 'C', status: 'done' })
    expect(b.position).toBeGreaterThan(a.position)
    expect(done.position).toBe(1024)
    expect(done.completedAt).not.toBeNull()
  })

  it('moves a task between neighbours in another column', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A', status: 'in_progress' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B', status: 'in_progress' })
    const c = await createTask(ctx, { projectId: project.id, title: 'C' })

    await moveTask(ctx, { taskId: c.id, status: 'in_progress', beforeId: a.id, afterId: b.id })
    const { tasks } = await getProjectBoard(ctx, project.id)
    expect(tasks.filter((t) => t.status === 'in_progress').map((t) => t.title)).toEqual(['A', 'C', 'B'])
  })

  it('appends when dropped without neighbours and tracks completion', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A', status: 'done' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B' })
    const moved = await moveTask(ctx, { taskId: b.id, status: 'done' })
    expect(moved.position).toBeGreaterThan(a.position)
    expect(moved.completedAt).toEqual(ctx.clock.now())
  })

  it('moves a task to the end of its own column when no neighbours are given', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    await createTask(ctx, { projectId: project.id, title: 'B' })
    await moveTask(ctx, { taskId: a.id, status: 'todo' })
    const last = await moveTask(ctx, { taskId: a.id, status: 'todo' })

    const { tasks } = await getProjectBoard(ctx, project.id)
    expect(tasks.map((t) => t.title)).toEqual(['B', 'A'])
    expect(last.id).toBe(a.id)
  })

  it('rejects neighbours from another column', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B', status: 'done' })
    await expect(moveTask(ctx, { taskId: a.id, status: 'in_progress', beforeId: b.id })).rejects.toThrow(
      ValidationError,
    )
  })

  it('keeps unspecified fields on partial update', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A', priority: 'urgent', dueDate: '2026-11-01' })
    const updated = await updateTask(ctx, task.id, { title: 'A2' })
    expect(updated).toMatchObject({ title: 'A2', priority: 'urgent' })
    expect(updated.dueDate?.toISOString()).toBe('2026-11-01T12:00:00.000Z')
  })

  it('creates the next occurrence when a repeating task is completed', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, {
      projectId: project.id,
      title: 'Weekly review',
      description: 'Check goals',
      priority: 'high',
      dueDate: '2099-01-05',
      recurrence: 'weekly',
    })

    const done = await moveTask(ctx, { taskId: task.id, status: 'done' })
    expect(done).toMatchObject({ status: 'done', recurrence: null })

    const { tasks } = await getProjectBoard(ctx, project.id)
    const next = tasks.find((t) => t.status === 'todo')
    expect(next).toMatchObject({ title: 'Weekly review', description: 'Check goals', priority: 'high', recurrence: 'weekly' })
    expect(next?.id).not.toBe(task.id)
    expect(next?.dueDate?.toISOString()).toBe('2099-01-12T12:00:00.000Z')
    expect(next?.completedAt).toBeNull()
  })

  // The owner marks the task done while an agent's request is between its read and its write.
  it.each(['move', 'update'] as const)(
    'refuses to reopen a task that became done during a restricted %s',
    async (kind) => {
      const { ctx, project, store } = await setup()
      const task = await createTask(ctx, { projectId: project.id, title: 'Racing' })
      const maxPosition = ctx.tasks.maxPosition
      ctx.tasks.maxPosition = async (...args) => {
        store.tasks.set(task.id, { ...store.tasks.get(task.id)!, status: 'done', completedAt: new Date() })
        return maxPosition(...args)
      }
      const change =
        kind === 'move'
          ? moveTask(ctx, { taskId: task.id, status: 'review' }, { canReopen: false })
          : updateTask(ctx, task.id, { status: 'review' }, { canReopen: false })
      await expect(change).rejects.toThrow('Only the owner can reopen it')
      expect(store.tasks.get(task.id)!.status).toBe('done')
    },
  )

  it('does not repeat twice when a completed task is reopened and completed again', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Daily', recurrence: 'daily' })
    await updateTask(ctx, task.id, { status: 'done' })
    await moveTask(ctx, { taskId: task.id, status: 'todo' })
    await moveTask(ctx, { taskId: task.id, status: 'done' })
    const { tasks } = await getProjectBoard(ctx, project.id)
    expect(tasks).toHaveLength(2)
  })

  it('creates one next occurrence when the same task is completed twice at once', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Daily', recurrence: 'daily' })
    // Board drag and an agent completing the task in parallel: both read it as todo.
    await Promise.all([
      moveTask(ctx, { taskId: task.id, status: 'done' }),
      moveTask(ctx, { taskId: task.id, status: 'done' }),
    ])
    const { tasks } = await getProjectBoard(ctx, project.id)
    expect(tasks.filter((t) => t.status === 'todo')).toHaveLength(1)
  })

  it('does not repeat one-off tasks or moves within done', async () => {
    const { ctx, project } = await setup()
    const once = await createTask(ctx, { projectId: project.id, title: 'Once' })
    await moveTask(ctx, { taskId: once.id, status: 'done' })
    const repeating = await createTask(ctx, { projectId: project.id, title: 'R', recurrence: 'daily' })
    await updateTask(ctx, repeating.id, { recurrence: 'none' })
    await moveTask(ctx, { taskId: repeating.id, status: 'done' })
    const { tasks } = await getProjectBoard(ctx, project.id)
    expect(tasks).toHaveLength(2)
  })

  it('manages an ordered checklist inside a task', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Release', checklist: ['Build', 'Test'] })
    expect(task.checklist.map((i) => [i.text, i.done])).toEqual([
      ['Build', false],
      ['Test', false],
    ])

    const [build, test] = task.checklist
    let updated = await addChecklistItem(ctx, task.id, { text: ' Ship ' })
    const ship = updated.checklist[2]
    expect(ship).toMatchObject({ text: 'Ship', done: false })

    updated = await moveChecklistItem(ctx, task.id, ship.id, { beforeId: build.id, afterId: test.id })
    expect(updated.checklist.map((i) => i.text)).toEqual(['Build', 'Ship', 'Test'])

    updated = await updateChecklistItem(ctx, task.id, build.id, { done: true, text: 'Build it' })
    expect(updated.checklist[0]).toMatchObject({ text: 'Build it', done: true })
    await expect(updateChecklistItem(ctx, task.id, build.id, { done: 'yes' })).rejects.toThrow(ValidationError)

    updated = await removeChecklistItem(ctx, task.id, test.id)
    expect(updated.checklist.map((i) => i.text)).toEqual(['Build it', 'Ship'])

    // Editing the task fields leaves the checklist alone.
    expect((await updateTask(ctx, task.id, { title: 'Release 1.0' })).checklist).toHaveLength(2)
  })

  it('keeps every change when the same task is edited in parallel', async () => {
    const { ctx, project, store } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Release', recurrence: 'weekly' })

    await Promise.all([
      updateTask(ctx, task.id, { title: 'Release 1.0' }),
      updateTask(ctx, task.id, { priority: 'urgent' }),
      addChecklistItem(ctx, task.id, { text: 'Build' }),
      addChecklistItem(ctx, task.id, { text: 'Test' }),
      addChecklistItem(ctx, task.id, { text: 'Ship' }),
    ])

    const stored = store.tasks.get(task.id)!
    expect(stored).toMatchObject({ title: 'Release 1.0', priority: 'urgent', recurrence: 'weekly' })
    expect(stored.checklist.map((i) => i.text).sort()).toEqual(['Build', 'Ship', 'Test'])
  })

  it('duplicates a task directly below the original', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, {
      projectId: project.id,
      title: 'A',
      status: 'in_progress',
      priority: 'high',
      recurrence: 'weekly',
      checklist: ['x'],
    })
    const b = await createTask(ctx, { projectId: project.id, title: 'B', status: 'in_progress' })
    await updateChecklistItem(ctx, a.id, a.checklist[0].id, { done: true })

    const copy = await duplicateTask(ctx, a.id)
    expect(copy).toMatchObject({ title: 'A', status: 'in_progress', priority: 'high', recurrence: 'weekly' })
    expect(copy.checklist).toMatchObject([{ text: 'x', done: true }])
    expect(copy.checklist[0].id).not.toBe(a.checklist[0].id)
    expect(copy.position).toBeGreaterThan(a.position)
    expect(copy.position).toBeLessThan(b.position)
    // Last in its column: goes to the bottom.
    expect((await duplicateTask(ctx, b.id)).position).toBeGreaterThan(b.position)
  })

  it('renumbers the column when positions between two tasks run out', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B' })
    // Each copy lands directly below A, halving the same gap every time.
    for (let i = 0; i < 60; i++) await duplicateTask(ctx, a.id)
    // Dropping a task between A and the copy right below it halves it once more.
    const column = async () => (await getProjectBoard(ctx, project.id)).tasks
    const [, firstCopy] = await column()
    const c = await createTask(ctx, { projectId: project.id, title: 'C' })
    await moveTask(ctx, { taskId: c.id, status: 'todo', beforeId: a.id, afterId: firstCopy.id })

    const tasks = await column()
    const positions = tasks.map((t) => t.position)
    expect(new Set(positions).size).toBe(positions.length)
    expect(positions).toEqual([...positions].sort((x, y) => x - y))
    expect(tasks.map((t) => t.id).slice(0, 3)).toEqual([a.id, c.id, firstCopy.id])
    expect(tasks.at(-1)?.id).toBe(b.id)
  })

  it('accepts a client-chosen item id only when it is a UUID', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A' })
    const id = crypto.randomUUID()
    expect((await addChecklistItem(ctx, task.id, { id, text: 'x' })).checklist[0].id).toBe(id)
    await expect(addChecklistItem(ctx, task.id, { id, text: 'y' })).rejects.toThrow(/already exists/)
    await expect(addChecklistItem(ctx, task.id, { id: '1', text: 'y' })).rejects.toThrow(/UUID/)
  })

  it('starts the next occurrence with an unchecked copy of the checklist', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Weekly', recurrence: 'weekly', checklist: ['Inbox'] })
    await updateChecklistItem(ctx, task.id, task.checklist[0].id, { done: true })
    await moveTask(ctx, { taskId: task.id, status: 'done' })

    const { tasks } = await getProjectBoard(ctx, project.id)
    const done = tasks.find((t) => t.id === task.id)
    const next = tasks.find((t) => t.status === 'todo')
    expect(done?.checklist[0]).toMatchObject({ text: 'Inbox', done: true })
    expect(next?.checklist[0]).toMatchObject({ text: 'Inbox', done: false })
    expect(next?.checklist[0].id).not.toBe(task.checklist[0].id)
  })

  it('blocks changes in archived projects', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A' })
    await setProjectArchived(ctx, project.id, true)
    await expect(createTask(ctx, { projectId: project.id, title: 'B' })).rejects.toThrow(/archived/)
    await expect(moveTask(ctx, { taskId: task.id, status: 'done' })).rejects.toThrow(/archived/)
    await expect(addChecklistItem(ctx, task.id, { text: 'x' })).rejects.toThrow(/archived/)
  })

  it('unlinks a deleted task from notes', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A' })
    const note = await createNote(ctx, { title: 'N', taskIds: [task.id] })
    await deleteTask(ctx, task.id)
    expect((await getNote(ctx, note.id)).note.taskIds).toEqual([])
  })
})

describe('projects', () => {
  it('deletes tasks but keeps notes, detached', async () => {
    const { ctx, project, store } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A' })
    const note = await createNote(ctx, { title: 'N', projectIds: [project.id], taskIds: [task.id] })
    await deleteProject(ctx, project.id)
    expect(store.tasks.size).toBe(0)
    expect(store.notes.get(note.id)).toMatchObject({ projectIds: [], taskIds: [] })
    await expect(getProjectBoard(ctx, project.id)).rejects.toThrow(NotFoundError)
  })

  it('keeps omitted fields on update', async () => {
    const { ctx, project } = await setup()
    const updated = await updateProject(ctx, project.id, { description: 'Q4 launch' })
    expect(updated).toMatchObject({ name: 'Launch', color: 'sky', description: 'Q4 launch' })
  })

  it('groups notes by task on the board', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'A' })
    await createNote(ctx, { title: 'Spec', taskIds: [task.id] })
    await createNote(ctx, { title: 'Overview', projectIds: [project.id] })
    const board = await getProjectBoard(ctx, project.id)
    expect(board.notes.map((n) => n.title)).toEqual(['Overview'])
    expect(board.notesByTask[task.id].map((n) => n.title)).toEqual(['Spec'])
  })
})

describe('notes', () => {
  it('enforces unique titles case-insensitively', async () => {
    const { ctx } = createInMemoryContext()
    await createNote(ctx, { title: 'Rust' })
    await expect(createNote(ctx, { title: ' rust ' })).rejects.toThrow(/already titled/)
  })

  it('offers archived projects in the editor only when the note or its tasks belong to them', async () => {
    const { ctx, project } = await setup()
    const linked = await createProject(ctx, { name: 'Linked archive', color: 'sky' })
    const viaTask = await createProject(ctx, { name: 'Task archive', color: 'sky' })
    const other = await createProject(ctx, { name: 'Other archive', color: 'sky' })
    const task = await createTask(ctx, { projectId: viaTask.id, title: 'Old task' })
    await createTask(ctx, { projectId: viaTask.id, title: 'Unrelated old task' })
    for (const { id } of [linked, viaTask, other]) await setProjectArchived(ctx, id, true)

    const none = await getNoteEditorOptions(ctx)
    expect(none.projects.map((p) => p.id)).toEqual([project.id])
    expect(none.tasks).toEqual([])

    const options = await getNoteEditorOptions(ctx, { projectIds: [linked.id], taskIds: [task.id] })
    expect(options.projects[0].id).toBe(project.id)
    expect(options.projects.slice(1).map((p) => p.name).sort()).toEqual(['Linked archive', 'Task archive'])
    expect(options.tasks.map((t) => t.title)).toEqual(['Old task'])
  })

  it('resolves wiki links and backlinks, including notes created later', async () => {
    const { ctx } = createInMemoryContext()
    const a = await createNote(ctx, { title: 'A', body: 'Links to [[B]] and [[Missing]].' })
    const b = await createNote(ctx, { title: 'B' })

    const detailA = await getNote(ctx, a.id)
    expect(detailA.wikiLinks).toEqual([
      { title: 'B', noteId: b.id },
      { title: 'Missing', noteId: null },
    ])
    expect((await getNote(ctx, b.id)).backlinks.map((n) => n.title)).toEqual(['A'])

    await updateNote(ctx, a.id, { title: 'A', body: 'No links now.' })
    expect((await getNote(ctx, b.id)).backlinks).toEqual([])
  })

  it('drops references to projects and tasks that do not exist for the user', async () => {
    const { ctx, project } = await setup()
    const note = await createNote(ctx, { title: 'N', projectIds: [project.id, '999'], taskIds: ['998'] })
    expect(note).toMatchObject({ projectIds: [project.id], taskIds: [] })
  })

  it('keeps omitted fields on update and re-derives link keys from a new body', async () => {
    const { ctx, project } = await setup()
    const note = await createNote(ctx, { title: 'N', body: 'old', tags: ['a'], projectIds: [project.id] })
    const updated = await updateNote(ctx, note.id, { body: 'See [[Other]]' })
    expect(updated).toMatchObject({ title: 'N', tags: ['a'], projectIds: [project.id], linkKeys: ['other'] })
  })

  it('keeps every change when the same note is edited in parallel', async () => {
    const { ctx, project, store } = await setup()
    const note = await createNote(ctx, { title: 'N', body: 'old' })

    await Promise.all([
      updateNote(ctx, note.id, { body: 'See [[Other]]' }),
      updateNote(ctx, note.id, { tags: ['a'] }),
      updateNote(ctx, note.id, { projectIds: [project.id] }),
    ])

    expect(store.notes.get(note.id)).toMatchObject({
      body: 'See [[Other]]',
      linkKeys: ['other'],
      tags: ['a'],
      projectIds: [project.id],
    })
  })

  it('counts tags', async () => {
    const { ctx } = createInMemoryContext()
    await createNote(ctx, { title: '1', tags: 'rust, ideas' })
    await createNote(ctx, { title: '2', tags: 'rust' })
    expect(await listTags(ctx)).toEqual([
      { tag: 'rust', count: 2 },
      { tag: 'ideas', count: 1 },
    ])
  })
})

describe('done history', () => {
  const setupHistory = async () => {
    const env = await setup()
    const { ctx, clock, project } = env
    await createTask(ctx, { projectId: project.id, title: 'Open' })
    // Completed one minute apart, so "newest" is well defined.
    for (let i = 0; i < BOARD_DONE_LIMIT + 10; i++) {
      clock.current = new Date(clock.current.getTime() + 60_000)
      await createTask(ctx, { projectId: project.id, title: `Done ${i}`, status: 'done' })
    }
    return env
  }

  it('shows only the newest done tasks on the board, and all of them on request', async () => {
    const { ctx, project } = await setupHistory()

    const board = await getProjectBoard(ctx, project.id)
    const done = board.tasks.filter((t) => t.status === 'done')
    expect(done).toHaveLength(BOARD_DONE_LIMIT)
    expect(done.map((t) => t.title)).toContain(`Done ${BOARD_DONE_LIMIT + 9}`)
    expect(done.map((t) => t.title)).not.toContain('Done 0')
    expect(board.tasks.some((t) => t.title === 'Open')).toBe(true)
    expect(board.hiddenDoneCount).toBe(10)

    const all = await getProjectBoard(ctx, project.id, { allDone: true })
    expect(all.tasks.filter((t) => t.status === 'done')).toHaveLength(BOARD_DONE_LIMIT + 10)
    expect(all.hiddenDoneCount).toBe(0)
  })

  it('counts hidden done tasks in progress', async () => {
    const { ctx, project } = await setupHistory()
    const expected = { total: BOARD_DONE_LIMIT + 11, done: BOARD_DONE_LIMIT + 10 }
    expect((await getProjectBoard(ctx, project.id)).project.progress).toMatchObject(expected)
    expect((await listProjects(ctx))[0].progress).toMatchObject(expected)
  })

  it('reports a project without tasks as empty', async () => {
    const { ctx } = await setup()
    expect((await listProjects(ctx))[0].progress).toEqual({
      total: 0,
      done: 0,
      percent: 0,
      byStatus: { todo: 0, in_progress: 0, review: 0, done: 0 },
    })
  })
})

describe('dashboard', () => {
  it('summarizes overdue, due soon and completed work', async () => {
    const { ctx, project } = await setup()
    await createTask(ctx, { projectId: project.id, title: 'Late', dueDate: '2026-10-19' })
    await createTask(ctx, { projectId: project.id, title: 'Soon', dueDate: '2026-10-23' })
    await createTask(ctx, { projectId: project.id, title: 'Done', status: 'done' })
    await createNote(ctx, { title: 'Note' })

    const dashboard = await getDashboard(ctx)
    expect(dashboard.overdue.map((t) => [t.title, t.projectName])).toEqual([['Late', 'Launch']])
    expect(dashboard.dueSoon.map((t) => t.title)).toEqual(['Soon'])
    expect(dashboard.totals).toEqual({ openTasks: 2, doneThisWeek: 1, notes: 1 })
    expect(dashboard.projects[0].progress.percent).toBe(33)
  })

  it('counts only tasks completed in the last 7 days as done this week', async () => {
    const { ctx, clock, project } = await setup()
    await createTask(ctx, { projectId: project.id, title: 'Old', status: 'done' })
    clock.current = new Date(clock.current.getTime() + 8 * 24 * 60 * 60 * 1000)
    await createTask(ctx, { projectId: project.id, title: 'Recent', status: 'done' })
    await createTask(ctx, { projectId: project.id, title: 'Open', status: 'in_progress' })

    const dashboard = await getDashboard(ctx)
    expect(dashboard.totals).toMatchObject({ openTasks: 1, doneThisWeek: 1 })
    expect(dashboard.inProgress.map((t) => t.title)).toEqual(['Open'])
  })

  it('lists every task in progress, most urgent first', async () => {
    const { ctx, project } = await setup()
    for (let i = 1; i <= 12; i++) {
      await createTask(ctx, { projectId: project.id, title: `Task ${i}`, status: 'in_progress' })
    }
    await createTask(ctx, { projectId: project.id, title: 'Urgent', status: 'in_progress', priority: 'high' })

    const { inProgress } = await getDashboard(ctx)
    expect(inProgress).toHaveLength(13)
    expect(inProgress[0].title).toBe('Urgent')
  })
})

describe('search', () => {
  it('returns projects, tasks with their project, and notes per kind', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Launch checklist', description: 'Print flyers' })
    const note = await createNote(ctx, { title: 'Retro', body: 'The launch went well' })
    await createTask(ctx, { projectId: project.id, title: 'Unrelated' })

    const results = await search(ctx, { query: 'laun' })
    expect(results.projects.map((r) => r.project.id)).toEqual([project.id])
    expect(results.tasks).toEqual([
      { task, project: { id: project.id, name: 'Launch', color: 'sky', status: 'active' }, snippet: 'Print flyers' },
    ])
    expect(results.notes.map((r) => r.note.id)).toEqual([note.id])
    expect(results.notes[0].note).not.toHaveProperty('body')
  })

  it('filters by kind, limits per kind and ignores empty queries', async () => {
    const { ctx, project } = await setup()
    for (const title of ['Launch A', 'Launch B', 'Launch C']) await createTask(ctx, { projectId: project.id, title })

    const tasksOnly = await search(ctx, { query: 'launch', kinds: ['task'], limit: 2 })
    expect(tasksOnly.projects).toEqual([])
    expect(tasksOnly.tasks).toHaveLength(2)
    expect(await search(ctx, { query: '  ?! ' })).toEqual({ projects: [], tasks: [], notes: [] })
    await expect(search(ctx, { query: 'x', limit: 500 })).rejects.toThrow(ValidationError)
  })
})

describe('task brief', () => {
  it('gathers the task, repo and spec notes, task specs first', async () => {
    const { ctx, project } = await setup()
    await updateProject(ctx, project.id, { repo: 'gibic/laci-api' })
    const task = await createTask(ctx, {
      projectId: project.id,
      title: 'Add tags',
      description: 'Let users tag bookmarks',
      acceptanceCriteria: '- tags filter works',
    })
    await createNote(ctx, { title: 'API spec', body: 'Project-wide spec', tags: ['spec'], projectIds: [project.id] })
    await createNote(ctx, { title: 'Tag spec', body: 'Tag details', tags: ['spec'], taskIds: [task.id] })
    await createNote(ctx, { title: 'Ideas', body: 'Maybe colors', taskIds: [task.id] })

    const brief = await getTaskBrief(ctx, task.id)
    expect(brief.reference).toBe(`tracker-task:${task.id}`)
    expect(brief.project).toMatchObject({ name: 'Launch', repo: 'gibic/laci-api' })
    expect(brief.task.acceptanceCriteria).toBe('- tags filter works')
    expect(brief.specs.map((n) => [n.title, n.body, n.truncated])).toEqual([
      ['Tag spec', 'Tag details', false],
      ['API spec', 'Project-wide spec', false],
    ])
    expect(brief.relatedNotes.map((n) => n.title)).toEqual(['Ideas'])
    expect(brief.readiness).toEqual({ ready: true, missing: [], notSet: [], blocked: false })

    const [summary] = await ctx.tasks.listSummaries({ ids: [task.id] })
    expect(summary).not.toHaveProperty('acceptanceCriteria')
  })

  it('says what is missing before an agent starts', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, { projectId: project.id, title: 'Vague' })
    expect((await getTaskBrief(ctx, task.id)).readiness).toEqual({
      ready: false,
      missing: ['description', 'acceptanceCriteria'],
      notSet: ['repo', 'spec'],
      blocked: false,
    })
    await expect(getTaskBrief(ctx, '404')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('carries acceptance criteria to the next occurrence of a repeating task', async () => {
    const { ctx, project } = await setup()
    const task = await createTask(ctx, {
      projectId: project.id,
      title: 'Weekly backup check',
      acceptanceCriteria: 'Restore works',
      recurrence: 'weekly',
    })
    await updateTask(ctx, task.id, { status: 'done' })
    const board = await getProjectBoard(ctx, project.id)
    const next = board.tasks.find((t) => t.status === 'todo')
    expect(next?.acceptanceCriteria).toBe('Restore works')
  })
})

describe('task dependencies', () => {
  it('links tasks across projects and reads both sides', async () => {
    const { ctx, project } = await setup()
    const other = await createProject(ctx, { name: 'Backend', color: 'violet' })
    const api = await createTask(ctx, { projectId: other.id, title: 'API' })
    const ui = await createTask(ctx, { projectId: project.id, title: 'UI' })

    const updated = await addTaskBlocker(ctx, { taskId: ui.id, blockerId: api.id })
    expect(updated.blockedBy).toEqual([api.id])
    // Adding it again changes nothing.
    expect((await addTaskBlocker(ctx, { taskId: ui.id, blockerId: api.id })).blockedBy).toEqual([api.id])

    const uiDeps = await getTaskDependencies(ctx, ui.id)
    expect(uiDeps.blocked).toBe(true)
    expect(uiDeps.blockedBy).toEqual([
      { id: api.id, title: 'API', status: 'todo', project: { id: other.id, name: 'Backend', status: 'active' } },
    ])
    expect((await getTaskDependencies(ctx, api.id)).blocks.map((t) => t.title)).toEqual(['UI'])

    const board = await getProjectBoard(ctx, project.id)
    expect(board.dependencies[ui.id].blocked).toBe(true)

    await moveTask(ctx, { taskId: api.id, status: 'done' })
    expect((await getTaskDependencies(ctx, ui.id)).blocked).toBe(false)

    await removeTaskBlocker(ctx, { taskId: ui.id, blockerId: api.id })
    expect(await getTaskDependencies(ctx, ui.id)).toEqual({ blockedBy: [], blocks: [], blocked: false })
  })

  it('refuses self links, loops, unknown tasks and archived projects', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B' })
    const c = await createTask(ctx, { projectId: project.id, title: 'C' })

    await expect(addTaskBlocker(ctx, { taskId: a.id, blockerId: a.id })).rejects.toBeInstanceOf(ValidationError)
    await addTaskBlocker(ctx, { taskId: a.id, blockerId: b.id })
    await addTaskBlocker(ctx, { taskId: b.id, blockerId: c.id })
    await expect(addTaskBlocker(ctx, { taskId: c.id, blockerId: a.id })).rejects.toThrow(/loop/)
    await expect(addTaskBlocker(ctx, { taskId: a.id, blockerId: '404' })).rejects.toBeInstanceOf(NotFoundError)

    const archived = await createProject(ctx, { name: 'Old', color: 'slate' })
    const old = await createTask(ctx, { projectId: archived.id, title: 'Old' })
    await setProjectArchived(ctx, archived.id, true)
    await expect(addTaskBlocker(ctx, { taskId: old.id, blockerId: a.id })).rejects.toBeInstanceOf(ValidationError)
    // A task in an archived project can still block an active one.
    expect((await addTaskBlocker(ctx, { taskId: c.id, blockerId: old.id })).blockedBy).toEqual([old.id])
  })

  it('takes turns so two links cannot close a loop together', async () => {
    const { ctx, project } = await setup()
    const a = await createTask(ctx, { projectId: project.id, title: 'A' })
    const b = await createTask(ctx, { projectId: project.id, title: 'B' })
    const results = await Promise.allSettled([
      addTaskBlocker(ctx, { taskId: a.id, blockerId: b.id }),
      addTaskBlocker(ctx, { taskId: b.id, blockerId: a.id }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('drops links to deleted tasks; copies and next occurrences keep their blockers', async () => {
    const { ctx, project } = await setup()
    const blocker = await createTask(ctx, { projectId: project.id, title: 'Blocker' })
    const gone = await createTask(ctx, { projectId: project.id, title: 'Gone' })
    const weekly = await createTask(ctx, { projectId: project.id, title: 'Weekly', recurrence: 'weekly' })
    await addTaskBlocker(ctx, { taskId: weekly.id, blockerId: blocker.id })
    await addTaskBlocker(ctx, { taskId: weekly.id, blockerId: gone.id })
    await deleteTask(ctx, gone.id)
    expect((await getTaskDependencies(ctx, weekly.id)).blockedBy.map((t) => t.title)).toEqual(['Blocker'])

    const copy = await duplicateTask(ctx, weekly.id)
    expect(copy.blockedBy).toEqual([blocker.id])

    await moveTask(ctx, { taskId: weekly.id, status: 'done' })
    const { tasks } = await getProjectBoard(ctx, project.id)
    const next = tasks.find((t) => t.title === 'Weekly' && t.status === 'todo' && t.id !== copy.id)!
    expect(next.blockedBy).toEqual([blocker.id])
    expect((await getTaskDependencies(ctx, blocker.id)).blocks.map((t) => t.id).sort()).toEqual(
      [weekly.id, copy.id, next.id].sort(),
    )
  })
})
