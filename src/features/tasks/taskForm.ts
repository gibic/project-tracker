import type { Task } from '@/domain/tasks/task'

import { toDateInputValue } from '../shared/format'

/** The edit form's fields as the form shows them. */
export const taskFormValues = (task: Task) => ({
  title: task.title,
  description: task.description,
  acceptanceCriteria: task.acceptanceCriteria,
  status: task.status as string,
  priority: task.priority as string,
  dueDate: toDateInputValue(task.dueDate),
  recurrence: task.recurrence ?? 'none',
})

export type TaskFormValues = ReturnType<typeof taskFormValues>

/**
 * Only the fields the user changed since the form opened. Sending the others would write back
 * stale values over changes saved meanwhile (by an agent, another tab, or a completed repeat).
 */
export const changedTaskFields = (
  opened: TaskFormValues,
  formData: FormData,
): Partial<Record<keyof TaskFormValues, unknown>> =>
  Object.fromEntries(
    Object.entries(opened).flatMap(([key, value]) => {
      const next = formData.get(key)
      return next === null || next === value ? [] : [[key, next]]
    }),
  )
