import type { ID } from '../shared/types'
import type { Task } from './task'

import { ValidationError } from '../shared/errors'

/*
 * Task dependencies: a task is "blocked by" other tasks that must be done first. Only that side is
 * stored (`Task.blockedBy`); "blocks" is the same link read from the other end. Blockers may be in
 * any of the user's projects. A done blocker no longer blocks.
 */

/** Most blockers one task can have. */
export const MAX_BLOCKERS = 50

/** One stored link: `taskId` is blocked by `blockerId`. */
export interface BlockerLink {
  taskId: ID
  blockerId: ID
}

/** True while any blocker is not done. */
export const isBlocked = (blockers: Pick<Task, 'status'>[]): boolean => blockers.some((b) => b.status !== 'done')

export const assertNotSelf = (taskId: ID, blockerId: ID): void => {
  if (taskId === blockerId) throw new ValidationError('A task cannot block itself', 'blockedBy')
}

/** Adds `blockerId` at the end; adding one that is already there changes nothing. */
export const addBlocker = (current: ID[], blockerId: ID): ID[] => {
  if (current.includes(blockerId)) return current
  if (current.length >= MAX_BLOCKERS) {
    throw new ValidationError(`A task can have at most ${MAX_BLOCKERS} blockers`, 'blockedBy')
  }
  return [...current, blockerId]
}

/** Removing a blocker that is not there changes nothing. */
export const removeBlocker = (current: ID[], blockerId: ID): ID[] => current.filter((id) => id !== blockerId)

/**
 * Whether making `taskId` blocked by `blockerId` would close a loop: true when `blockerId` already
 * waits on `taskId`, directly or through other tasks. `linksOf(ids)` returns the stored links whose
 * blocked task is in `ids`. Each task is visited once, so a loop that already exists (an admin edit)
 * cannot make it run forever.
 */
export const wouldCreateCycle = async (
  taskId: ID,
  blockerId: ID,
  linksOf: (taskIds: ID[]) => Promise<BlockerLink[]>,
): Promise<boolean> => {
  if (taskId === blockerId) return true
  const seen = new Set<ID>([blockerId])
  let frontier: ID[] = [blockerId]
  while (frontier.length > 0) {
    const next: ID[] = []
    for (const { blockerId: upstream } of await linksOf(frontier)) {
      if (upstream === taskId) return true
      if (seen.has(upstream)) continue
      seen.add(upstream)
      next.push(upstream)
    }
    frontier = next
  }
  return false
}

export const cycleError = (): ValidationError =>
  new ValidationError('That would make the tasks wait on each other in a loop', 'blockedBy')
