'use client'

import { CopyPlusIcon, NotebookPenIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import Link from 'next/link'
import { useImperativeHandle, useRef, useState, type Ref } from 'react'

import type { NoteSummary } from '@/domain/notes/note'
import type { ID } from '@/domain/shared/types'
import type { Task } from '@/domain/tasks/task'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { TASK_RECURRENCES, TASK_RECURRENCE_LABELS } from '@/domain/tasks/recurrence'
import { TASK_PRIORITIES, TASK_STATUSES } from '@/domain/tasks/task'
import { onFormSubmit } from '../../shared/formSubmit'
import { toDateInputValue } from '../../shared/format'
import { SectionHeading } from '../../shared/headings'
import { useBoardStore } from '../BoardStoreProvider'
import { PRIORITY_LABELS, TASK_STATUS_LABELS } from '../labels'
import { changedTaskFields, hasUnsavedTaskEdits, taskFormValues } from '../taskForm'
import { useTaskMutations } from '../useTaskMutations'
import { TaskChecklist } from './TaskChecklist'
import { TaskDependencyLinks } from './TaskDependencyLinks'
import { TaskPullRequests } from './TaskPullRequests'

export function TaskDialog({
  readOnly,
  notesByTask,
}: {
  readOnly: boolean
  notesByTask: Record<ID, NoteSummary[]>
}) {
  const task = useBoardStore((s) => s.tasks.find((t) => t.id === s.editingTaskId) ?? null)
  const closeTask = useBoardStore((s) => s.closeTask)
  const form = useRef<TaskFormHandle>(null)

  /** Esc, a backdrop click or ×. Saving and deleting close the dialog directly. */
  const requestClose = () => {
    if (form.current?.confirmDiscard() ?? true) closeTask()
  }

  return (
    <Dialog open={task !== null} onClose={requestClose} title={readOnly ? 'Task' : 'Edit task'}>
      {/* `key` resets the uncontrolled form, and its snapshot, when another task opens. */}
      {task && (
        <TaskForm
          key={task.id}
          ref={form}
          task={task}
          readOnly={readOnly}
          notes={notesByTask[task.id] ?? []}
        />
      )}
    </Dialog>
  )
}

interface TaskFormHandle {
  /** True when there is nothing to lose, or the user agreed to discard their unsaved edits. */
  confirmDiscard: (message?: string) => boolean
}

const DISCARD_EDITS = 'Discard your unsaved changes to this task?'

function TaskForm({
  task,
  readOnly,
  notes,
  ref,
}: {
  task: Task
  readOnly: boolean
  notes: NoteSummary[]
  ref: Ref<TaskFormHandle>
}) {
  const projectId = useBoardStore((s) => s.projectId)
  const closeTask = useBoardStore((s) => s.closeTask)
  // Shown above the buttons: the board's banner is behind the dialog.
  const [error, setError] = useState<string | null>(null)
  const { update, duplicate, remove, pending } = useTaskMutations({ onError: setError })
  // What the form showed when it opened; a save sends only what differs from it.
  const [opened] = useState(() => taskFormValues(task))
  const formRef = useRef<HTMLFormElement>(null)
  // Names of the fields the user typed in or changed, to tell their edits from server updates.
  const edited = useRef(new Set<string>())

  const confirmDiscard = (message = DISCARD_EDITS) => {
    const formElement = formRef.current
    if (!formElement || !hasUnsavedTaskEdits(opened, new FormData(formElement), edited.current)) {
      return true
    }
    return confirm(message)
  }
  useImperativeHandle(ref, () => ({ confirmDiscard }))

  const submit = (formData: FormData) =>
    update(task.id, changedTaskFields(opened, formData), closeTask)

  return (
    <form
      ref={formRef}
      onSubmit={onFormSubmit(submit)}
      onChange={(event) => {
        const { name } = event.target as Partial<HTMLInputElement>
        if (name) edited.current.add(name)
      }}
      className="flex flex-col gap-4"
    >
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="task-title">Title</Label>
          <Input id="task-title" name="title" defaultValue={task.title} required maxLength={200} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="task-description">Description</Label>
          <Textarea
            id="task-description"
            name="description"
            defaultValue={task.description}
            rows={4}
            maxLength={5000}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="task-acceptance">Done when</Label>
          <Textarea
            id="task-acceptance"
            name="acceptanceCriteria"
            defaultValue={task.acceptanceCriteria}
            rows={3}
            maxLength={5000}
            placeholder={'- Tests pass\n- Endpoint returns 404 for unknown ids'}
            aria-describedby="task-acceptance-hint"
          />
          <p id="task-acceptance-hint" className="text-xs text-muted-foreground">
            Acceptance criteria. Agents read them in the task brief and check their work against them.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="task-status">Status</Label>
            <NativeSelect id="task-status" name="status" defaultValue={task.status}>
              {TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS_LABELS[s]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="task-priority">Priority</Label>
            <NativeSelect id="task-priority" name="priority" defaultValue={task.priority}>
              {TASK_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="task-due">Due date</Label>
            <Input
              id="task-due"
              name="dueDate"
              type="date"
              defaultValue={toDateInputValue(task.dueDate)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="task-recurrence">Repeat</Label>
            <NativeSelect
              id="task-recurrence"
              name="recurrence"
              defaultValue={task.recurrence ?? 'none'}
            >
              <option value="none">Does not repeat</option>
              {TASK_RECURRENCES.map((r) => (
                <option key={r} value={r}>
                  {TASK_RECURRENCE_LABELS[r]}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      </fieldset>

      <TaskChecklist task={task} readOnly={readOnly} />

      <TaskDependencyLinks task={task} readOnly={readOnly} />

      <TaskPullRequests task={task} />

      <div className="flex flex-col gap-2 rounded-md border p-3">
        <div className="flex items-center justify-between">
          <SectionHeading as="h3">Linked notes</SectionHeading>
          <Link
            href={`/notes/new?projectId=${projectId}&taskId=${task.id}`}
            className="-my-1 inline-flex items-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <PlusIcon className="size-3" /> New note
          </Link>
        </div>
        {notes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No notes for this task.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {notes.map((note) => (
              <li key={note.id}>
                <Link
                  href={`/notes/${note.id}`}
                  className="flex items-center gap-1.5 text-sm hover:underline"
                >
                  <NotebookPenIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{note.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      )}

      {!readOnly && (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            className="text-destructive-foreground"
            onClick={() => {
              if (confirm(`Delete "${task.title}"?`)) remove(task.id, closeTask)
            }}
          >
            <Trash2Icon />
            Delete
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                // The copy is made from the saved task and replaces this form.
                if (confirmDiscard(`${DISCARD_EDITS} The copy is made from the saved task.`)) {
                  duplicate(task.id)
                }
              }}
            >
              <CopyPlusIcon />
              Duplicate
            </Button>
            <Button type="submit" disabled={pending}>
              Save
            </Button>
          </div>
        </div>
      )}
    </form>
  )
}
