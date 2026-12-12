'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'

import type { TaskDependencies } from '@/application/tasks/dependencies'
import type { ID } from '@/domain/shared/types'

import { useBoardStore } from './BoardStoreProvider'

const DependenciesContext = createContext<Record<ID, TaskDependencies>>({})

/** "Blocked by" / "blocks" of the board's tasks, from the server (`ProjectBoard.dependencies`). */
export function DependenciesProvider({
  dependencies,
  children,
}: {
  dependencies: Record<ID, TaskDependencies>
  children: ReactNode
}) {
  return <DependenciesContext value={dependencies}>{children}</DependenciesContext>
}

const NONE: TaskDependencies = { blockedBy: [], blocks: [], blocked: false }

/**
 * The task's dependencies. Tasks on the other end that are on this board take their status from
 * the store, so moving a blocker to done unblocks its tasks at once, before the server answers.
 */
export function useTaskDependencies(taskId: ID): TaskDependencies {
  const deps = useContext(DependenciesContext)[taskId] ?? NONE
  const tasks = useBoardStore((s) => s.tasks)
  return useMemo(() => {
    if (deps === NONE) return NONE
    const live = (linked: TaskDependencies['blockedBy']) =>
      linked.map((t) => {
        const status = tasks.find((b) => b.id === t.id)?.status
        return status && status !== t.status ? { ...t, status } : t
      })
    const blockedBy = live(deps.blockedBy)
    return { blockedBy, blocks: live(deps.blocks), blocked: blockedBy.some((t) => t.status !== 'done') }
  }, [deps, tasks])
}
