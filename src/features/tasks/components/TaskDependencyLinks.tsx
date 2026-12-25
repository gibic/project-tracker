'use client'

import { BanIcon, CircleCheckIcon, PlusIcon, XIcon } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition, type KeyboardEvent } from 'react'

import type { BlockerInput, LinkedTask } from '@/application/tasks/dependencies'
import type { ID } from '@/domain/shared/types'
import type { Task, TaskStatus } from '@/domain/tasks/task'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { MAX_SEARCH_QUERY } from '@/domain/search/search'
import { cn } from '@/utilities/ui'
import { callAction } from '../../shared/callAction'
import { SectionHeading } from '../../shared/headings'
import { usePaletteSearch } from '../../search/usePaletteSearch'
import { addTaskBlockerAction, removeTaskBlockerAction } from '../actions'
import { useTaskDependencies } from '../DependenciesProvider'
import { TASK_STATUS_LABELS } from '../labels'

type Side = 'blockedBy' | 'blocks'

const SIDE: Record<Side, { heading: string; empty: string; add: string }> = {
  blockedBy: {
    heading: 'Blocked by',
    empty: 'Nothing. Add tasks that must be done first.',
    add: 'Add a task this one waits on…',
  },
  blocks: {
    heading: 'Blocks',
    empty: 'No task waits on this one.',
    add: 'Add a task that waits on this one…',
  },
}

/** Done tasks may be older than the board's done limit, so their links load every done task. */
const taskHref = (projectId: ID, taskId: ID, status: TaskStatus) =>
  `/projects/${projectId}?task=${taskId}${status === 'done' ? '&done=all' : ''}`

/** The link between this task and `other`, from the side it is listed on. */
const linkInput = (side: Side, taskId: ID, other: ID): BlockerInput =>
  side === 'blockedBy' ? { taskId, blockerId: other } : { taskId: other, blockerId: taskId }

/**
 * "Blocked by" and "Blocks" of the open task. Each change saves immediately, like the checklist.
 * Tasks from any project can be linked. Rendered inside the task form, so no nested <form>.
 */
export function TaskDependencyLinks({ task, readOnly }: { task: Task; readOnly: boolean }) {
  const deps = useTaskDependencies(task.id)
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const change = (action: typeof addTaskBlockerAction, input: BlockerInput) => {
    setError(null)
    startTransition(async () => {
      const result = await callAction(action(input))
      if (!result.ok) {
        setError(result.error)
        // Without a session a reload ends on /login and loses unsaved edits in the task form.
        if (!result.sessionExpired) router.refresh()
      }
    })
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3" aria-busy={pending}>
      <div className="flex items-center gap-2">
        <SectionHeading as="h3">Dependencies</SectionHeading>
        {deps.blocked && task.status !== 'done' && (
          <Badge variant="destructive">
            <BanIcon className="size-3" aria-hidden />
            Blocked
          </Badge>
        )}
      </div>
      {(['blockedBy', 'blocks'] as const).map((side) => (
        <DependencyList
          key={side}
          side={side}
          task={task}
          linked={deps[side]}
          readOnly={readOnly}
          disabled={pending}
          onAdd={(other) => change(addTaskBlockerAction, linkInput(side, task.id, other))}
          onRemove={(other) => change(removeTaskBlockerAction, linkInput(side, task.id, other))}
        />
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      )}
    </div>
  )
}

function DependencyList({
  side,
  task,
  linked,
  readOnly,
  disabled,
  onAdd,
  onRemove,
}: {
  side: Side
  task: Task
  linked: LinkedTask[]
  readOnly: boolean
  disabled: boolean
  onAdd: (taskId: ID) => void
  onRemove: (taskId: ID) => void
}) {
  const { heading, empty, add } = SIDE[side]
  const headingId = `task-${side}-heading`
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h4 id={headingId} className="text-xs font-medium text-muted-foreground">
        {heading}
      </h4>
      {linked.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {linked.map((other) => (
            <li key={other.id} className="group flex items-center gap-2 text-sm">
              {other.status === 'done' ? (
                <CircleCheckIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <BanIcon
                  className={cn('size-3.5 shrink-0', side === 'blockedBy' ? 'text-destructive-foreground' : 'text-muted-foreground')}
                  aria-hidden
                />
              )}
              <Link
                href={taskHref(other.project.id, other.id, other.status)}
                className={cn(
                  'min-w-0 hover:underline [overflow-wrap:anywhere]',
                  other.status === 'done' && 'text-muted-foreground line-through',
                )}
              >
                {other.title}
                {other.project.id !== task.projectId && (
                  <span className="text-muted-foreground"> · {other.project.name}</span>
                )}
              </Link>
              <Badge variant="outline" className="ml-auto">
                {TASK_STATUS_LABELS[other.status]}
              </Badge>
              {!readOnly && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Remove "${other.title}" from ${heading.toLowerCase()}`}
                  className="text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:-m-1.5 pointer-coarse:p-1.5 pointer-coarse:opacity-100"
                  onClick={() => onRemove(other.id)}
                >
                  <XIcon className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <TaskPicker
          label={add}
          exclude={[task.id, ...linked.map((t) => t.id)]}
          disabled={disabled}
          onPick={onAdd}
        />
      )}
    </section>
  )
}

/** Search box over the user's tasks in every project (`GET /search`). */
function TaskPicker({
  label,
  exclude,
  disabled,
  onPick,
}: {
  label: string
  exclude: ID[]
  disabled: boolean
  onPick: (taskId: ID) => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const { results, loading, error } = usePaletteSearch(query, { kinds: ['task'], limit: 8 })
  const options = results.tasks.filter((t) => !exclude.includes(t.id))
  const open = query.trim().length > 0

  const pick = (id: ID) => {
    onPick(id)
    setQuery('')
    setActive(0)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (options.length ? (i + step + options.length) % options.length : 0))
    } else if (event.key === 'Enter') {
      // Enter would submit the surrounding task form.
      event.preventDefault()
      const option = options[active]
      if (option) pick(option.id)
    } else if (event.key === 'Escape' && query) {
      // Clear instead of closing the dialog.
      event.preventDefault()
      setQuery('')
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2">
        <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <Input
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-autocomplete="list"
          placeholder={label}
          value={query}
          maxLength={MAX_SEARCH_QUERY}
          disabled={disabled}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          className="h-7 border-none px-1 shadow-none focus-visible:ring-0 md:text-sm"
        />
      </div>
      {open && (
        <ul
          role="listbox"
          aria-label="Matching tasks"
          className="mt-1 flex max-h-56 flex-col overflow-y-auto rounded-md border bg-popover p-1 text-sm shadow-md"
        >
          {error ? (
            <li className="px-2 py-1.5 text-xs text-destructive-foreground">{error}</li>
          ) : options.length === 0 ? (
            <li className="px-2 py-1.5 text-xs text-muted-foreground">{loading ? 'Searching…' : 'No matching tasks.'}</li>
          ) : (
            options.map((option, index) => (
              <li
                key={option.id}
                role="option"
                aria-selected={index === active}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5',
                  index === active && 'bg-accent',
                )}
                onMouseEnter={() => setActive(index)}
                // Before the input's blur, so the pick is not lost.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option.id)}
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">{option.title}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {option.project.name} · {TASK_STATUS_LABELS[option.status]}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
