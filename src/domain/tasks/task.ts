import type { ID } from '../shared/types'
import type { ChecklistItem } from './checklist'
import type { PullRequestLink } from './pullRequests'

import { addDays, dayIn } from '../shared/calendar'
import { ValidationError } from '../shared/errors'
import { oneOf, optionalText, requireText } from '../shared/validation'
import { parseRecurrence, type TaskRecurrence } from './recurrence'

export const TASK_STATUSES = ['todo', 'in_progress', 'review', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  review: 'Review',
  done: 'Done',
}

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

const PRIORITY_WEIGHT: Record<TaskPriority, number> = { low: 0, medium: 1, high: 2, urgent: 3 }

export interface Task {
  id: ID
  projectId: ID
  title: string
  description: string
  /** What "done" means for this task, as markdown (usually a list). Agents check their work against it. */
  acceptanceCriteria: string
  status: TaskStatus
  priority: TaskPriority
  dueDate: Date | null
  /** Completing a repeating task creates the next occurrence; null means it does not repeat. */
  recurrence: TaskRecurrence | null
  /** Subtasks, sorted by position. */
  checklist: ChecklistItem[]
  /** Pull requests that reference this task, oldest first. Kept up to date by the GitHub webhook. */
  pullRequests: PullRequestLink[]
  /** Tasks (any of the user's projects) that must be done before this one, in the order they were added. */
  blockedBy: ID[]
  /** Sort key inside a status column. Fractional so a move only rewrites one task. */
  position: number
  completedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** A task without its heavy fields, for lists that can grow without bound. */
export type TaskSummary = Omit<Task, 'description' | 'acceptanceCriteria' | 'checklist' | 'pullRequests' | 'blockedBy'>

export interface TaskInput {
  title: string
  description: string
  acceptanceCriteria: string
  priority: TaskPriority
  dueDate: Date | null
  recurrence: TaskRecurrence | null
}

/**
 * Due dates are calendar days. Text must be a bare `YYYY-MM-DD`, pinned to 12:00 UTC so the
 * same day is shown in every timezone from UTC-12 to UTC+12. Text with a time or offset is
 * refused: it would be stored as that instant, whose UTC day can be the day before or after.
 * `Date` values are stored due dates coming back (e.g. on a partial update) and are kept.
 */
const parseDueDate = (value: unknown): Date | null => {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new ValidationError('dueDate is not a valid date', 'dueDate')
    return value
  }
  const text = String(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new ValidationError('dueDate must be a calendar day as YYYY-MM-DD', 'dueDate')
  }
  const date = new Date(`${text}T12:00:00.000Z`)
  // `Date` rolls impossible days over (2026-02-30 becomes March 2), so the day must survive the round trip.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new ValidationError(`dueDate ${text} is not a valid date`, 'dueDate')
  }
  return date
}

export const validateTaskInput = (input: Partial<Record<keyof TaskInput, unknown>>): TaskInput => ({
  title: requireText(input.title, 'title', { max: 200 }),
  description: optionalText(input.description, 'description', 5000),
  acceptanceCriteria: optionalText(input.acceptanceCriteria, 'acceptanceCriteria', 5000),
  priority:
    input.priority === undefined ? 'medium' : oneOf(input.priority, TASK_PRIORITIES, 'priority'),
  dueDate: parseDueDate(input.dueDate),
  recurrence: parseRecurrence(input.recurrence),
})

export const parseTaskStatus = (value: unknown): TaskStatus => oneOf(value, TASK_STATUSES, 'status')

/** Keeps `completedAt` consistent with the status: set on entering done, cleared on leaving it. */
export const applyStatusChange = (
  task: Pick<Task, 'status' | 'completedAt'>,
  status: TaskStatus,
  now: Date,
): Pick<Task, 'status' | 'completedAt'> => {
  if (status === task.status) return { status, completedAt: task.completedAt }
  return { status, completedAt: status === 'done' ? now : null }
}

/** Due dates are shown as their UTC calendar day (`formatDueDate`), so that is the day they count as. */
const dueDay = (date: Date): string => date.toISOString().slice(0, 10)

/*
 * "Today" is the calendar day in `timeZone`. Server and browser must pass the same zone
 * (`APP_TIME_ZONE`), or the dashboard and the board disagree for part of every day.
 */

/** A task is overdue when it is open and its due day is before today. */
export const isOverdue = (task: Pick<Task, 'status' | 'dueDate'>, now: Date, timeZone?: string): boolean =>
  task.status !== 'done' && task.dueDate !== null && dueDay(task.dueDate) < dayIn(now, timeZone)

/** Open, not overdue, and due within the next `days` days (today included). */
export const isDueSoon = (
  task: Pick<Task, 'status' | 'dueDate'>,
  now: Date,
  timeZone?: string,
  days = 7,
): boolean => {
  if (task.status === 'done' || task.dueDate === null || isOverdue(task, now, timeZone)) return false
  return dueDay(task.dueDate) <= addDays(dayIn(now, timeZone), days)
}

/** Most urgent first: higher priority, then earlier due date, then board order. */
type UrgencyFields = Pick<Task, 'priority' | 'dueDate' | 'position'>

export const compareByUrgency = (a: UrgencyFields, b: UrgencyFields): number => {
  const byPriority = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
  if (byPriority !== 0) return byPriority
  const aDue = a.dueDate?.getTime() ?? Number.POSITIVE_INFINITY
  const bDue = b.dueDate?.getTime() ?? Number.POSITIVE_INFINITY
  if (aDue !== bDue) return aDue - bDue
  return a.position - b.position
}

export const compareByPosition = (a: Pick<Task, 'position'>, b: Pick<Task, 'position'>): number =>
  a.position - b.position

export const POSITION_STEP = 1024

/**
 * Position for a task dropped between two neighbours in a column.
 * `before` is the task that will be above it, `after` the one below; either may be missing.
 */
export const positionBetween = (before?: number | null, after?: number | null): number => {
  const hasBefore = typeof before === 'number'
  const hasAfter = typeof after === 'number'
  if (hasBefore && hasAfter) return (before + after) / 2
  if (hasBefore) return before + POSITION_STEP
  if (hasAfter) return after - POSITION_STEP
  return POSITION_STEP
}
