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
  /** Branch the pull request merges into, and the repository's default branch. */
  baseBranch: string
  defaultBranch: string
  /** GitHub's own state: open or closed. */
  state: 'open' | 'closed'
  merged: boolean
  /** GitHub's `author_association` of the pull request's author, e.g. OWNER or CONTRIBUTOR. */
  authorAssociation: string
}

/**
 * Authors whose pull requests may touch tasks: the repository owner, members of the organization
 * that owns it, and collaborators. On a personal repository that means people you invited; on an
 * organization repository MEMBER covers every organization member, whatever their access to this
 * repository. On a public repository anyone can open a pull request with any title, and the title
 * is stored on the task and shown to agents, so pull requests from outside contributors and bots
 * are ignored.
 */
export const TRUSTED_AUTHORS = ['OWNER', 'MEMBER', 'COLLABORATOR'] as const

/** Actions that can add a reference or change the pull request's state. Others (labels, reviews, pushes) are ignored. */
export const HANDLED_ACTIONS = ['opened', 'reopened', 'edited', 'ready_for_review', 'closed'] as const

export type PullRequestOutcome =
  | { taskId: ID; result: 'linked'; state: PullRequestState }
  /** Linked, and the task moved to done because the pull request was just merged. */
  | { taskId: ID; result: 'completed' }
  | { taskId: ID; result: 'skipped'; reason: string }
  /** Something unexpected went wrong; the delivery should be redelivered once it is fixed. */
  | { taskId: ID; result: 'failed'; reason: string }

const applyToTask = async (
  ctx: AppContext,
  taskId: ID,
  repo: string,
  link: PullRequestLink,
  justMerged: boolean,
): Promise<PullRequestOutcome> => {
  const task = await ctx.tasks.findById(taskId)
  if (!task) return { taskId, result: 'skipped', reason: 'no such task' }
  const project = await ctx.projects.findById(task.projectId)
  // Without this check, any repository's pull request could close any task by mentioning its id.
  if (!project || !repoMatches(project.repo, repo)) {
    return { taskId, result: 'skipped', reason: "the task's project repo is not this repository" }
  }
  if (project.status === 'archived') return { taskId, result: 'skipped', reason: 'the project is archived' }

  try {
    await ctx.tasks.updatePullRequests(task.id, (links) => upsertPullRequest(links, link))
    if (!justMerged || task.status === 'done') return { taskId, result: 'linked', state: link.state }
    await updateTask(ctx, task.id, { status: 'done' })
    return { taskId, result: 'completed' }
  } catch (error) {
    if (isDomainError(error)) return { taskId, result: 'skipped', reason: error.message }
    throw error
  }
}

const linkState = (event: PullRequestEvent): PullRequestState =>
  event.merged ? 'merged' : event.state === 'closed' ? 'closed' : 'open'

/**
 * Links the pull request to every task it references (`tracker-task:<id>` in the title,
 * description or branch name) whose project repo is the pull request's repository.
 * The merge itself (a `closed` event with `merged`, into the repository's default branch) also moves
 * those tasks to done: merging is the owner's approval. Later events on a merged pull request (an
 * edited description, say) and merges into other branches (stacked pull requests) only refresh the
 * link, so adding a reference after the merge cannot finish a task.
 * Each task is handled on its own: a failure is reported for that task and the others go on.
 * Repeating a delivery does not duplicate links or touch done tasks, and a merged link never goes back
 * to open. Redelivering a merge does finish again any referenced task that was reopened since.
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
      reason: `the author (${event.authorAssociation.toLowerCase()}) is not the owner, an organization member or a collaborator`,
    }))
  }
  const justMerged = event.action === 'closed' && event.merged && event.baseBranch === event.defaultBranch

  const link: PullRequestLink = {
    repo: event.repo.toLowerCase(),
    number: event.number,
    url: event.url,
    title: event.title.slice(0, 300),
    state: linkState(event),
  }
  const outcomes: PullRequestOutcome[] = []

  for (const taskId of references) {
    try {
      outcomes.push(await applyToTask(ctx, taskId, event.repo, link, justMerged))
    } catch (error) {
      console.error('[github-webhook] task', taskId, error)
      outcomes.push({ taskId, result: 'failed', reason: 'unexpected error; see the server log, then redeliver this delivery if it is the latest for this pull request' })
    }
  }
  return outcomes
}
