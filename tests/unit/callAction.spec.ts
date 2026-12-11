import { redirect } from 'next/navigation'
import { describe, expect, it } from 'vitest'

import { callAction, UNREACHABLE_MESSAGE } from '@/features/shared/callAction'

describe('callAction', () => {
  it('passes results through and turns a dropped request into a message', async () => {
    expect(await callAction(Promise.resolve({ ok: true as const, data: 1 }))).toEqual({ ok: true, data: 1 })
    expect(await callAction(Promise.resolve({ ok: false as const, error: 'Refused' }))).toEqual({ ok: false, error: 'Refused' })
    expect(await callAction(Promise.reject(new TypeError('Failed to fetch')))).toEqual({
      ok: false,
      error: UNREACHABLE_MESSAGE,
    })
  })

  it('lets Next.js redirects through', async () => {
    const thrown = (() => {
      try {
        redirect('/login')
      } catch (error) {
        return error
      }
    })()
    await expect(callAction(Promise.reject(thrown))).rejects.toBe(thrown)
  })
})
