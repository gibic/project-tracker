import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { User } from '@/payload-types'

import { sql } from '@payloadcms/db-postgres'
import { NotFoundError } from '@/domain/shared/errors'

/** Every repository call runs as the signed-in user with access control enforced. */
export interface RepositoryScope {
  payload: Payload
  user: User
}

export const asUser = ({ user }: RepositoryScope) => ({ user, overrideAccess: false, depth: 0 }) as const

/** Local API options that run as the user inside a transaction. */
export type InTransaction = () => ReturnType<typeof asUser> & { req: { transactionID: number | string } }

/** Drizzle on one transaction's connection, for raw SQL that must run inside it. */
export type TransactionDb = Pick<PostgresAdapter['drizzle'], 'execute'>

const LOCKED_ENTITY = { projects: 'Project', tasks: 'Task', notes: 'Note' } as const

/**
 * Runs `work` in a transaction that first locks the row. Payload's update rewrites every column
 * from values it read just before (an upsert of the whole row), so two updates of one row that
 * interleave undo each other's changes. With the lock, a second update waits here, and Payload's
 * read inside `work` sees what the first one saved. Raw SQL, so it filters on `owner_id` itself.
 */
export const withRowLock = async <T>(
  scope: RepositoryScope,
  table: keyof typeof LOCKED_ENTITY,
  id: string,
  work: (inTransaction: InTransaction, db: TransactionDb) => Promise<T>,
  /** Runs first in the transaction, before the row lock (e.g. a lock that must be taken before it). */
  beforeRowLock?: (db: TransactionDb) => Promise<void>,
): Promise<T> => {
  const adapter = scope.payload.db as unknown as PostgresAdapter
  const transactionID = await adapter.beginTransaction()
  if (transactionID === null) throw new Error('Postgres transactions are disabled')
  try {
    const db = adapter.sessions[transactionID].db as unknown as TransactionDb
    await beforeRowLock?.(db)
    const { rows } = await db.execute(sql`
      SELECT id FROM ${sql.identifier(table)} WHERE id = ${toDbId(id)} AND owner_id = ${scope.user.id} FOR UPDATE
    `)
    if (rows.length === 0) throw new NotFoundError(LOCKED_ENTITY[table], id)
    // A fresh object per call: Payload writes the user onto the `req` it is given.
    const result = await work(() => ({ ...asUser(scope), req: { transactionID } }), db)
    await adapter.commitTransaction(transactionID)
    return result
  } catch (error) {
    await adapter.rollbackTransaction(transactionID)
    throw error
  }
}

/** Postgres ids are serial integers; the domain treats ids as opaque strings. */
const MAX_DB_ID = 2_147_483_647

export const toDbId = (id: string): number => {
  const value = Number(id)
  // Matches nothing instead of throwing a DB error; ids are Postgres `integer`s.
  if (!Number.isInteger(value) || value <= 0 || value > MAX_DB_ID) return -1
  return value
}

export const fromDbId = (value: number | { id: number }): string =>
  String(typeof value === 'object' ? value.id : value)

export const toDate = (value: string | null | undefined): Date | null => (value ? new Date(value) : null)

export const isNotFound = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'status' in error && (error as { status: number }).status === 404
