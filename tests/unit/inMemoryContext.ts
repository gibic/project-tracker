import type { AppContext } from '@/application/context'
import type {
  NoteRepository,
  ProjectRepository,
  SearchHit,
  SearchRepository,
  StatusCounts,
  TaskFilter,
  TaskRepository,
} from '@/application/ports/repositories'
import type { Note } from '@/domain/notes/note'
import type { BlockerLink } from '@/domain/tasks/dependencies'
import type { Project } from '@/domain/projects/project'
import type { Task } from '@/domain/tasks/task'

import { titleKey } from '@/domain/notes/note'
import { NotFoundError } from '@/domain/shared/errors'
import { emptyStatusCounts } from '@/domain/tasks/progress'
import { matchesSearchTerms, type SearchKind } from '@/domain/search/search'

/** In-memory adapters for the application ports. Same contracts as the Payload ones, no database. */
export const createInMemoryContext = (now = new Date('2026-10-21T09:00:00.000Z')) => {
  let seq = 0
  const nextId = () => String(++seq)
  const clock = { current: now }
  const stamp = () => new Date(clock.current)

  const projects = new Map<string, Project>()
  const tasks = new Map<string, Task>()
  const notes = new Map<string, Note>()
  // Like the `notes_rels` foreign keys (ON DELETE CASCADE): deleting a task drops it from notes.
  // `tasks_rels` cascades the same way: a deleted task stops blocking others.
  const dropTaskFromNotes = (taskId: string) => {
    for (const note of notes.values()) note.taskIds = note.taskIds.filter((t) => t !== taskId)
    for (const task of tasks.values()) {
      if (task.blockedBy.includes(taskId)) task.blockedBy = task.blockedBy.filter((t) => t !== taskId)
    }
  }
  const blockerLinks = (filter: { taskIds?: string[]; blockerIds?: string[] }): BlockerLink[] =>
    [...tasks.values()]
      .sort((a, b) => Number(a.id) - Number(b.id))
      .flatMap((t) => t.blockedBy.map((blockerId) => ({ taskId: t.id, blockerId })))
      .filter(
        (l) =>
          tasks.has(l.blockerId) &&
          (Boolean(filter.taskIds?.includes(l.taskId)) || Boolean(filter.blockerIds?.includes(l.blockerId))),
      )
  // Blocker changes take turns, like the advisory lock in the Payload adapter.
  let blockerTurn: Promise<unknown> = Promise.resolve()

  const projectRepo: ProjectRepository = {
    async list(filter = {}) {
      return [...projects.values()]
        .filter((p) => !filter.status || p.status === filter.status)
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    async findById(id) {
      return projects.get(id) ?? null
    },
    async create(data) {
      const project: Project = { ...data, id: nextId(), status: 'active', createdAt: stamp(), updatedAt: stamp() }
      projects.set(project.id, project)
      return project
    },
    async update(id, patch) {
      const project = { ...projects.get(id)!, ...patch, updatedAt: stamp() }
      projects.set(id, project)
      return project
    },
    async deleteWithTasks(id) {
      for (const task of [...tasks.values()]) {
        if (task.projectId !== id) continue
        tasks.delete(task.id)
        dropTaskFromNotes(task.id)
      }
      projects.delete(id)
      for (const note of notes.values()) note.projectIds = note.projectIds.filter((p) => p !== id)
    },
  }

  const listTasks = (filter: TaskFilter): Task[] => {
    const matching = [...tasks.values()]
      .filter(
        (t) =>
          (!filter.projectId || t.projectId === filter.projectId) &&
          (!filter.projectIds || filter.projectIds.includes(t.projectId)) &&
          (!filter.ids || filter.ids.includes(t.id)) &&
          (!filter.status || t.status === filter.status) &&
          (!filter.excludeStatus || t.status !== filter.excludeStatus) &&
          (!filter.dueBefore || (t.dueDate !== null && t.dueDate < filter.dueBefore)),
      )
      .sort((a, b) =>
        filter.completedOrder === 'newest'
          ? (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0) || a.position - b.position
          : a.position - b.position,
      )
    return filter.limit === undefined ? matching : matching.slice(0, filter.limit)
  }

  const taskRepo: TaskRepository = {
    async list(filter = {}) {
      return listTasks(filter)
    },
    async listSummaries(filter = {}) {
      return listTasks(filter).map(
        ({
          description: _description,
          acceptanceCriteria: _acceptanceCriteria,
          checklist: _checklist,
          pullRequests: _pullRequests,
          blockedBy: _blockedBy,
          ...summary
        }) =>
          summary,
      )
    },
    async countByStatus(projectIds) {
      const counts: Record<string, StatusCounts> = {}
      for (const t of tasks.values()) {
        if (projectIds.includes(t.projectId)) (counts[t.projectId] ??= emptyStatusCounts())[t.status] += 1
      }
      return counts
    },
    async countCompletedSince(projectIds, since) {
      return [...tasks.values()].filter(
        (t) => projectIds.includes(t.projectId) && t.completedAt !== null && t.completedAt >= since,
      ).length
    },
    async findById(id) {
      return tasks.get(id) ?? null
    },
    async maxPosition(projectId, status) {
      const positions = [...tasks.values()]
        .filter((t) => t.projectId === projectId && t.status === status)
        .map((t) => t.position)
      return positions.length ? Math.max(...positions) : null
    },
    async nextPosition(projectId, status, after) {
      const positions = [...tasks.values()]
        .filter((t) => t.projectId === projectId && t.status === status && t.position > after)
        .map((t) => t.position)
      return positions.length ? Math.min(...positions) : null
    },
    async create(data) {
      const task: Task = { ...data, id: nextId(), createdAt: stamp(), updatedAt: stamp() }
      tasks.set(task.id, task)
      return task
    },
    async update(id, patch, precondition) {
      precondition?.(tasks.get(id)!)
      const task = { ...tasks.get(id)!, ...patch, updatedAt: stamp() }
      tasks.set(id, task)
      return task
    },
    // No await between read and write, so it is atomic like the row lock in the Payload adapter.
    async updateChecklist(id, change) {
      const current = tasks.get(id)
      if (!current) throw new NotFoundError('Task', id)
      const task = { ...current, checklist: change(current.checklist), updatedAt: stamp() }
      tasks.set(id, task)
      return task
    },
    async updatePullRequests(id, change) {
      const current = tasks.get(id)
      if (!current) throw new NotFoundError('Task', id)
      const task = { ...current, pullRequests: change(current.pullRequests), updatedAt: stamp() }
      tasks.set(id, task)
      return task
    },
    async listBlockerLinks(filter) {
      return blockerLinks(filter)
    },
    updateBlockedBy(id, change) {
      const turn = blockerTurn.then(async () => {
        const current = tasks.get(id)
        if (!current) throw new NotFoundError('Task', id)
        const blockedBy = await change(current.blockedBy, async (taskIds) => blockerLinks({ taskIds }))
        const task = { ...tasks.get(id)!, blockedBy, updatedAt: stamp() }
        tasks.set(id, task)
        return task
      })
      blockerTurn = turn.catch(() => undefined)
      return turn
    },
    // No await between read and writes, so it is atomic like the transaction in the Payload adapter.
    async createNextOccurrence(id, next) {
      const task = tasks.get(id)
      if (!task?.recurrence) return
      const created: Task = { ...next, id: nextId(), createdAt: stamp(), updatedAt: stamp() }
      tasks.set(created.id, created)
      tasks.set(id, { ...task, recurrence: null, updatedAt: stamp() })
    },
    async delete(id) {
      tasks.delete(id)
      dropTaskFromNotes(id)
    },
  }

  const summary = ({ body: _body, ...rest }: Note) => rest

  const noteRepo: NoteRepository = {
    async list(filter = {}) {
      return [...notes.values()]
        .filter(
          (n) =>
            (!filter.ids || filter.ids.includes(n.id)) &&
            (!filter.search || n.title.toLowerCase().includes(filter.search.toLowerCase())) &&
            (!filter.tag || n.tags.includes(filter.tag)) &&
            (!filter.projectId || n.projectIds.includes(filter.projectId)) &&
            (!filter.taskIds || n.taskIds.some((id) => filter.taskIds!.includes(id))) &&
            (!filter.linksToKey || n.linkKeys.includes(filter.linksToKey)),
        )
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, filter.limit ?? Infinity)
        .map(summary)
    },
    async count() {
      return notes.size
    },
    async findById(id) {
      return notes.get(id) ?? null
    },
    async findByTitleKeys(keys) {
      return [...notes.values()].filter((n) => keys.includes(titleKey(n.title))).map(summary)
    },
    async create(data) {
      const note: Note = { ...data, id: nextId(), createdAt: stamp(), updatedAt: stamp() }
      notes.set(note.id, note)
      return note
    },
    async update(id, patch) {
      const note = { ...notes.get(id)!, ...patch, updatedAt: stamp() }
      notes.set(id, note)
      return note
    },
    async delete(id) {
      notes.delete(id)
    },
  }

  /** Prefix matching like the Postgres adapter; a title match ranks above a body match. */
  const searchRepo: SearchRepository = {
    async search({ terms, kinds, limit }) {
      const documents: Record<SearchKind, { id: string; title: string; text: string; updatedAt: Date }[]> = {
        project: [...projects.values()].map((p) => ({ ...p, title: p.name, text: p.description })),
        task: [...tasks.values()].map((t) => ({ ...t, text: t.description })),
        note: [...notes.values()].map((n) => ({ ...n, text: n.body })),
      }
      return kinds.flatMap((kind) =>
        documents[kind]
          .filter((d) => matchesSearchTerms(`${d.title} ${d.text}`, terms))
          .map((d) => ({ doc: d, rank: matchesSearchTerms(d.title, terms) ? 2 : 1 }))
          .sort((a, b) => b.rank - a.rank || b.doc.updatedAt.getTime() - a.doc.updatedAt.getTime())
          .slice(0, limit)
          .map(({ doc, rank }): SearchHit => ({ kind, id: doc.id, rank, snippet: doc.text.slice(0, 120) })),
      )
    },
  }

  const ctx: AppContext = {
    projects: projectRepo,
    tasks: taskRepo,
    notes: noteRepo,
    search: searchRepo,
    richText: { toHtml: async (markdown) => `<p>${markdown}</p>` },
    clock: { now: () => new Date(clock.current) },
  }

  return { ctx, clock, store: { projects, tasks, notes } }
}
