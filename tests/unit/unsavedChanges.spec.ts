import { describe, expect, it } from 'vitest'

import { hasDraftChanges, isFieldEdited, type NoteDraft } from '@/features/notes/noteForm'
import { confirmLeave, leavesPage, registerLeaveGuard } from '@/features/shared/unsavedChanges'

describe('note draft', () => {
  const opened: NoteDraft = { body: 'Text', projectIds: ['1', '2'], taskIds: [] }

  it('has changes when the body or a link differs from what was opened', () => {
    expect(hasDraftChanges(opened, { ...opened, body: 'Text!' })).toBe(true)
    expect(hasDraftChanges(opened, { ...opened, projectIds: ['1'] })).toBe(true)
    expect(hasDraftChanges(opened, { ...opened, projectIds: ['1', '3'] })).toBe(true)
    expect(hasDraftChanges(opened, { ...opened, taskIds: ['7'] })).toBe(true)
  })

  it('has none when everything is back to what was opened, whatever the order of the links', () => {
    expect(hasDraftChanges(opened, { ...opened })).toBe(false)
    expect(hasDraftChanges(opened, { ...opened, projectIds: ['2', '1'] })).toBe(false)
  })

  it('counts a text field as edited only while it differs from its saved value', () => {
    expect(isFieldEdited({ value: 'New', defaultValue: 'Old' })).toBe(true)
    expect(isFieldEdited({ value: 'Old', defaultValue: 'Old' })).toBe(false)
  })
})

describe('leaving a page', () => {
  const current = 'http://localhost:3000/notes/new?title=Plan'

  it('is going to another path, query or site', () => {
    expect(leavesPage(current, '/')).toBe(true)
    expect(leavesPage(current, '/notes/new')).toBe(true)
    expect(leavesPage(current, 'https://example.com/notes/new?title=Plan')).toBe(true)
  })

  it('is not a link to the page itself or to a heading on it', () => {
    expect(leavesPage(current, '/notes/new?title=Plan')).toBe(false)
    expect(leavesPage(current, '#goals')).toBe(false)
  })

  it('needs no confirmation when no form is guarding the page', () => {
    expect(confirmLeave('/')).toBe(true)
  })

  it('is up to the registered guard until it is removed', () => {
    const unregister = registerLeaveGuard({ confirmLeave: (href) => href === '/notes', onPopState: () => {} })
    expect(confirmLeave('/notes')).toBe(true)
    expect(confirmLeave('/')).toBe(false)
    unregister()
    expect(confirmLeave('/')).toBe(true)
  })
})
