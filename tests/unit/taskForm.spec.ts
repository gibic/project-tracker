import { describe, expect, it } from 'vitest'

import type { Task } from '@/domain/tasks/task'

import { changedTaskFields, hasUnsavedTaskEdits, taskFormValues } from '@/features/tasks/taskForm'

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

  it('has unsaved edits only in fields the user edited that still differ', () => {
    const edited = new Set(['title'])
    expect(hasUnsavedTaskEdits(opened, form({ ...opened, title: 'Water herbs' }), edited)).toBe(true)
    // Edited and typed back to what it was.
    expect(hasUnsavedTaskEdits(opened, form(opened), edited)).toBe(false)
    // Changed on the server while open, shown in an untouched input: not the user's edit.
    expect(hasUnsavedTaskEdits(opened, form({ ...opened, description: 'Kitchen' }), edited)).toBe(false)
    expect(hasUnsavedTaskEdits(opened, form({ ...opened, title: 'Water herbs' }), new Set())).toBe(false)
  })

  it('has no unsaved edits when the fields are not submitted (read-only form)', () => {
    expect(hasUnsavedTaskEdits(opened, new FormData(), new Set(['title']))).toBe(false)
  })
})
