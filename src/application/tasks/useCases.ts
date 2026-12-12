import type { AppContext } from '../context'
import type { ID } from '@/domain/shared/types'
import type { Task, TaskInput, TaskStatus } from '@/domain/tasks/task'

import { assertProjectIsActive } from '@/domain/projects/project'
import { NotFoundError, ValidationError } from '@/domain/shared/errors'
import { definedFields, givenFields } from '@/domain/shared/validation'
import {
  addChecklistItem as addItem,
  buildChecklist,
  moveChecklistItem as moveItem,
  parseChecklistItemId,
  parseChecklistText,
  parseChecklistTexts,
  removeChecklistItem as removeItem,
  resetChecklist,
  updateChecklistItem as updateItem,
  type ChecklistItem,
} from '@/domain/tasks/checklist'
import { nextDueDate } from '@/domain/tasks/recurrence'
import {
  applyStatusChange,
  parseTaskStatus,
  POSITION_STEP,
  positionBetween,
  validateTaskInput,
} from '@/domain/tasks/task'
import { requireProject } from '../projects/useCases'

/** Limits on status changes for callers with less say than the owner (MCP agents). */
export interface StatusChangeOptions {
  /** Whether a done task may move back to another status. Default true (the owner). */
  canReopen?: boolean
}

const assertMayChangeStatus = (from: TaskStatus, to: TaskStatus, { canReopen = true }: StatusChangeOptions) => {
  if (from === 'done' && to !== 'done' && !canReopen) {
    throw new ValidationError('This task is done. Only the owner can reopen it.')
  }
}

/**
 * The same check again on the stored task, under the write's lock: the owner may have marked the task
 * done after this request read it. Only callers that may not reopen need it.
 */
const statusPrecondition = (to: TaskStatus, options: StatusChangeOptions) =>
  options.canReopen === false ? (current: Task) => assertMayChangeStatus(current.status, to, options) : undefined

const newIds = (count: number): ID[] => Array.from({ length: count }, () => crypto.randomUUID())

const requireTask = async (ctx: AppContext, id: ID): Promise<Task> => {
  const task = await ctx.tasks.findById(id)
  if (!task) throw new NotFoundError('Task', id)
  return task
}

const requireEditableTask = async (ctx: AppContext, id: ID): Promise<Task> => {
  const task = await requireTask(ctx, id)
  assertProjectIsActive(await requireProject(ctx, task.projectId))
  return task
}

/**
 * Completing a repeating task creates its next occurrence at the bottom of the todo column.
 * The recurrence moves to the new task, so the completed one stays as history and
 * reopening and completing it again does not create a second copy.
 */
const recurIfCompleted = async (ctx: AppContext, previous: TaskStatus, task: Task): Promise<Task> => {
  if (previous === 'done' || task.status !== 'done' || !task.recurrence) return task
  // Another request completing the same task got here first and creates the occurrence.
  if (!(await ctx.tasks.claimRecurrence(task.id))) return requireTask(ctx, task.id)

  try {
    const max = await ctx.tasks.maxPosition(task.projectId, 'todo')
    await ctx.tasks.create({
      projectId: task.projectId,
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptanceCriteria,
      priority: task.priority,
      recurrence: task.recurrence,
      checklist: resetChecklist(task.checklist, newIds(task.checklist.length)),
      pullRequests: [],
      // The next occurrence waits on the same tasks; a blocker that is done no longer blocks.
      blockedBy: task.blockedBy,
      dueDate: nextDueDate(task.recurrence, task.dueDate, ctx.clock.now(), ctx.clock.timeZone),
      status: 'todo',
      completedAt: null,
      position: positionBetween(max, null),
    })
  } catch (error) {
    // Give the recurrence back so the series is not lost.
    await ctx.tasks.update(task.id, { recurrence: task.recurrence })
    throw error
  }
  return requireTask(ctx, task.id)
}

export type CreateTaskInput = Partial<Record<keyof TaskInput, unknown>> & {
  projectId: ID
  status?: unknown
  /** Checklist item texts, in order. */
  checklist?: unknown
}

/** New tasks go to the bottom of their column. */
export const createTask = async (ctx: AppContext, input: CreateTaskInput): Promise<Task> => {
  const project = await requireProject(ctx, input.projectId)
  assertProjectIsActive(project)

  const fields = validateTaskInput(input)
  const texts = parseChecklistTexts(input.checklist)
  const status = input.status === undefined ? 'todo' : parseTaskStatus(input.status)
  const max = await ctx.tasks.maxPosition(project.id, status)

  const task = await ctx.tasks.create({
    ...fields,
    checklist: buildChecklist(texts, newIds(texts.length)),
    pullRequests: [],
    blockedBy: [],
    projectId: project.id,
    position: positionBetween(max, null),
    ...applyStatusChange({ status: 'todo', completedAt: null }, status, ctx.clock.now()),
  })
  return recurIfCompleted(ctx, 'todo', task)
}

export const updateTask = async (
  ctx: AppContext,
  id: ID,
  input: Partial<Record<keyof TaskInput, unknown>> & { status?: unknown },
  options: StatusChangeOptions = {},
): Promise<Task> => {
  const task = await requireEditableTask(ctx, id)
  const given = definedFields(input)
  const fields = givenFields(validateTaskInput({ ...task, ...given }), given)

  if (input.status === undefined || input.status === task.status) return ctx.tasks.update(id, fields)

  // Changing status from the edit form behaves like dropping the task at the bottom of the new column.
  const status = parseTaskStatus(input.status)
  assertMayChangeStatus(task.status, status, options)
  const max = await ctx.tasks.maxPosition(task.projectId, status)
  const updated = await ctx.tasks.update(
    id,
    { ...fields, ...applyStatusChange(task, status, ctx.clock.now()), position: positionBetween(max, null) },
    statusPrecondition(status, options),
  )
  return recurIfCompleted(ctx, task.status, updated)
}

/**
 * Position between two neighbours in a column. Halving the same gap ~50 times runs out of
 * float precision; then the column is renumbered in order with a free slot right below
 * `before` (or right above `after` when there is no `before`), like checklist `renumber`.
 */
const slotBetween = async (
  ctx: AppContext,
  projectId: ID,
  status: TaskStatus,
  movingId: ID | null,
  before: { id: ID; position: number } | null,
  after: { id?: ID; position: number } | null,
): Promise<number> => {
  const position = positionBetween(before?.position, after?.position)
  if ((!before || position > before.position) && (!after || position < after.position)) return position

  const column = (await ctx.tasks.listSummaries({ projectId, status })).filter((t) => t.id !== movingId)
  const index = Math.max(
    0,
    before ? column.findIndex((t) => t.id === before.id) + 1 : column.findIndex((t) => t.id === after?.id),
  )
  // Sequential on purpose: this is rare, and it leaves the small DB pool to other requests.
  for (const [i, other] of column.entries()) {
    const renumbered = (i < index ? i + 1 : i + 2) * POSITION_STEP
    if (other.position !== renumbered) await ctx.tasks.update(other.id, { position: renumbered })
  }
  return (index + 1) * POSITION_STEP
}

export interface MoveTaskInput {
  taskId: ID
  status: unknown
  /** Task that ends up directly above the moved task; omit for the top of the column. */
  beforeId?: ID | null
  /** Task that ends up directly below the moved task; omit for the bottom of the column. */
  afterId?: ID | null
}

/** Moves a task within or across status columns, keeping other tasks untouched. */
export const moveTask = async (
  ctx: AppContext,
  input: MoveTaskInput,
  options: StatusChangeOptions = {},
): Promise<Task> => {
  const task = await requireEditableTask(ctx, input.taskId)
  const status = parseTaskStatus(input.status)
  assertMayChangeStatus(task.status, status, options)

  const neighbour = async (id: ID | null | undefined): Promise<Task | null> => {
    if (!id) return null
    if (id === task.id) throw new ValidationError('A task cannot be positioned relative to itself')
    const other = await requireTask(ctx, id)
    if (other.projectId !== task.projectId || other.status !== status) {
      throw new ValidationError('Neighbour tasks must be in the target column')
    }
    return other
  }

  const [before, after] = await Promise.all([neighbour(input.beforeId), neighbour(input.afterId)])

  let position: number
  if (before || after) {
    position = await slotBetween(ctx, task.projectId, status, task.id, before, after)
  } else {
    // No neighbours (empty drop area, list-view checkbox, agents): append to the end of the column.
    // One indexed lookup instead of loading the column, which for `done` holds all history.
    // If the task is already last in this column, the max is its own position; it stays last.
    position = positionBetween(await ctx.tasks.maxPosition(task.projectId, status), null)
  }

  const moved = await ctx.tasks.update(
    task.id,
    { ...applyStatusChange(task, status, ctx.clock.now()), position },
    statusPrecondition(status, options),
  )
  return recurIfCompleted(ctx, task.status, moved)
}

/**
 * Copies a task, checklist (with fresh item ids) and blockers included, directly below the original in
 * its column. Nothing waits on the copy yet.
 */
export const duplicateTask = async (ctx: AppContext, id: ID): Promise<Task> => {
  const { createdAt: _c, updatedAt: _u, ...original } = await requireEditableTask(ctx, id)
  const { id: _id, ...task } = original
  const next = await ctx.tasks.nextPosition(task.projectId, task.status, task.position)
  return ctx.tasks.create({
    ...task,
    checklist: task.checklist.map((item) => ({ ...item, id: crypto.randomUUID() })),
    // The pull requests belong to the original task's work, not the copy's.
    pullRequests: [],
    position: await slotBetween(
      ctx,
      task.projectId,
      task.status,
      null,
      original,
      next === null ? null : { position: next },
    ),
  })
}

export const deleteTask = async (ctx: AppContext, id: ID): Promise<void> => {
  await requireEditableTask(ctx, id)
  await ctx.tasks.delete(id)
}

// Checklist. Each change rewrites the task's item list; only the touched item's position changes.
// The repository applies `change` to the latest list atomically, so parallel changes all survive.

const changeChecklist = async (
  ctx: AppContext,
  taskId: ID,
  change: (items: ChecklistItem[]) => ChecklistItem[],
): Promise<Task> => {
  const task = await requireEditableTask(ctx, taskId)
  return ctx.tasks.updateChecklist(task.id, change)
}

export interface AddChecklistItemInput {
  text: unknown
  /** Optional client-chosen UUID so the UI can add the item optimistically. */
  id?: unknown
}

/** Adds an item to the bottom of the task's checklist. */
export const addChecklistItem = async (ctx: AppContext, taskId: ID, input: AddChecklistItemInput): Promise<Task> => {
  const text = parseChecklistText(input.text)
  const id = input.id === undefined ? crypto.randomUUID() : parseChecklistItemId(input.id)
  return changeChecklist(ctx, taskId, (items) => addItem(items, { id, text }))
}

export const updateChecklistItem = async (
  ctx: AppContext,
  taskId: ID,
  itemId: ID,
  input: { text?: unknown; done?: unknown },
): Promise<Task> => {
  const patch: { text?: string; done?: boolean } = {}
  if (input.text !== undefined) patch.text = parseChecklistText(input.text)
  if (input.done !== undefined) {
    if (typeof input.done !== 'boolean') throw new ValidationError('done must be true or false', 'done')
    patch.done = input.done
  }
  return changeChecklist(ctx, taskId, (items) => updateItem(items, itemId, patch))
}

export interface MoveChecklistItemInput {
  /** Item that ends up directly above the moved item; omit for the top. */
  beforeId?: ID | null
  /** Item that ends up directly below the moved item; omit for the bottom. */
  afterId?: ID | null
}

export const moveChecklistItem = (
  ctx: AppContext,
  taskId: ID,
  itemId: ID,
  input: MoveChecklistItemInput,
): Promise<Task> => changeChecklist(ctx, taskId, (items) => moveItem(items, itemId, input))

export const removeChecklistItem = (ctx: AppContext, taskId: ID, itemId: ID): Promise<Task> =>
  changeChecklist(ctx, taskId, (items) => removeItem(items, itemId))
