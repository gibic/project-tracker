import type { AppContext } from '../context'
import type { ID } from '@/domain/shared/types'

import { isDomainError } from '@/domain/shared/errors'
import {
  findTaskReferences,
  repoMatches,
  upsertPullRequest,
  type PullRequestLink,
  type PullRequestState,
} from '@/domain/tasks/pullRequests'
import { updateTask } from './useCases'

/** The parts of a GitHub `pull_request` event the tracker uses. */
export interface PullRequestEvent {
  /** `opened`, `edited`, `closed`, ...; see `HANDLED_ACTIONS`. */
  action: string
  /** Repository `owner/name`. */
  repo: string
  number: number
  url: string
  title: string
  body: string
  /** Head branch name; a reference there counts too. */
  branch: string
  /** GitHub's own state: open or closed. */
  state: 'open' | 'closed'
  merged: boolean
}

/** Actions that can add a reference or change the pull request's state. Others (labels, reviews, pushes) are ignored. */
export const HANDLED_ACTIONS = ['opened', 'reopened', 'edited', 'ready_for_review', 'closed'] as const

export type PullRequestOutcome =
  | { taskId: ID; result: 'linked'; state: PullRequestState }
  /** Linked, and the task moved to done because the pull request was merged. */
  | { taskId: ID; result: 'completed' }
  | { taskId: ID; result: 'skipped'; reason: string }

const linkState = (event: PullRequestEvent): PullRequestState =>
  event.merged ? 'merged' : event.state === 'closed' ? 'closed' : 'open'

/**
 * Links the pull request to every task it references (`tracker-task:<id>` in the title,
 * description or branch name) whose project repo is the pull request's repository.
 * A merged pull request also moves those tasks to done: merging is the owner's approval.
 * Each task is handled on its own, so one failure does not stop the others.
 */
export const applyPullRequestEvent = async (
  ctx: AppContext,
  event: PullRequestEvent,
): Promise<PullRequestOutcome[]> => {
  if (!(HANDLED_ACTIONS as readonly string[]).includes(event.action)) return []

  const link: PullRequestLink = {
    repo: event.repo.toLowerCase(),
    number: event.number,
    url: event.url,
    title: event.title.slice(0, 300),
    state: linkState(event),
  }
  const outcomes: PullRequestOutcome[] = []

  for (const taskId of findTaskReferences(event.title, event.body, event.branch)) {
    const task = await ctx.tasks.findById(taskId)
    if (!task) {
      outcomes.push({ taskId, result: 'skipped', reason: 'no such task' })
      continue
    }
    const project = await ctx.projects.findById(task.projectId)
    if (!project || !repoMatches(project.repo, event.repo)) {
      // Without this check, any repository's pull request could close any task by mentioning its id.
      outcomes.push({ taskId, result: 'skipped', reason: "the task's project repo is not this repository" })
      continue
    }
    if (project.status === 'archived') {
      outcomes.push({ taskId, result: 'skipped', reason: 'the project is archived' })
      continue
    }

    try {
      await ctx.tasks.updatePullRequests(task.id, (links) => upsertPullRequest(links, link))
      if (link.state === 'merged' && task.status !== 'done') {
        await updateTask(ctx, task.id, { status: 'done' })
        outcomes.push({ taskId, result: 'completed' })
      } else {
        outcomes.push({ taskId, result: 'linked', state: link.state })
      }
    } catch (error) {
      if (!isDomainError(error)) throw error
      outcomes.push({ taskId, result: 'skipped', reason: error.message })
    }
  }
  return outcomes
}
