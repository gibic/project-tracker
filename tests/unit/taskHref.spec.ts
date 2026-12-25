import { describe, expect, it } from 'vitest'

import { taskHref } from '@/features/tasks/taskHref'

describe('taskHref', () => {
  it('opens the task on its board', () => {
    expect(taskHref('1', '7')).toBe('/projects/1?task=7')
    expect(taskHref('1', '7', 'review')).toBe('/projects/1?task=7')
  })

  it('loads every done task for a done one, which may be past the board limit', () => {
    expect(taskHref('1', '7', 'done')).toBe('/projects/1?task=7&done=all')
  })
})
