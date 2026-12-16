import type { Note, NoteSummary } from '@/domain/notes/note'
import type { OAuthClient, OAuthGrant } from '@/domain/oauth/oauth'
import type { Project, ProjectColor, ProjectStatus } from '@/domain/projects/project'
import type { SearchKind } from '@/domain/search/search'
import type { ID } from '@/domain/shared/types'
import type { ChecklistItem } from '@/domain/tasks/checklist'
import type { BlockerLink } from '@/domain/tasks/dependencies'
import type { PullRequestLink } from '@/domain/tasks/pullRequests'
import type { TaskRecurrence } from '@/domain/tasks/recurrence'
import type { Task, TaskPriority, TaskStatus, TaskSummary } from '@/domain/tasks/task'

/*
 * Persistence ports. The application layer depends only on these interfaces;
 * infrastructure provides implementations already scoped to the signed-in user.
 */

export interface NewProject {
  name: string
  description: string
  color: ProjectColor
  repo: string
}

export interface ProjectRepository {
  list(filter?: { status?: ProjectStatus }): Promise<Project[]>
  findById(id: ID): Promise<Project | null>
  create(data: NewProject): Promise<Project>
  update(id: ID, patch: Partial<NewProject & { status: ProjectStatus }>): Promise<Project>
  /** Deletes the project and all of its tasks as one unit: either everything is deleted or nothing is. */
  deleteWithTasks(id: ID): Promise<void>
}

export interface NewTask {
  projectId: ID
  title: string
  description: string
  acceptanceCriteria: string
  status: TaskStatus
  priority: TaskPriority
  dueDate: Date | null
  recurrence: TaskRecurrence | null
  checklist: ChecklistItem[]
  pullRequests: PullRequestLink[]
  blockedBy: ID[]
  position: number
  completedAt: Date | null
}

export interface TaskFilter {
  projectId?: ID
  projectIds?: ID[]
  ids?: ID[]
  status?: TaskStatus
  /** Excludes tasks with this status. */
  excludeStatus?: TaskStatus
  /** Only tasks with a due date strictly before this moment. */
  dueBefore?: Date
  /** `newest` sorts by `completedAt` descending instead of board position. */
  completedOrder?: 'newest'
  /** Maximum number of tasks; all matching tasks when omitted. */
  limit?: number
}

export type StatusCounts = Record<TaskStatus, number>

export interface TaskRepository {
  list(filter?: TaskFilter): Promise<Task[]>
  /** Like `list`, without `description`, `checklist` and `blockedBy`. Use it for lists that can grow without bound. */
  listSummaries(filter?: TaskFilter): Promise<TaskSummary[]>
  /** Task counts per status, keyed by project id. Projects without tasks are absent. */
  countByStatus(projectIds: ID[]): Promise<Record<ID, StatusCounts>>
  /** Number of tasks in these projects completed at or after `since`. */
  countCompletedSince(projectIds: ID[], since: Date): Promise<number>
  findById(id: ID): Promise<Task | null>
  /** Highest position in a project column, or null when the column is empty. */
  maxPosition(projectId: ID, status: TaskStatus): Promise<number | null>
  /** Lowest position in a project column greater than `after`, or null when nothing is below it. */
  nextPosition(projectId: ID, status: TaskStatus, after: number): Promise<number | null>
  create(data: NewTask): Promise<Task>
  /**
   * With `precondition`, it runs on the task as stored, read under the same lock as the write; if it
   * throws, nothing is written. Use it for rules that a change made since the caller's read could break.
   */
  update(id: ID, patch: Partial<Omit<NewTask, 'projectId'>>, precondition?: (current: Task) => void): Promise<Task>
  /**
   * Replaces the checklist with `change(current checklist)`, atomically: parallel calls for one
   * task run one after another, each on the list the previous one saved. If `change` throws,
   * nothing is saved and the error propagates.
   */
  updateChecklist(id: ID, change: (items: ChecklistItem[]) => ChecklistItem[]): Promise<Task>
  /** Like `updateChecklist`, for the task's pull request links. */
  updatePullRequests(id: ID, change: (links: PullRequestLink[]) => PullRequestLink[]): Promise<Task>
  /**
   * Stored blocker links that touch these tasks: links whose blocked task is in `taskIds`, and links
   * whose blocker is in `blockerIds`. Blocked task first, then the order the blockers were added.
   */
  listBlockerLinks(filter: { taskIds?: ID[]; blockerIds?: ID[] }): Promise<BlockerLink[]>
  /**
   * Replaces the task's `blockedBy` with `await change(current, linksOf)`, atomically. Blocker
   * changes of one user run one at a time, and `linksOf` (like `listBlockerLinks({ taskIds })`)
   * reads inside that turn, so a check across tasks in `change` (loops) sees every earlier change.
   * If `change` throws, nothing is saved and the error propagates.
   */
  updateBlockedBy(
    id: ID,
    change: (current: ID[], linksOf: (taskIds: ID[]) => Promise<BlockerLink[]>) => Promise<ID[]>,
  ): Promise<Task>
  /**
   * Moves the recurrence of task `id` to a new task `next`: creates `next` and clears the task's
   * recurrence, both or neither, so a failure never ends the series. Does nothing when the task
   * no longer has a recurrence, so concurrent completions create a single next occurrence.
   */
  createNextOccurrence(id: ID, next: NewTask): Promise<void>
  delete(id: ID): Promise<void>
}

export interface NewNote {
  title: string
  body: string
  tags: string[]
  projectIds: ID[]
  taskIds: ID[]
  linkKeys: string[]
}

export interface NoteFilter {
  ids?: ID[]
  /** Case-insensitive match on the title. */
  search?: string
  tag?: string
  projectId?: ID
  taskIds?: ID[]
  /** Notes whose `[[links]]` contain this title key. */
  linksToKey?: string
  limit?: number
}

export interface NoteRepository {
  list(filter?: NoteFilter): Promise<NoteSummary[]>
  count(): Promise<number>
  findById(id: ID): Promise<Note | null>
  /** Exact lookup by `titleKey`, used to resolve `[[wiki links]]` and enforce unique titles. */
  findByTitleKeys(keys: string[]): Promise<NoteSummary[]>
  create(data: NewNote): Promise<Note>
  update(id: ID, patch: Partial<NewNote>): Promise<Note>
  delete(id: ID): Promise<void>
}

export interface SearchQuery {
  /** Lowercase word terms from `parseSearchTerms`; every term must match a word prefix. */
  terms: string[]
  kinds: SearchKind[]
  /** Maximum hits per kind. */
  limit: number
}

export interface SearchHit {
  kind: SearchKind
  id: ID
  /** Higher is better. Only comparable within one kind. */
  rank: number
  /** Plain-text excerpt of the description or note body around the match; may be empty. */
  snippet: string
}

/**
 * Full-text search over titles, descriptions and note bodies, scoped to the signed-in user.
 * Titles rank above body text. Hits are ordered best first within each kind.
 */
export interface SearchRepository {
  search(query: SearchQuery): Promise<SearchHit[]>
}

export type NewOAuthClient = Omit<OAuthClient, 'id' | 'createdAt'>
export type NewOAuthGrant = Omit<OAuthGrant, 'id'>
/** The single-use credential a token request presents: an authorization code or a refresh token. */
export type UsedCredential = { codeHash: string } | { refreshTokenHash: string }

/** A fresh token pair; issuing one always clears the authorization code. */
export type OAuthTokenPair = {
  accessTokenHash: string
  accessTokenExpiresAt: Date
  refreshTokenHash: string
  refreshTokenExpiresAt: Date
}

/**
 * OAuth persistence. Unlike the ports above it is not user-scoped: the token endpoint
 * runs before any user is known, so implementations act with system privileges.
 */
export interface OAuthRepository {
  createClient(data: NewOAuthClient): Promise<OAuthClient>
  findClient(clientId: string): Promise<OAuthClient | null>
  countClientsCreatedSince(since: Date): Promise<number>
  createGrant(data: NewOAuthGrant): Promise<OAuthGrant>
  findGrant(by: { codeHash: string } | { accessTokenHash: string } | { refreshTokenHash: string }): Promise<OAuthGrant | null>
  /**
   * Stores `tokens` and clears the code only while the grant still holds `current`, in one statement.
   * Of two requests presenting the same code or refresh token, only the first gets true. The same
   * statement remembers `current` as used until `rememberUntil` (see `findGrantByUsedCredential`) and
   * forgets used credentials whose time has passed (of any grant, possibly in batches).
   */
  rotateTokens(id: ID, current: UsedCredential, tokens: OAuthTokenPair, rememberUntil: Date): Promise<boolean>
  /** The grant a code or refresh token was issued for, if that credential has already been used. */
  findGrantByUsedCredential(used: UsedCredential): Promise<OAuthGrant | null>
  /** Deletes the grant, which revokes every token issued from it, and the credentials it remembers as used. */
  deleteGrant(id: ID): Promise<void>
}
