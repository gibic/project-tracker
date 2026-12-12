import type { AppContext } from '../context'
import type { Project } from '@/domain/projects/project'
import type { ID } from '@/domain/shared/types'
import type { Task, TaskStatus } from '@/domain/tasks/task'

import { assertProjectIsActive } from '@/domain/projects/project'
import { NotFoundError } from '@/domain/shared/errors'
import {
  addBlocker,
  assertNotSelf,
  cycleError,
  isBlocked,
  removeBlocker,
  wouldCreateCycle,
} from '@/domain/tasks/dependencies'

/** The other end of a dependency, with enough to show and link it from any project. */
export interface LinkedTask {
  id: ID
  title: string
  status: TaskStatus
  project: Pick<Project, 'id' | 'name' | 'status'>
}

export interface TaskDependencies {
  /** Tasks that must be done before this one, in the order they were added. */
  blockedBy: LinkedTask[]
  /** Tasks waiting on this one. */
  blocks: LinkedTask[]
  /** True while a task in `blockedBy` is not done. */
  blocked: boolean
}

export const noDependencies = (): TaskDependencies => ({ blockedBy: [], blocks: [], blocked: false })

/**
 * Both sides of the dependencies of these tasks, keyed by task id. Tasks with no links are absent.
 * Tasks on the other end may be in any project, archived ones included.
 */
export const loadDependencies = async (ctx: AppContext, taskIds: ID[]): Promise<Record<ID, TaskDependencies>> => {
  if (taskIds.length === 0) return {}
  const links = await ctx.tasks.listBlockerLinks({ taskIds, blockerIds: taskIds })
  if (links.length === 0) return {}

  const otherIds = [...new Set(links.flatMap((l) => [l.taskId, l.blockerId]))]
  const [tasks, projects] = await Promise.all([ctx.tasks.listSummaries({ ids: otherIds }), ctx.projects.list()])
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const linked = new Map<ID, LinkedTask>()
  for (const task of tasks) {
    const project = projectById.get(task.projectId)
    if (!project) continue
    const { id, name, status } = project
    linked.set(task.id, { id: task.id, title: task.title, status: task.status, project: { id, name, status } })
  }

  const wanted = new Set(taskIds)
  const result: Record<ID, TaskDependencies> = {}
  for (const { taskId, blockerId } of links) {
    const blocker = linked.get(blockerId)
    const blocked = linked.get(taskId)
    if (!blocker || !blocked) continue
    if (wanted.has(taskId)) (result[taskId] ??= noDependencies()).blockedBy.push(blocker)
    if (wanted.has(blockerId)) (result[blockerId] ??= noDependencies()).blocks.push(blocked)
  }
  for (const deps of Object.values(result)) deps.blocked = isBlocked(deps.blockedBy)
  return result
}

export const getTaskDependencies = async (ctx: AppContext, taskId: ID): Promise<TaskDependencies> => {
  const task = await ctx.tasks.findById(taskId)
  if (!task) throw new NotFoundError('Task', taskId)
  return (await loadDependencies(ctx, [task.id]))[task.id] ?? noDependencies()
}

export interface BlockerInput {
  /** The task that waits. Its project must be active. */
  taskId: ID
  /** The task it waits on, in any of the user's projects. */
  blockerId: ID
}

const requireTask = async (ctx: AppContext, id: ID): Promise<Task> => {
  const task = await ctx.tasks.findById(id)
  if (!task) throw new NotFoundError('Task', id)
  return task
}

// Not `requireProject` from projects/useCases: that module loads this one for the board.
const requireEditableTask = async (ctx: AppContext, id: ID): Promise<Task> => {
  const task = await requireTask(ctx, id)
  const project = await ctx.projects.findById(task.projectId)
  if (!project) throw new NotFoundError('Project', task.projectId)
  assertProjectIsActive(project)
  return task
}

/** Makes `taskId` blocked by `blockerId`. Refuses a task blocking itself and links that close a loop. */
export const addTaskBlocker = async (ctx: AppContext, { taskId, blockerId }: BlockerInput): Promise<Task> => {
  assertNotSelf(taskId, blockerId)
  const task = await requireEditableTask(ctx, taskId)
  const blocker = await requireTask(ctx, blockerId)

  return ctx.tasks.updateBlockedBy(task.id, async (current, linksOf) => {
    if (current.includes(blocker.id)) return current
    if (await wouldCreateCycle(task.id, blocker.id, linksOf)) throw cycleError()
    return addBlocker(current, blocker.id)
  })
}

/** Removing a blocker that is not there changes nothing. */
export const removeTaskBlocker = async (ctx: AppContext, { taskId, blockerId }: BlockerInput): Promise<Task> => {
  const task = await requireEditableTask(ctx, taskId)
  return ctx.tasks.updateBlockedBy(task.id, async (current) => removeBlocker(current, blockerId))
}
