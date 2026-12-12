import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { Decoration, MatchDecorator, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'

import { matchesSearchTerms, parseSearchTerms } from '@/domain/search/search'

/** Looks up note titles for a typed prefix. Must honour `signal`. */
export type FindNoteTitles = (query: string, signal: AbortSignal) => Promise<string[]>

/** `[[` followed by the characters typed so far, up to the cursor (a `]` or newline ends a link). */
const OPEN_LINK = /\[\[[^[\]\n]*$/

/**
 * Autocomplete for `[[Note title]]`. Completing replaces what was typed and steps over the closing
 * brackets that bracket-closing already added, so there are never `]]]]`.
 */
export const wikiLinkSource =
  (findTitles: FindNoteTitles) =>
  async (context: CompletionContext): Promise<CompletionResult | null> => {
    const match = context.matchBefore(OPEN_LINK)
    if (!match) return null
    const from = match.from + 2
    const typed = context.state.sliceDoc(from, context.pos)
    const terms = parseSearchTerms(typed)
    if (terms.length === 0) return null

    const controller = new AbortController()
    context.addEventListener('abort', () => controller.abort())
    let titles: string[]
    try {
      titles = await findTitles(typed, controller.signal)
    } catch {
      return null // offline or aborted: no suggestions, typing carries on
    }
    if (context.aborted) return null

    const options: Completion[] = titles
      .filter((title) => !/[[\]\n]/.test(title) && matchesSearchTerms(title, terms))
      .map((title) => ({
        label: title,
        type: 'text',
        apply: (view: EditorView, _completion: Completion, start: number, end: number) => {
          const closed = view.state.sliceDoc(end, end + 2) === ']]'
          const insert = `${title}]]`
          view.dispatch({
            changes: { from: start, to: closed ? end + 2 : end, insert },
            selection: { anchor: start + insert.length },
            userEvent: 'input.complete',
          })
        },
      }))
    return options.length ? { from, options, filter: false } : null
  }

export const wikiLinkCompletion = (findTitles: FindNoteTitles) =>
  autocompletion({
    override: [wikiLinkSource(findTitles)],
    activateOnTyping: true,
    icons: false,
    tooltipClass: () => 'cm-wikilink-tooltip',
  })

const WIKI_LINK = new MatchDecorator({
  regexp: /\[\[[^[\]\n]+?\]\]/g,
  decoration: Decoration.mark({ class: 'cm-wikilink' }),
})

/** Marks complete `[[links]]` so they read as links while writing. */
export const wikiLinkHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = WIKI_LINK.createDeco(view)
    }
    update(update: ViewUpdate) {
      this.decorations = WIKI_LINK.updateDeco(update, this.decorations)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
