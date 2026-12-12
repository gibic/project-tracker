import { describe, expect, it } from 'vitest'

import type { Task } from '@/domain/tasks/task'

import { changedTaskFields, taskFormValues } from '@/features/tasks/taskForm'

const task: Task = {
  id: '1',
  projectId: '1',
  title: 'Water plants',
  description: 'Balcony',
  acceptanceCriteria: '',
  status: 'todo',
  priority: 'medium',
  dueDate: new Date('2026-12-11T12:00:00.000Z'),
  recurrence: 'daily',
  checklist: [],
  pullRequests: [],
  blockedBy: [],
  position: 1024,
  completedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

const form = (values: Record<string, string>) => {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

describe('task edit form', () => {
  const opened = taskFormValues(task)

  it('sends only the fields the user changed', () => {
    expect(changedTaskFields(opened, form({ ...opened, priority: 'high' }))).toEqual({
      priority: 'high',
    })
    expect(changedTaskFields(opened, form(opened))).toEqual({})
  })

  it('sends cleared values', () => {
    expect(changedTaskFields(opened, form({ ...opened, dueDate: '', recurrence: 'none' }))).toEqual(
      {
        dueDate: '',
        recurrence: 'none',
      },
    )
  })
})
