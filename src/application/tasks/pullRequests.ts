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
  /** GitHub's `author_association` of the pull request's author, e.g. OWNER or CONTRIBUTOR. */
  authorAssociation: string
}

/**
 * Authors whose pull requests may touch tasks: people with write access to the repository.
 * On a public repository anyone can open a pull request with any title, and the title is stored on
 * the task and shown to agents, so pull requests from outside contributors and bots are ignored.
 */
export const TRUSTED_AUTHORS = ['OWNER', 'MEMBER', 'COLLABORATOR'] as const

/** Actions that can add a reference or change the pull request's state. Others (labels, reviews, pushes) are ignored. */
export const HANDLED_ACTIONS = ['opened', 'reopened', 'edited', 'ready_for_review', 'closed'] as const

export type PullRequestOutcome =
  | { taskId: ID; result: 'linked'; state: PullRequestState }
  /** Linked, and the task moved to done because the pull request was just merged. */
  | { taskId: ID; result: 'completed' }
  | { taskId: ID; result: 'skipped'; reason: string }

const linkState = (event: PullRequestEvent): PullRequestState =>
  event.merged ? 'merged' : event.state === 'closed' ? 'closed' : 'open'

/**
 * Links the pull request to every task it references (`tracker-task:<id>` in the title,
 * description or branch name) whose project repo is the pull request's repository.
 * The merge itself (a `closed` event with `merged`) also moves those tasks to done: merging is the
 * owner's approval. Later events on a merged pull request (an edited description, say) only refresh
 * the link, so adding a reference after the merge cannot finish a task.
 * Each task is handled on its own: a failure is reported for that task and the others go on.
 */
export const applyPullRequestEvent = async (
  ctx: AppContext,
  event: PullRequestEvent,
): Promise<PullRequestOutcome[]> => {
  if (!(HANDLED_ACTIONS as readonly string[]).includes(event.action)) return []
  const references = findTaskReferences(event.title, event.body, event.branch)
  if (!(TRUSTED_AUTHORS as readonly string[]).includes(event.authorAssociation)) {
    return references.map((taskId) => ({
      taskId,
      result: 'skipped' as const,
      reason: `the author (${event.authorAssociation.toLowerCase()}) does not have write access to the repository`,
    }))
  }
  const justMerged = event.action === 'closed' && event.merged

  const link: PullRequestLink = {
    repo: event.repo.toLowerCase(),
    number: event.number,
    url: event.url,
    title: event.title.slice(0, 300),
    state: linkState(event),
  }
  const outcomes: PullRequestOutcome[] = []

  for (const taskId of references) {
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
      if (justMerged && task.status !== 'done') {
        await updateTask(ctx, task.id, { status: 'done' })
        outcomes.push({ taskId, result: 'completed' })
      } else {
        outcomes.push({ taskId, result: 'linked', state: link.state })
      }
    } catch (error) {
      if (isDomainError(error)) {
        outcomes.push({ taskId, result: 'skipped', reason: error.message })
      } else {
        console.error('[github-webhook] task', taskId, error)
        outcomes.push({ taskId, result: 'skipped', reason: 'unexpected error; see the server log' })
      }
    }
  }
  return outcomes
}
