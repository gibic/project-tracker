import type { ID } from '../shared/types'
import type { Task } from './task'

/*
 * A task brief is everything an agent needs to start a task without asking: the task, its
 * acceptance criteria, the project's repository and the spec notes. Specs are ordinary notes
 * tagged `spec`, linked to the task or to its project.
 */

export const SPEC_TAG = 'spec'

/** At most this many spec notes go into a brief, with their full bodies. Task specs come first. */
export const MAX_BRIEF_SPECS = 3

/**
 * Text that ties a pull request (or branch, or commit) to a task, e.g. `tracker-task:73`.
 * Not `#73`, which GitHub reads as an issue or PR number.
 */
export const taskReference = (id: ID): string => `tracker-task:${id}`

/** Fields an agent cannot start without. */
export type RequiredBriefField = 'description' | 'acceptanceCriteria'
/** Fields that help but do not block: not every task has code or a spec (a novel chapter, say). */
export type OptionalBriefField = 'repo' | 'spec'

export interface BriefReadiness {
  /** True when nothing in `missing` is left; an agent can start. */
  ready: boolean
  missing: RequiredBriefField[]
  notSet: OptionalBriefField[]
}

export const briefReadiness = (
  task: Pick<Task, 'description' | 'acceptanceCriteria'>,
  repo: string,
  specCount: number,
): BriefReadiness => {
  const missing: RequiredBriefField[] = []
  if (!task.description.trim()) missing.push('description')
  if (!task.acceptanceCriteria.trim()) missing.push('acceptanceCriteria')
  const notSet: OptionalBriefField[] = []
  if (!repo.trim()) notSet.push('repo')
  if (specCount === 0) notSet.push('spec')
  return { ready: missing.length === 0, missing, notSet }
}
