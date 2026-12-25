import { describe, expect, it } from 'vitest'

import type { Task } from '@/domain/tasks/task'

import { createBoardStore } from '@/features/tasks/boardStore'

const task = (id: string, patch: Partial<Task> = {}): Task => ({
  id,
  projectId: '1',
  title: `Task ${id}`,
  description: '',
  acceptanceCriteria: '',
  status: 'todo',
  priority: 'medium',
  dueDate: null,
  recurrence: null,
  checklist: [{ id: 'a', text: 'Step', done: false, position: 1024 }],
  pullRequests: [],
  blockedBy: [],
  position: 1024,
  completedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...patch,
})

describe('board store: restoreSaved', () => {
  it('drops optimistic moves, checklist changes and removals', () => {
    const tasks = [task('1'), task('2'), task('3')]
    const store = createBoardStore('1', 'slate', tasks)
    store.getState().applyMove('1', 'done', 2048, new Date())
    store.getState().setChecklist('2', [])
    store.getState().removeTask('3')
    expect(store.getState().tasks).not.toEqual(tasks)
    store.getState().restoreSaved()
    expect(store.getState().tasks).toEqual(tasks)
  })

  it('keeps what the server has confirmed since the board opened', () => {
    const store = createBoardStore('1', 'slate', [task('1')])
    store.getState().syncFromServer([task('1', { title: 'Renamed' })])
    store.getState().upsertTask(task('2'))
    store.getState().upsertTask(task('2', { priority: 'high' }))
    store.getState().setChecklist('1', [])
    store.getState().restoreSaved()
    expect(store.getState().tasks).toEqual([task('1', { title: 'Renamed' }), task('2', { priority: 'high' })])
  })
})
