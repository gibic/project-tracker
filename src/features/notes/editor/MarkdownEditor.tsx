'use client'

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { useEffect, useRef } from 'react'

import { cn } from '@/utilities/ui'
import { markdownExtensions } from './extensions'
import { findNoteTitles } from './findNoteTitles'

export interface MarkdownEditorProps {
  /** Read once: the editor owns the text afterwards and reports changes through `onChange`. */
  initialValue: string
  onChange: (value: string) => void
  onSubmit?: () => void
  /** id of the element that labels the editor. */
  labelledBy: string
  placeholder?: string
  /** Keeps the editor mounted (cursor and undo history survive) while something else is shown. */
  hidden?: boolean
}

/**
 * Markdown source editor (CodeMirror 6): syntax colouring, list/quote continuation, Tab to nest,
 * ⌘/Ctrl+B/I/E, bracket pairing, undo history and `[[` note-title suggestions. The value stays plain
 * markdown, so the domain, preview and MCP tools see exactly what was typed.
 */
export function MarkdownEditor({ initialValue, onChange, onSubmit, labelledBy, placeholder, hidden }: MarkdownEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onChange, onSubmit })
  useEffect(() => {
    callbacks.current = { onChange, onSubmit }
  })

  useEffect(() => {
    if (!host.current) return
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initialValue,
        extensions: markdownExtensions({
          placeholder,
          labelledBy,
          findNoteTitles,
          onChange: (value) => callbacks.current.onChange(value),
          onSubmit: () => callbacks.current.onSubmit?.(),
        }),
      }),
    })
    return () => view.destroy()
    // The document is read once; later prop changes must not rebuild the editor and drop the history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div
      ref={host}
      data-slot="markdown-editor"
      className={cn(
        'border-input min-h-96 w-full rounded-md border bg-transparent shadow-xs transition-[color,box-shadow]',
        'focus-within:ring-ring/10 dark:focus-within:ring-ring/20 focus-within:ring-4 focus-within:outline-1 outline-ring/50',
        hidden && 'hidden',
      )}
    />
  )
}
