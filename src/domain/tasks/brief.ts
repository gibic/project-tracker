import type { ID } from '../shared/types'
import type { Task } from './task'

/*
 * A task brief is everything an agent needs to start a task without asking: the task, its
 * acceptance criteria, the project's repository and the spec notes. Specs are ordinary notes
 * tagged `spec`, linked to the task or to its project.
 */

export const SPEC_TAG = 'spec'

/** At most this many spec notes go into a brief, with their bodies. Task specs come first. */
export const MAX_BRIEF_SPECS = 3

/**
 * Spec bodies longer than this are cut in the brief (notes allow 100,000 characters), so three
 * long specs cannot fill an agent's context. The agent reads the rest with get_note.
 */
export const MAX_BRIEF_SPEC_CHARS = 20_000

/** The body cut to `max` characters, and whether anything was cut. */
export const clipSpecBody = (body: string, max = MAX_BRIEF_SPEC_CHARS): { body: string; truncated: boolean } =>
  body.length <= max ? { body, truncated: false } : { body: body.slice(0, max), truncated: true }

/**
 * Text that ties a pull request (or branch, or commit) to a task, e.g. `tracker-task:73`.
 * Not `#73`, which GitHub reads as an issue or PR number.
 */
export const TASK_REFERENCE_PREFIX = 'tracker-task:'

export const taskReference = (id: ID): string => `${TASK_REFERENCE_PREFIX}${id}`

/** Fields an agent cannot start without. */
export type RequiredBriefField = 'description' | 'acceptanceCriteria'
/** Fields that help but do not block: not every task has code or a spec (a novel chapter, say). */
export type OptionalBriefField = 'repo' | 'spec'

export interface BriefReadiness {
  /** True when nothing in `missing` is left and the task is not blocked; an agent can start. */
  ready: boolean
  missing: RequiredBriefField[]
  notSet: OptionalBriefField[]
  /** True while a task it is blocked by is not done. */
  blocked: boolean
}

export const briefReadiness = (
  task: Pick<Task, 'description' | 'acceptanceCriteria'>,
  repo: string,
  specCount: number,
  blocked = false,
): BriefReadiness => {
  const missing: RequiredBriefField[] = []
  if (!task.description.trim()) missing.push('description')
  if (!task.acceptanceCriteria.trim()) missing.push('acceptanceCriteria')
  const notSet: OptionalBriefField[] = []
  if (!repo.trim()) notSet.push('repo')
  if (specCount === 0) notSet.push('spec')
  return { ready: missing.length === 0 && !blocked, missing, notSet, blocked }
}
