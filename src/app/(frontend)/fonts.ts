import { Bricolage_Grotesque, Instrument_Sans, JetBrains_Mono } from 'next/font/google'

/** Headings and big numbers. */
export const displayFont = Bricolage_Grotesque({
  subsets: ['latin'],
  axes: ['opsz'],
  variable: '--font-bricolage-grotesque',
  display: 'swap',
})

/** Body text and UI. */
export const sansFont = Instrument_Sans({
  subsets: ['latin'],
  variable: '--font-instrument-sans',
  display: 'swap',
})

/** Labels, ids, dates and counts. */
export const monoFont = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
})
