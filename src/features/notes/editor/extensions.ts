import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder as placeholderExtension } from '@codemirror/view'
import { tags } from '@lezer/highlight'

import { indentListOrSelection, noteIndentUnit, outdentListOrSelection, toggleBold, toggleCode, toggleItalic } from './commands'
import { wikiLinkCompletion, wikiLinkHighlight, type FindNoteTitles } from './wikiLinks'

/** Colours come from the app's CSS variables, so light and dark mode need no second theme. */
const highlightStyle = HighlightStyle.define([
  // The most specific matching tag wins and rules are not merged, so every level carries the weight.
  { tag: [tags.heading, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: '600' },
  { tag: tags.heading1, fontWeight: '600', fontSize: '1.2em' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.monospace, backgroundColor: 'color-mix(in oklab, var(--muted-foreground) 14%, transparent)', borderRadius: '3px' },
  { tag: tags.link, color: 'var(--link)' },
  { tag: tags.url, color: 'var(--link)' },
  { tag: tags.quote, color: 'var(--muted-foreground)', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.meta], color: 'var(--muted-foreground)' },
])

const theme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--foreground)', fontSize: '0.875rem' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono), ui-monospace, monospace', lineHeight: '1.65' },
  '.cm-content': { padding: '0.75rem 0.25rem', caretColor: 'var(--foreground)', minHeight: '24rem' },
  '.cm-line': { padding: '0 0.75rem' },
  '.cm-placeholder': { color: 'var(--muted-foreground)' },
  '.cm-cursor': { borderLeftColor: 'var(--foreground)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'color-mix(in oklab, var(--ring) 35%, transparent)',
  },
  '.cm-wikilink': { color: 'var(--link)', textDecoration: 'underline', textUnderlineOffset: '2px' },
  '.cm-tooltip': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
    borderRadius: '0.5rem',
    boxShadow: '0 4px 12px rgb(0 0 0 / 0.12)',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-sans), system-ui, sans-serif', maxHeight: '14rem' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '0.25rem 0.75rem' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' },
})

export interface MarkdownExtensionsOptions {
  placeholder?: string
  /** Accessible name source for the editable area (the visible "Content" label). */
  labelledBy: string
  onChange: (value: string) => void
  /** Ctrl/⌘+Enter. */
  onSubmit?: () => void
  findNoteTitles: FindNoteTitles
}

/** Everything the note editor adds on top of CodeMirror's core, in one place. */
export const markdownExtensions = ({ placeholder, labelledBy, onChange, onSubmit, findNoteTitles }: MarkdownExtensionsOptions): Extension[] => [
  history(),
  markdown({ base: markdownLanguage }), // GFM: checklists, tables, strikethrough; Enter continues lists and quotes
  noteIndentUnit,
  closeBrackets(),
  wikiLinkCompletion(findNoteTitles),
  wikiLinkHighlight,
  syntaxHighlighting(highlightStyle),
  EditorView.lineWrapping,
  theme,
  placeholder ? placeholderExtension(placeholder) : [],
  EditorView.contentAttributes.of({ 'aria-labelledby': labelledBy, spellcheck: 'true', autocapitalize: 'sentences' }),
  keymap.of([
    { key: 'Mod-Enter', run: () => (onSubmit ? (onSubmit(), true) : false) },
    { key: 'Mod-b', run: toggleBold },
    { key: 'Mod-i', run: toggleItalic },
    { key: 'Mod-e', run: toggleCode },
    { key: 'Tab', run: indentListOrSelection },
    { key: 'Shift-Tab', run: outdentListOrSelection },
    ...completionKeymap,
    ...closeBracketsKeymap,
    ...historyKeymap,
    ...defaultKeymap,
  ]),
  EditorView.updateListener.of((update) => {
    if (update.docChanged) onChange(update.state.doc.toString())
  }),
]
