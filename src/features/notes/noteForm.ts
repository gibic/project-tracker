import type { ID } from '@/domain/shared/types'

export interface NoteDraft {
  body: string
  projectIds: ID[]
  taskIds: ID[]
}

const sameIds = (a: ID[], b: ID[]) => a.length === b.length && a.every((id) => b.includes(id))

/** Whether the body or the links differ from what the editor opened with (the order of links does not matter). */
export const hasDraftChanges = (opened: NoteDraft, current: NoteDraft): boolean =>
  current.body !== opened.body ||
  !sameIds(current.projectIds, opened.projectIds) ||
  !sameIds(current.taskIds, opened.taskIds)

/**
 * Whether an uncontrolled text field holds something the user typed. React keeps `defaultValue` at
 * the saved value, and an untouched field follows it, so a value refreshed from the server is not an edit.
 */
export const isFieldEdited = (field: { value: string; defaultValue: string }): boolean => field.value !== field.defaultValue
