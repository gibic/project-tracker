import { createStore } from 'zustand/vanilla'

import type { ProjectColor } from '@/domain/projects/project'
import type { ID } from '@/domain/shared/types'
import type { ChecklistItem } from '@/domain/tasks/checklist'

import {
  applyStatusChange,
  compareByPosition,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from '@/domain/tasks/task'

export interface BoardFilter {
  query: string
  priority: TaskPriority | 'all'
}

/** Where a dragged card would land: before the card at `index` of the visible column. */
export interface DropTarget {
  status: TaskStatus
  index: number
}

export interface BoardState {
  projectId: ID
  projectColor: ProjectColor
  tasks: Task[]
  /** The tasks as the server last returned them, without optimistic changes. */
  savedTasks: Task[]
  filter: BoardFilter
  editingTaskId: ID | null
  draggingTaskId: ID | null
  dropTarget: DropTarget | null
  /** Last failed mutation, shown until dismissed. */
  error: string | null
}

export interface BoardActions {
  /** Replaces local tasks with fresh server data after a revalidation. */
  syncFromServer: (tasks: Task[]) => void
  /** Drops optimistic changes without asking the server. */
  restoreSaved: () => void
  setFilter: (patch: Partial<BoardFilter>) => void
  openTask: (id: ID) => void
  closeTask: () => void
  startDrag: (id: ID) => void
  setDropTarget: (target: DropTarget | null) => void
  endDrag: () => void
  /** Optimistic move; mirrors the server's `moveTask` so the UI does not wait for a round trip. */
  applyMove: (taskId: ID, status: TaskStatus, position: number, now: Date) => void
  /** Adds or replaces a task with the server's copy of it. */
  upsertTask: (task: Task) => void
  /** Optimistic checklist change; the server's result replaces it. */
  setChecklist: (taskId: ID, checklist: ChecklistItem[]) => void
  removeTask: (id: ID) => void
  setError: (error: string | null) => void
}

export type BoardStore = BoardState & BoardActions

const withTask = (tasks: Task[], task: Task): Task[] =>
  tasks.some((t) => t.id === task.id) ? tasks.map((t) => (t.id === task.id ? task : t)) : [...tasks, task]

export const createBoardStore = (projectId: ID, projectColor: ProjectColor, tasks: Task[]) =>
  createStore<BoardStore>()((set) => ({
    projectId,
    projectColor,
    tasks,
    savedTasks: tasks,
    filter: { query: '', priority: 'all' },
    editingTaskId: null,
    draggingTaskId: null,
    dropTarget: null,
    error: null,

    syncFromServer: (tasks) => set({ tasks, savedTasks: tasks }),
    restoreSaved: () => set((s) => ({ tasks: s.savedTasks })),
    setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),
    openTask: (editingTaskId) => set({ editingTaskId }),
    closeTask: () => set({ editingTaskId: null }),
    startDrag: (draggingTaskId) => set({ draggingTaskId }),
    setDropTarget: (dropTarget) => set({ dropTarget }),
    endDrag: () => set({ draggingTaskId: null, dropTarget: null }),

    applyMove: (taskId, status, position, now) =>
      set((s) => ({
        tasks: s.tasks.map((t) =>
          t.id === taskId ? { ...t, ...applyStatusChange(t, status, now), position } : t,
        ),
      })),
    upsertTask: (task) =>
      set((s) => ({ tasks: withTask(s.tasks, task), savedTasks: withTask(s.savedTasks, task) })),
    setChecklist: (taskId, checklist) =>
      set((s) => ({ tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, checklist } : t)) })),
    removeTask: (id) => set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) })),
    setError: (error) => set({ error }),
  }))

/** Pure derivation, used with `useMemo` so components get stable arrays. */
export const visibleColumn = (tasks: Task[], filter: BoardFilter, status: TaskStatus): Task[] => {
  const query = filter.query.trim().toLowerCase()
  return tasks
    .filter(
      (t) =>
        t.status === status &&
        (filter.priority === 'all' || t.priority === filter.priority) &&
        (!query || t.title.toLowerCase().includes(query)),
    )
    .sort(compareByPosition)
}
