import { indentLess, indentMore } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { EditorSelection, type StateCommand } from '@codemirror/state'

/**
 * Toggles an inline markdown mark (`**`, `_`, `` ` ``) around every selection range.
 * - Empty selection: inserts the pair and puts the cursor between (or removes an empty pair).
 * - Text already wrapped, whether the marks are inside or just outside the selection: unwraps it.
 */
export const toggleInlineMark =
  (mark: string): StateCommand =>
  ({ state, dispatch }) => {
    const len = mark.length
    const changes = state.changeByRange((range) => {
      const { from, to } = range
      const text = state.sliceDoc(from, to)

      if (state.sliceDoc(from - len, from) === mark && state.sliceDoc(to, to + len) === mark) {
        return {
          changes: [
            { from: from - len, to: from },
            { from: to, to: to + len },
          ],
          range: EditorSelection.range(from - len, to - len),
        }
      }
      if (text.length >= len * 2 && text.startsWith(mark) && text.endsWith(mark)) {
        return {
          changes: [
            { from, to: from + len },
            { from: to - len, to },
          ],
          range: EditorSelection.range(from, to - len * 2),
        }
      }
      return {
        changes: [
          { from, insert: mark },
          { from: to, insert: mark },
        ],
        range: EditorSelection.range(from + len, to + len),
      }
    })
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input' }))
    return true
  }

export const toggleBold = toggleInlineMark('**')
export const toggleItalic = toggleInlineMark('_')
export const toggleCode = toggleInlineMark('`')

/** Four spaces nest under both `- ` and `1. ` items. */
export const noteIndentUnit = indentUnit.of('    ')

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/

/**
 * Tab indents list items and multi-line selections. Anywhere else it is not handled, so Tab still
 * moves focus on (a text editor must not trap keyboard users).
 */
export const indentListOrSelection: StateCommand = (target) => {
  const { state } = target
  const multiLine = state.selection.ranges.some((r) => state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number)
  const inList = state.selection.ranges.every((r) => LIST_ITEM.test(state.doc.lineAt(r.head).text))
  return multiLine || inList ? indentMore(target) : false
}

/** Shift+Tab: outdents when there is something to outdent, otherwise focus moves back. */
export const outdentListOrSelection: StateCommand = (target) => {
  const { state } = target
  const indented = state.selection.ranges.some((r) => {
    const first = state.doc.lineAt(r.from).number
    const last = state.doc.lineAt(r.to).number
    for (let n = first; n <= last; n++) if (/^\s/.test(state.doc.line(n).text)) return true
    return false
  })
  return indented ? indentLess(target) : false
}
