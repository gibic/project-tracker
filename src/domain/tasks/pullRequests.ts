import type { ID } from '../shared/types'

import { TASK_REFERENCE_PREFIX } from './brief'

/*
 * Pull requests linked to a task. A GitHub webhook links a pull request to every task whose
 * reference (`tracker-task:<id>`) appears in its title, description or branch name, as long as
 * the pull request belongs to the repository set on the task's project.
 */

export const PULL_REQUEST_STATES = ['open', 'merged', 'closed'] as const
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number]

export interface PullRequestLink {
  /** `owner/name`, lowercase. */
  repo: string
  number: number
  url: string
  title: string
  state: PullRequestState
}

/** Most links kept per task; the oldest go first. */
export const MAX_PULL_REQUESTS = 20

/** Most tasks one pull request can update, so a pasted list of references cannot touch everything. */
export const MAX_REFERENCES = 10

const referencePattern = new RegExp(`\\b${TASK_REFERENCE_PREFIX}(\\d+)\\b`, 'gi')

/** Task ids referenced as `tracker-task:<id>` anywhere in the texts, unique, in order of appearance. */
export const findTaskReferences = (...texts: (string | null | undefined)[]): ID[] => {
  const ids: ID[] = []
  for (const text of texts) {
    for (const match of (text ?? '').matchAll(referencePattern)) {
      if (!ids.includes(match[1])) ids.push(match[1])
    }
  }
  return ids.slice(0, MAX_REFERENCES)
}

/**
 * A GitHub repository as lowercase `owner/name`, from `owner/name` or a github.com URL
 * (with or without `.git`). Null for anything else, such as a GitLab URL or an empty value.
 */
export const githubRepoName = (repo: string): string | null => {
  const text = repo.trim().toLowerCase()
  const match =
    /^([\w.-]+)\/([\w.-]+)$/.exec(text) ?? /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(text)
  return match ? `${match[1]}/${match[2].replace(/\.git$/, '')}` : null
}

/** True when the project's repo is the GitHub repository named `fullName` (`owner/name`). */
export const repoMatches = (projectRepo: string, fullName: string): boolean => {
  const project = githubRepoName(projectRepo)
  return project !== null && project === fullName.trim().toLowerCase()
}

/**
 * Adds the link, or replaces the one with the same repo and number. Keeps the newest `MAX_PULL_REQUESTS`.
 * A merged pull request stays merged: GitHub never un-merges one, so an event saying otherwise is an
 * older delivery (a manual redelivery, say) and is ignored for that link.
 */
export const upsertPullRequest = (links: PullRequestLink[], link: PullRequestLink): PullRequestLink[] => {
  const existing = links.find((l) => l.repo === link.repo && l.number === link.number)
  if (existing?.state === 'merged' && link.state !== 'merged') return links
  const others = links.filter((l) => !(l.repo === link.repo && l.number === link.number))
  const index = links.findIndex((l) => l.repo === link.repo && l.number === link.number)
  const next = index === -1 ? [...others, link] : [...others.slice(0, index), link, ...others.slice(index)]
  return next.slice(-MAX_PULL_REQUESTS)
}
