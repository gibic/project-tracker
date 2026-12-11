'use client'

import { PlusIcon } from 'lucide-react'
import { useRef, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { TASK_PRIORITIES } from '@/domain/tasks/task'
import { PRIORITY_LABELS } from '../labels'
import { useTaskMutations } from '../useTaskMutations'

export function QuickAddTask() {
  const formRef = useRef<HTMLFormElement>(null)
  const { create, pending } = useTaskMutations()

  // `onSubmit`, not a form `action`: React resets an action form only when the save and its page
  // refresh are done, which would wipe a title typed after the new task already shows on the board.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    create(
      { title: formData.get('title'), priority: formData.get('priority'), dueDate: formData.get('dueDate') },
      () => {
        formRef.current?.reset()
        formRef.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus()
      },
    )
  }

  return (
    <form ref={formRef} onSubmit={submit} aria-label="Add task" className="flex flex-wrap gap-2 rounded-lg border bg-card p-2 shadow-xs">
      <div className="relative min-w-48 flex-1">
        <PlusIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input name="title" placeholder="Add a task…" aria-label="Task title" required maxLength={200} className="bg-background pl-9" />
      </div>
      <NativeSelect name="priority" aria-label="Priority" defaultValue="medium" className="w-32">
        {TASK_PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {PRIORITY_LABELS[p]}
          </option>
        ))}
      </NativeSelect>
      <Input name="dueDate" type="date" aria-label="Due date" className="w-40" />
      <Button type="submit" disabled={pending}>
        <PlusIcon />
        Add
      </Button>
    </form>
  )
}
