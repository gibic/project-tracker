import type { AppContext } from '../context'
import type { NoteSummary } from '@/domain/notes/note'
import type { Project, ProjectInput } from '@/domain/projects/project'
import type { ID } from '@/domain/shared/types'
import type { Task } from '@/domain/tasks/task'

import { validateProjectInput } from '@/domain/projects/project'
import { NotFoundError } from '@/domain/shared/errors'
import { definedFields, givenFields } from '@/domain/shared/validation'
import { progressFromCounts, type Progress } from '@/domain/tasks/progress'
import { compareByPosition } from '@/domain/tasks/task'
import { loadDependencies, type TaskDependencies } from '../tasks/dependencies'

export interface ProjectWithProgress extends Project {
  progress: Progress
}

export const requireProject = async (ctx: AppContext, id: ID): Promise<Project> => {
  const project = await ctx.projects.findById(id)
  if (!project) throw new NotFoundError('Project', id)
  return project
}

export const listProjects = async (
  ctx: AppContext,
  { includeArchived = false }: { includeArchived?: boolean } = {},
): Promise<ProjectWithProgress[]> => {
  const projects = await ctx.projects.list(includeArchived ? {} : { status: 'active' })
  if (projects.length === 0) return []
  // Counts only: loading the tasks themselves would include every done task ever.
  const counts = await ctx.tasks.countByStatus(projects.map((p) => p.id))
  return projects.map((project) => ({ ...project, progress: progressFromCounts(counts[project.id] ?? {}) }))
}

export const createProject = async (
  ctx: AppContext,
  input: Partial<Record<keyof ProjectInput, unknown>>,
): Promise<Project> => ctx.projects.create(validateProjectInput(input))

/** Fields left `undefined` keep their current value. */
export const updateProject = async (
  ctx: AppContext,
  id: ID,
  input: Partial<Record<keyof ProjectInput, unknown>>,
): Promise<Project> => {
  const project = await requireProject(ctx, id)
  const given = definedFields(input)
  return ctx.projects.update(id, givenFields(validateProjectInput({ ...project, ...given }), given))
}

export const setProjectArchived = async (ctx: AppContext, id: ID, archived: boolean): Promise<Project> => {
  await requireProject(ctx, id)
  return ctx.projects.update(id, { status: archived ? 'archived' : 'active' })
}

/**
 * Deletes the project and its tasks. Notes are kept; the repositories drop references to deleted
 * projects and tasks from them (in Postgres, the note relationship rows cascade).
 */
export const deleteProject = async (ctx: AppContext, id: ID): Promise<void> => {
  await requireProject(ctx, id)
  await ctx.projects.deleteWithTasks(id)
}

/** The board shows only the most recently completed done tasks; older ones load on request. */
export const BOARD_DONE_LIMIT = 50

export interface ProjectBoard {
  project: ProjectWithProgress
  /** Open tasks, plus the newest `BOARD_DONE_LIMIT` done tasks unless `allDone` was requested. In board order. */
  tasks: Task[]
  /** Done tasks left out of `tasks`. */
  hiddenDoneCount: number
  /** Notes attached to the project itself. */
  notes: NoteSummary[]
  /** Notes attached to individual tasks, keyed by task id. */
  notesByTask: Record<ID, NoteSummary[]>
  /** "Blocked by" and "blocks" of the tasks in `tasks`, keyed by task id; tasks without links are absent. */
  dependencies: Record<ID, TaskDependencies>
}

export const getProjectBoard = async (
  ctx: AppContext,
  id: ID,
  { allDone = false }: { allDone?: boolean } = {},
): Promise<ProjectBoard> => {
  const project = await requireProject(ctx, id)
  const [open, done, counts] = await Promise.all([
    ctx.tasks.list({ projectId: id, excludeStatus: 'done' }),
    ctx.tasks.list({
      projectId: id,
      status: 'done',
      completedOrder: 'newest',
      limit: allDone ? undefined : BOARD_DONE_LIMIT,
    }),
    ctx.tasks.countByStatus([id]),
  ])
  const tasks = [...open, ...done].sort(compareByPosition)
  const progress = progressFromCounts(counts[id] ?? {})

  const taskIds = tasks.map((t) => t.id)
  const [projectNotes, taskNotes, dependencies] = await Promise.all([
    ctx.notes.list({ projectId: id }),
    taskIds.length ? ctx.notes.list({ taskIds }) : Promise.resolve([]),
    loadDependencies(ctx, taskIds),
  ])

  const visible = new Set(taskIds)
  const notesByTask: Record<ID, NoteSummary[]> = {}
  for (const note of taskNotes) {
    for (const taskId of note.taskIds) {
      if (!visible.has(taskId)) continue
      ;(notesByTask[taskId] ??= []).push(note)
    }
  }

  return {
    project: { ...project, progress },
    tasks,
    hiddenDoneCount: Math.max(0, progress.byStatus.done - done.length),
    notes: projectNotes,
    notesByTask,
    dependencies,
  }
}
