import type { PaletteResults } from '@/features/search/paletteResults'

import type { FindNoteTitles } from './wikiLinks'

const DEBOUNCE_MS = 150
const SUGGESTIONS = 8

/** Note titles from `GET /search` (session cookie). Waits briefly so fast typing sends one request. */
export const findNoteTitles: FindNoteTitles = async (query, signal) => {
  await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS))
  if (signal.aborted) return []
  const response = await fetch(`/search?kind=note&limit=${SUGGESTIONS}&q=${encodeURIComponent(query)}`, { signal })
  if (!response.ok) return []
  const results = (await response.json()) as PaletteResults
  return results.notes.map((note) => note.title)
}
