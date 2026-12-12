import { CompletionContext, type Completion } from '@codemirror/autocomplete'
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'

import {
  indentListOrSelection,
  noteIndentUnit,
  outdentListOrSelection,
  toggleBold,
  toggleCode,
  toggleItalic,
} from '../../src/features/notes/editor/commands'
import { wikiLinkSource } from '../../src/features/notes/editor/wikiLinks'

/** `|` marks the cursor, `<...>` a selection. */
const stateOf = (text: string) => {
  const from = text.indexOf('<')
  const to = text.indexOf('>') - 1
  const doc = text.replace('<', '').replace('>', '')
  const cursor = text.indexOf('|')
  return EditorState.create({
    extensions: noteIndentUnit,
    doc: doc.replace('|', ''),
    selection: from >= 0 ? EditorSelection.range(from, to) : EditorSelection.cursor(cursor >= 0 ? cursor : 0),
  })
}

const run = (command: (t: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }) => boolean, text: string) => {
  let state = stateOf(text)
  const handled = command({ state, dispatch: (tr) => (state = tr.state) })
  return { handled, doc: state.doc.toString(), from: state.selection.main.from, to: state.selection.main.to }
}

describe('toggleInlineMark', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(run(toggleBold, 'a <word> b')).toMatchObject({ doc: 'a **word** b', from: 4, to: 8 })
    expect(run(toggleItalic, '<word>')).toMatchObject({ doc: '_word_', from: 1, to: 5 })
    expect(run(toggleCode, '<x>')).toMatchObject({ doc: '`x`', from: 1, to: 2 })
  })

  it('puts the cursor between the marks when nothing is selected', () => {
    expect(run(toggleBold, 'a |b')).toMatchObject({ doc: 'a ****b', from: 4, to: 4 })
  })

  it('unwraps when the marks sit just outside the selection', () => {
    expect(run(toggleBold, '**<word>**')).toMatchObject({ doc: 'word', from: 0, to: 4 })
  })

  it('unwraps when the selection includes the marks', () => {
    expect(run(toggleItalic, '<_word_>')).toMatchObject({ doc: 'word', from: 0, to: 4 })
  })

  it('removes an empty pair, so pressing the shortcut twice is a no-op', () => {
    const once = run(toggleBold, 'x |')
    expect(once.doc).toBe('x ****')
    expect(run(toggleBold, `x **|**`).doc).toBe('x ')
  })

  it('does not treat bold as italic', () => {
    expect(run(toggleItalic, '**<word>**').doc).toBe('**_word_**')
  })

  it('handles several selection ranges', () => {
    let state = EditorState.create({
      doc: 'ab cd',
      selection: EditorSelection.create([EditorSelection.range(0, 2), EditorSelection.range(3, 5)]),
      extensions: EditorState.allowMultipleSelections.of(true),
    })
    toggleBold({ state, dispatch: (tr) => (state = tr.state) })
    expect(state.doc.toString()).toBe('**ab** **cd**')
  })
})

describe('Tab handling', () => {
  it('indents a list item and outdents it again', () => {
    const indented = run(indentListOrSelection, '- item|')
    expect(indented).toMatchObject({ handled: true, doc: '    - item' })
    expect(run(outdentListOrSelection, '    - item|')).toMatchObject({ handled: true, doc: '- item' })
  })

  it('indents numbered and checklist items', () => {
    expect(run(indentListOrSelection, '1. one|').doc).toBe('    1. one')
    expect(run(indentListOrSelection, '- [ ] todo|').doc).toBe('    - [ ] todo')
  })

  it('indents every line of a multi-line selection', () => {
    expect(run(indentListOrSelection, '<a\nb>').doc).toBe('    a\n    b')
  })

  it('leaves Tab to the browser outside lists, so focus can move on', () => {
    expect(run(indentListOrSelection, 'plain text|')).toMatchObject({ handled: false, doc: 'plain text' })
    expect(run(outdentListOrSelection, 'plain text|').handled).toBe(false)
  })
})

describe('[[ note title suggestions', () => {
  const contextAt = (text: string) => {
    const pos = text.indexOf('|')
    const state = EditorState.create({ doc: text.replace('|', '') })
    return new CompletionContext(state, pos, false)
  }

  it('offers matching titles after [[', async () => {
    const find = vi.fn().mockResolvedValue(['Launch plan', 'Plan B', 'Unrelated'])
    const result = await wikiLinkSource(find)(contextAt('see [[lau pla|'))
    expect(find).toHaveBeenCalledWith('lau pla', expect.any(AbortSignal))
    expect(result?.from).toBe(6)
    expect(result?.options.map((o) => o.label)).toEqual(['Launch plan']) // every term must prefix a title word
  })

  it('stays silent outside a link, for an empty query, and once the link is closed', async () => {
    const find = vi.fn().mockResolvedValue(['Launch plan'])
    const source = wikiLinkSource(find)
    expect(await source(contextAt('no link|'))).toBeNull()
    expect(await source(contextAt('[[|'))).toBeNull()
    expect(await source(contextAt('[[Launch]] and|'))).toBeNull()
    expect(await source(contextAt('[[a\nb|'))).toBeNull()
    expect(find).not.toHaveBeenCalled()
  })

  it('gives no suggestions when the lookup fails or nothing matches', async () => {
    expect(await wikiLinkSource(() => Promise.reject(new Error('offline')))(contextAt('[[lau|'))).toBeNull()
    expect(await wikiLinkSource(() => Promise.resolve(['Other']))(contextAt('[[lau|'))).toBeNull()
  })

  it('never suggests a title that cannot be written as a link', async () => {
    const result = await wikiLinkSource(() => Promise.resolve(['Launch [draft]', 'Launch plan']))(contextAt('[[lau|'))
    expect(result?.options.map((o) => o.label)).toEqual(['Launch plan'])
  })

  const apply = async (text: string, title: string) => {
    const context = contextAt(text)
    const result = await wikiLinkSource(() => Promise.resolve([title]))(context)
    const option = result!.options[0] as Completion & { apply: (v: EditorView, c: Completion, from: number, to: number) => void }
    let spec: TransactionSpec | undefined
    const view = { state: context.state, dispatch: (s: TransactionSpec) => (spec = s) } as unknown as EditorView
    option.apply(view, option, result!.from, context.pos)
    const next = context.state.update(spec!)
    return { doc: next.state.doc.toString(), cursor: next.state.selection.main.head }
  }

  it('completes and closes the link', async () => {
    expect(await apply('see [[lau|', 'Launch plan')).toEqual({ doc: 'see [[Launch plan]]', cursor: 19 })
  })

  it('steps over closing brackets that were already inserted', async () => {
    expect(await apply('see [[lau|]] now', 'Launch plan')).toEqual({ doc: 'see [[Launch plan]] now', cursor: 19 })
  })
})
