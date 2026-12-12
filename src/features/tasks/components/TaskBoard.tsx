'use client'

import { KanbanIcon, ListIcon, SearchIcon, XIcon } from 'lucide-react'
import { useMemo } from 'react'

import type { TaskDependencies } from '@/application/tasks/dependencies'
import type { NoteSummary } from '@/domain/notes/note'
import type { ID } from '@/domain/shared/types'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { TASK_PRIORITIES, type TaskPriority } from '@/domain/tasks/task'
import { cn } from '@/utilities/ui'
import { useUIStore } from '../../shell/uiStore'
import { useBoardStore } from '../BoardStoreProvider'
import { DependenciesProvider } from '../DependenciesProvider'
import { PRIORITY_LABELS } from '../labels'
import { KanbanBoard } from './KanbanBoard'
import { QuickAddTask } from './QuickAddTask'
import { TaskDialog } from './TaskDialog'
import { TaskList } from './TaskList'

/** Client root of a project's task area. Must be rendered inside `BoardStoreProvider`. */
export function TaskBoard({
  readOnly,
  notesByTask,
  dependencies,
  hiddenDoneCount,
}: {
  readOnly: boolean
  notesByTask: Record<ID, NoteSummary[]>
  /** "Blocked by" / "blocks" per task; tasks without links are absent. */
  dependencies: Record<ID, TaskDependencies>
  /** Done tasks the server left out; shown as a "Show all" link under the done tasks. */
  hiddenDoneCount: number
}) {
  const view = useUIStore((s) => s.projectView)
  const setView = useUIStore((s) => s.setProjectView)
  const filter = useBoardStore((s) => s.filter)
  const setFilter = useBoardStore((s) => s.setFilter)
  const error = useBoardStore((s) => s.error)
  const setError = useBoardStore((s) => s.setError)

  const noteCounts = useMemo(
    () => Object.fromEntries(Object.entries(notesByTask).map(([id, notes]) => [id, notes.length])),
    [notesByTask],
  )

  return (
    <DependenciesProvider dependencies={dependencies}>
    <div className="flex flex-col gap-4">
      {!readOnly && <QuickAddTask />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1 sm:w-56 sm:flex-none">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            placeholder="Filter tasks…"
            aria-label="Filter tasks"
            value={filter.query}
            onChange={(e) => setFilter({ query: e.target.value })}
            className="h-8 pl-8 shadow-none md:text-xs"
          />
        </div>
        <NativeSelect
          aria-label="Filter by priority"
          value={filter.priority}
          onChange={(e) => setFilter({ priority: e.target.value as TaskPriority | 'all' })}
          className="h-8 w-36 shadow-none md:text-xs"
        >
          <option value="all">All priorities</option>
          {TASK_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABELS[p]}
            </option>
          ))}
        </NativeSelect>
        <div className="ml-auto flex rounded-md border p-0.5" role="group" aria-label="View">
          {(
            [
              ['board', KanbanIcon, 'Board'],
              ['list', ListIcon, 'List'],
            ] as const
          ).map(([value, Icon, label]) => (
            <Button
              key={value}
              size="sm"
              variant="ghost"
              aria-pressed={view === value}
              onClick={() => setView(value)}
              className={cn('h-8', view === value && 'bg-accent')}
            >
              <Icon />
              {label}
            </Button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between rounded-md border border-error bg-error/30 px-3 py-2 text-sm">
          {error}
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)}>
            <XIcon className="size-4" />
          </button>
        </div>
      )}

      {view === 'board' ? (
        <KanbanBoard readOnly={readOnly} noteCounts={noteCounts} hiddenDoneCount={hiddenDoneCount} />
      ) : (
        <TaskList readOnly={readOnly} noteCounts={noteCounts} hiddenDoneCount={hiddenDoneCount} />
      )}

      <TaskDialog readOnly={readOnly} notesByTask={notesByTask} />
    </div>
    </DependenciesProvider>
  )
}
