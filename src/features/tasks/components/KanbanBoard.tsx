'use client'

import { useMemo, type DragEvent } from 'react'

import type { ID } from '@/domain/shared/types'
import type { Task, TaskStatus } from '@/domain/tasks/task'

import { checklistProgress } from '@/domain/tasks/checklist'
import { TASK_STATUSES } from '@/domain/tasks/task'
import { cn } from '@/utilities/ui'
import { ProgressBar } from '../../projects/ProgressBar'
import { MetaLabel } from '../../shared/headings'
import { useBoardStore } from '../BoardStoreProvider'
import { visibleColumn } from '../boardStore'
import { TASK_STATUS_LABELS } from '../labels'
import { useTaskMutations } from '../useTaskMutations'
import { HiddenDoneNotice } from './HiddenDoneNotice'
import { TaskMeta } from './TaskMeta'

export function KanbanBoard({
  readOnly,
  noteCounts,
  hiddenDoneCount,
}: {
  readOnly: boolean
  noteCounts: Record<ID, number>
  hiddenDoneCount: number
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      {TASK_STATUSES.map((status) => (
        <Column
          key={status}
          status={status}
          readOnly={readOnly}
          noteCounts={noteCounts}
          hiddenCount={status === 'done' ? hiddenDoneCount : 0}
        />
      ))}
    </div>
  )
}

function Column({
  status,
  readOnly,
  noteCounts,
  hiddenCount,
}: {
  status: TaskStatus
  readOnly: boolean
  noteCounts: Record<ID, number>
  /** Tasks of this column the server did not send. */
  hiddenCount: number
}) {
  const tasks = useBoardStore((s) => s.tasks)
  const filter = useBoardStore((s) => s.filter)
  const draggingTaskId = useBoardStore((s) => s.draggingTaskId)
  const dropTarget = useBoardStore((s) => s.dropTarget)
  const setDropTarget = useBoardStore((s) => s.setDropTarget)
  const endDrag = useBoardStore((s) => s.endDrag)
  const { move } = useTaskMutations()

  const column = useMemo(() => visibleColumn(tasks, filter, status), [tasks, filter, status])
  // Neighbours are computed without the dragged card so dropping in place is a no-op position-wise.
  const others = useMemo(
    () => column.filter((t) => t.id !== draggingTaskId),
    [column, draggingTaskId],
  )

  const isTarget = dropTarget?.status === status

  const onDragOver = (event: DragEvent) => {
    if (readOnly || !draggingTaskId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (event.target === event.currentTarget) setDropTarget({ status, index: others.length })
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    if (readOnly || !draggingTaskId) return
    const index = dropTarget?.status === status ? dropTarget.index : others.length
    move(draggingTaskId, status, others[index - 1]?.id ?? null, others[index]?.id ?? null)
    endDrag()
  }

  return (
    <section
      aria-label={TASK_STATUS_LABELS[status]}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        'flex min-h-24 flex-col gap-2 border-t-2 border-foreground pt-3 pb-2 transition-colors md:min-h-48',
        isTarget && 'bg-accent/60',
      )}
    >
      <header className="flex flex-col gap-1 px-1 pb-2">
        <span className="font-display text-5xl leading-[0.9] font-extrabold tracking-[-0.05em] tabular-nums">
          {column.length}
        </span>
        <MetaLabel className="flex items-center gap-1.5">
          <StatusMark status={status} />
          {TASK_STATUS_LABELS[status]}
        </MetaLabel>
      </header>

      {column.map((task) => {
        // The dragged card stays mounted (removing a drag source cancels the drag) but takes no slot.
        if (task.id === draggingTaskId) {
          return (
            <div key={task.id} className="opacity-40">
              <TaskCard
                task={task}
                readOnly={readOnly}
                noteCount={noteCounts[task.id] ?? 0}
                onHover={() => {}}
              />
            </div>
          )
        }
        const index = others.indexOf(task)
        return (
          <div key={task.id}>
            {isTarget && dropTarget.index === index && <DropIndicator />}
            <TaskCard
              task={task}
              readOnly={readOnly}
              noteCount={noteCounts[task.id] ?? 0}
              onHover={(after) => setDropTarget({ status, index: after ? index + 1 : index })}
            />
          </div>
        )
      })}
      {isTarget && dropTarget.index >= others.length && <DropIndicator />}

      {column.length === 0 && !isTarget && (
        <p className="px-1 py-6 text-center text-xs text-muted-foreground">
          {readOnly ? 'Empty' : 'Drop tasks here'}
        </p>
      )}
      <HiddenDoneNotice count={hiddenCount} />
    </section>
  )
}

/** Small key square: striped for in progress, highlighter for review, none for the others. */
function StatusMark({ status }: { status: TaskStatus }) {
  if (status === 'in_progress')
    return (
      <span
        aria-hidden
        className="size-2.5 bg-[repeating-linear-gradient(135deg,var(--foreground)_0_2px,transparent_2px_4px)] ring-1 ring-inset ring-foreground"
      />
    )
  if (status === 'review') return <span aria-hidden className="size-2.5 bg-highlight ring-1 ring-inset ring-foreground" />
  return null
}

const DropIndicator = () => <div className="mb-2 h-0.5 rounded-full bg-primary" />

function TaskCard({
  task,
  readOnly,
  noteCount,
  onHover,
}: {
  task: Task
  readOnly: boolean
  noteCount: number
  /** `after` is true when the pointer is on the lower half of the card. */
  onHover: (after: boolean) => void
}) {
  const startDrag = useBoardStore((s) => s.startDrag)
  const endDrag = useBoardStore((s) => s.endDrag)
  const openTask = useBoardStore((s) => s.openTask)
  const color = useBoardStore((s) => s.projectColor)
  const progress = useMemo(() => checklistProgress(task.checklist), [task.checklist])

  return (
    <button
      type="button"
      draggable={!readOnly}
      onClick={() => openTask(task.id)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', task.id)
        startDrag(task.id)
      }}
      onDragEnd={endDrag}
      onDragOver={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        onHover(event.clientY > rect.top + rect.height / 2)
      }}
      className={cn(
        'flex w-full flex-col gap-2 rounded-sm border bg-card p-3 text-left transition hover:border-foreground/40',
        !readOnly && 'cursor-grab active:cursor-grabbing',
        task.status === 'done' && 'opacity-70',
      )}
    >
      <span className={cn('text-sm font-medium [overflow-wrap:anywhere]', task.status === 'done' && 'font-normal line-through')}>{task.title}</span>
      <TaskMeta task={task} noteCount={noteCount} />
      {progress.total > 0 && <ProgressBar progress={progress} color={color} compact label="Checklist progress" />}
    </button>
  )
}
