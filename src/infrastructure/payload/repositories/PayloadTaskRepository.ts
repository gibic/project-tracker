import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { Where } from 'payload'

import type { NewTask, StatusCounts, TaskFilter, TaskRepository } from '@/application/ports/repositories'
import type { BlockerLink } from '@/domain/tasks/dependencies'
import type { Task, TaskStatus, TaskSummary } from '@/domain/tasks/task'
import type { Task as TaskDoc } from '@/payload-types'

import { sql } from '@payloadcms/db-postgres'
import { sortChecklist } from '@/domain/tasks/checklist'
import { emptyStatusCounts } from '@/domain/tasks/progress'
import {
  asUser,
  fromDbId,
  isNotFound,
  toDate,
  toDbId,
  withRowLock,
  type RepositoryScope,
  type TransactionDb,
} from './shared'

const toTaskSummary = (
  doc: Omit<TaskDoc, 'description' | 'acceptanceCriteria' | 'checklist' | 'pullRequests' | 'blockedBy'>,
): TaskSummary => ({
  id: fromDbId(doc.id),
  projectId: fromDbId(doc.project),
  title: doc.title,
  status: doc.status,
  priority: doc.priority,
  dueDate: toDate(doc.dueDate),
  recurrence: doc.recurrence ?? null,
  position: doc.position,
  completedAt: toDate(doc.completedAt),
  createdAt: new Date(doc.createdAt),
  updatedAt: new Date(doc.updatedAt),
})

const toTask = (doc: TaskDoc): Task => ({
  ...toTaskSummary(doc),
  description: doc.description ?? '',
  acceptanceCriteria: doc.acceptanceCriteria ?? '',
  checklist: sortChecklist(
    (doc.checklist ?? []).map((item, index) => ({
      // Payload always assigns row ids; the fallback only covers malformed rows.
      id: item.id ?? `${doc.id}-${index}`,
      text: item.text,
      done: item.done ?? false,
      position: item.position,
    })),
  ),
  pullRequests: (doc.pullRequests ?? []).map(({ repo, number, url, title, state }) => ({ repo, number, url, title, state })),
  blockedBy: (doc.blockedBy ?? []).map(fromDbId),
})

// The checklist and blockers are separate tables; leaving them out of `select` also skips their joins.
const summarySelect = {
  description: false,
  acceptanceCriteria: false,
  checklist: false,
  pullRequests: false,
  blockedBy: false,
} as const

const isEmptyFilter = (filter: TaskFilter) => filter.ids?.length === 0 || filter.projectIds?.length === 0

/** Board order by default; `completedOrder: 'newest'` lists the latest completions first. */
const findOptions = (filter: TaskFilter) => ({
  where: toWhere(filter),
  sort: filter.completedOrder === 'newest' ? ['-completedAt', 'position'] : 'position',
  // With pagination off, Payload honours `limit` and skips the count query; undefined means all.
  limit: filter.limit,
  pagination: false as const,
})

interface StatusCountRow extends Record<string, unknown> {
  project_id: number
  status: TaskStatus
  count: number
}

const toData = (data: Partial<NewTask>) => {
  const { projectId, dueDate, completedAt, checklist, pullRequests, blockedBy, ...rest } = data
  return {
    ...rest,
    ...(checklist !== undefined && {
      checklist: checklist.map(({ id, text, done, position }) => ({ id, text, done, position })),
    }),
    ...(pullRequests !== undefined && {
      pullRequests: pullRequests.map(({ repo, number, url, title, state }) => ({ repo, number, url, title, state })),
    }),
    ...(blockedBy !== undefined && { blockedBy: blockedBy.map(toDbId) }),
    ...(projectId !== undefined && { project: toDbId(projectId) }),
    ...(dueDate !== undefined && { dueDate: dueDate?.toISOString() ?? null }),
    ...(completedAt !== undefined && { completedAt: completedAt?.toISOString() ?? null }),
  }
}

interface BlockerLinkRow extends Record<string, unknown> {
  task_id: number
  blocker_id: number
}


const dbIds = (ids: string[] | undefined): number[] => (ids ?? []).map(toDbId).filter((id) => id > 0)

const idList = (ids: number[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )

/*
 * `blockedBy` rows of Payload's `tasks_rels` table. Raw SQL skips access control, so both ends must
 * be the user's tasks (an admin edit could point elsewhere).
 */
const selectBlockerLinks = async (
  db: TransactionDb,
  ownerId: number,
  filter: { taskIds?: string[]; blockerIds?: string[] },
): Promise<BlockerLink[]> => {
  const taskIds = dbIds(filter.taskIds)
  const blockerIds = dbIds(filter.blockerIds)
  if (taskIds.length === 0 && blockerIds.length === 0) return []
  const matches = [
    ...(taskIds.length ? [sql`r.parent_id IN (${idList(taskIds)})`] : []),
    ...(blockerIds.length ? [sql`r.tasks_id IN (${idList(blockerIds)})`] : []),
  ]
  const { rows } = await db.execute<BlockerLinkRow>(sql`
    SELECT r.parent_id AS task_id, r.tasks_id AS blocker_id
    FROM tasks_rels r
    JOIN tasks t ON t.id = r.parent_id AND t.owner_id = ${ownerId}
    JOIN tasks b ON b.id = r.tasks_id AND b.owner_id = ${ownerId}
    WHERE r.path = 'blockedBy' AND (${sql.join(matches, sql` OR `)})
    ORDER BY r.parent_id, r."order", r.id
  `)
  return rows.map((row) => ({ taskId: fromDbId(row.task_id), blockerId: fromDbId(row.blocker_id) }))
}

const toWhere = (filter: TaskFilter): Where => {
  const and: Where[] = []
  if (filter.projectId) and.push({ project: { equals: toDbId(filter.projectId) } })
  if (filter.projectIds) and.push({ project: { in: filter.projectIds.map(toDbId) } })
  if (filter.ids) and.push({ id: { in: filter.ids.map(toDbId) } })
  if (filter.status) and.push({ status: { equals: filter.status } })
  if (filter.excludeStatus) and.push({ status: { not_equals: filter.excludeStatus } })
  if (filter.dueBefore) and.push({ dueDate: { less_than: filter.dueBefore.toISOString() } })
  return and.length ? { and } : {}
}

export const createPayloadTaskRepository = (scope: RepositoryScope): TaskRepository => {
  const { payload } = scope

  const newDoc = (data: NewTask) =>
    ({ ...toData(data), project: toDbId(data.projectId), owner: scope.user.id }) as Omit<
      TaskDoc,
      'id' | 'createdAt' | 'updatedAt'
    >

  /** One user's blocker link writes take turns (see `updateBlockedBy`); runs before the row lock. */
  const blockerTurn = async (db: TransactionDb) => {
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('task-blockers'), ${scope.user.id})`)
  }

  return {
    async list(filter = {}) {
      if (isEmptyFilter(filter)) return []
      const { docs } = await payload.find({ collection: 'tasks', ...findOptions(filter), ...asUser(scope) })
      return docs.map(toTask)
    },

    async listSummaries(filter = {}) {
      if (isEmptyFilter(filter)) return []
      const { docs } = await payload.find({
        collection: 'tasks',
        ...findOptions(filter),
        select: summarySelect,
        ...asUser(scope),
      })
      return docs.map((doc) => toTaskSummary(doc as TaskDoc))
    },

    /*
     * Payload has no GROUP BY, and counting through `find` returns one row per task, done history
     * included. Raw SQL skips access control, so it filters on `owner_id` itself (like search).
     */
    async countByStatus(projectIds) {
      const ids = projectIds.map(toDbId).filter((id) => id > 0)
      if (ids.length === 0) return {}
      const db = (payload.db as unknown as PostgresAdapter).drizzle
      const { rows } = await db.execute<StatusCountRow>(sql`
        SELECT project_id, status, count(*)::int AS count
        FROM tasks
        WHERE owner_id = ${scope.user.id}
          AND project_id IN (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})
        GROUP BY project_id, status
      `)
      const counts: Record<string, StatusCounts> = {}
      for (const row of rows) {
        const key = fromDbId(row.project_id)
        ;(counts[key] ??= emptyStatusCounts())[row.status] = Number(row.count)
      }
      return counts
    },

    async countCompletedSince(projectIds, since) {
      if (projectIds.length === 0) return 0
      const { totalDocs } = await payload.count({
        collection: 'tasks',
        where: {
          and: [
            { project: { in: projectIds.map(toDbId) } },
            { completedAt: { greater_than_equal: since.toISOString() } },
          ],
        },
        ...asUser(scope),
      })
      return totalDocs
    },

    async findById(id) {
      try {
        const doc = await payload.findByID({ collection: 'tasks', id: toDbId(id), ...asUser(scope) })
        return doc ? toTask(doc) : null
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },

    async maxPosition(projectId, status) {
      const { docs } = await payload.find({
        collection: 'tasks',
        where: { and: [{ project: { equals: toDbId(projectId) } }, { status: { equals: status } }] },
        select: { position: true },
        sort: '-position',
        limit: 1,
        ...asUser(scope),
      })
      return docs[0]?.position ?? null
    },

    async nextPosition(projectId, status, after) {
      const { docs } = await payload.find({
        collection: 'tasks',
        where: {
          and: [
            { project: { equals: toDbId(projectId) } },
            { status: { equals: status } },
            { position: { greater_than: after } },
          ],
        },
        select: { position: true },
        sort: 'position',
        limit: 1,
        ...asUser(scope),
      })
      return docs[0]?.position ?? null
    },

    async create(data) {
      return toTask(await payload.create({ collection: 'tasks', data: newDoc(data), ...asUser(scope) }))
    },

    // Locked: Payload rewrites the whole row, which would undo a concurrent change (see `withRowLock`).
    update: (id, patch, precondition) =>
      withRowLock(scope, 'tasks', id, async (inTransaction) => {
        if (precondition) {
          precondition(toTask(await payload.findByID({ collection: 'tasks', id: toDbId(id), ...inTransaction() })))
        }
        return toTask(await payload.update({ collection: 'tasks', id: toDbId(id), data: toData(patch), ...inTransaction() }))
      }),

    // The read happens under the lock too, so `change` always gets the latest saved list.
    updateChecklist: (id, change) =>
      withRowLock(scope, 'tasks', id, async (inTransaction) => {
        const current = toTask(await payload.findByID({ collection: 'tasks', id: toDbId(id), ...inTransaction() }))
        const doc = await payload.update({
          collection: 'tasks',
          id: toDbId(id),
          data: toData({ checklist: change(current.checklist) }),
          ...inTransaction(),
        })
        return toTask(doc)
      }),

    updatePullRequests: (id, change) =>
      withRowLock(scope, 'tasks', id, async (inTransaction) => {
        const current = toTask(await payload.findByID({ collection: 'tasks', id: toDbId(id), ...inTransaction() }))
        const doc = await payload.update({
          collection: 'tasks',
          id: toDbId(id),
          data: toData({ pullRequests: change(current.pullRequests) }),
          ...inTransaction(),
        })
        return toTask(doc)
      }),

    listBlockerLinks: (filter) =>
      selectBlockerLinks((payload.db as unknown as PostgresAdapter).drizzle, scope.user.id, filter),

    /*
     * The advisory lock makes blocker changes of one user take turns, and `linksOf` reads on the same
     * transaction, after the turn started: two changes that each look fine alone (A waits on B,
     * B waits on A) cannot both pass the loop check. It is taken before the row lock: saving a link
     * takes a foreign-key lock on the blocker's row, so a turn that already held one task's row lock
     * while waiting for the turn could deadlock with the turn that writes a link to that task.
     */
    updateBlockedBy: (id, change) =>
      withRowLock(
        scope,
        'tasks',
        id,
        async (inTransaction, db) => {
          const current = toTask(await payload.findByID({ collection: 'tasks', id: toDbId(id), ...inTransaction() }))
          const blockedBy = await change(current.blockedBy, (taskIds) => selectBlockerLinks(db, scope.user.id, { taskIds }))
          const doc = await payload.update({
            collection: 'tasks',
            id: toDbId(id),
            data: toData({ blockedBy }),
            ...inTransaction(),
          })
          return toTask(doc)
        },
        blockerTurn,
      ),

    // One transaction, so the next task and the cleared recurrence are saved together or not at all.
    // The read happens under the lock, so of two parallel completions only the first finds a recurrence.
    // The next task copies `blockedBy`, so it writes blocker links: take the blocker turn first, like
    // `updateBlockedBy`, or it could deadlock with one.
    createNextOccurrence: (id, next) =>
      withRowLock(
        scope,
        'tasks',
        id,
        async (inTransaction) => {
          const { recurrence } = await payload.findByID({
            collection: 'tasks',
            id: toDbId(id),
            select: { recurrence: true },
            ...inTransaction(),
          })
          if (!recurrence) return
          await payload.update({ collection: 'tasks', id: toDbId(id), data: { recurrence: null }, ...inTransaction() })
          await payload.create({ collection: 'tasks', data: newDoc(next), ...inTransaction() })
        },
        blockerTurn,
      ),

    async delete(id) {
      await payload.delete({ collection: 'tasks', id: toDbId(id), ...asUser(scope) })
    },
  }
}
