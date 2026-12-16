import type { Where } from 'payload'

import type { ProjectRepository } from '@/application/ports/repositories'
import type { Project } from '@/domain/projects/project'
import type { Project as ProjectDoc } from '@/payload-types'

import { asUser, fromDbId, isNotFound, toDbId, withRowLock, type RepositoryScope } from './shared'

const toProject = (doc: ProjectDoc): Project => ({
  id: fromDbId(doc.id),
  name: doc.name,
  description: doc.description ?? '',
  color: doc.color,
  repo: doc.repo ?? '',
  status: doc.status,
  createdAt: new Date(doc.createdAt),
  updatedAt: new Date(doc.updatedAt),
})

// The `tasks` join is for the admin panel only; skip it here.
const select = {
  name: true,
  description: true,
  color: true,
  repo: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const

export const createPayloadProjectRepository = (scope: RepositoryScope): ProjectRepository => {
  const { payload } = scope

  return {
    async list(filter = {}) {
      const where: Where = filter.status ? { status: { equals: filter.status } } : {}
      const { docs } = await payload.find({
        collection: 'projects',
        where,
        select,
        sort: 'name',
        pagination: false,
        ...asUser(scope),
      })
      return docs.map((doc) => toProject(doc as ProjectDoc))
    },

    async findById(id) {
      try {
        const doc = await payload.findByID({ collection: 'projects', id: toDbId(id), select, ...asUser(scope) })
        return doc ? toProject(doc as ProjectDoc) : null
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },

    async create(data) {
      const doc = await payload.create({
        collection: 'projects',
        data: { ...data, status: 'active', owner: scope.user.id },
        ...asUser(scope),
      })
      return toProject(doc)
    },

    // Locked: Payload rewrites the whole row, so an archive and a rename at once would undo one (see `withRowLock`).
    update: (id, patch) =>
      withRowLock(scope, 'projects', id, async (inTransaction) =>
        toProject(await payload.update({ collection: 'projects', id: toDbId(id), data: patch, ...inTransaction() })),
      ),

    // One transaction, so a failure leaves the project and its tasks as they were. Locking the
    // project row first makes a concurrent task insert into it wait, then fail its foreign key,
    // instead of landing between the two deletes and being left with no project.
    async deleteWithTasks(id) {
      await withRowLock(scope, 'projects', id, async (inTransaction) => {
        // A bulk delete reports per-document failures (such as a hook error) in `errors` instead of
        // throwing. A database error aborts the transaction, so Payload throws anyway. For the rest,
        // stop here with a clear message: the project delete would fail on the remaining tasks anyway
        // (tasks.project_id is NOT NULL), just with a raw database error.
        const { errors } = await payload.delete({
          collection: 'tasks',
          where: { project: { equals: toDbId(id) } },
          ...inTransaction(),
        })
        if (errors.length > 0) {
          throw new Error(`Could not delete ${errors.length} task(s) of project ${id}: ${errors[0].message}`)
        }
        await payload.delete({ collection: 'projects', id: toDbId(id), ...inTransaction() })
      })
    },
  }
}
