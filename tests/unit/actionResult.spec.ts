import { redirect } from 'next/navigation'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppContext } from '@/application/context'

import { ValidationError } from '@/domain/shared/errors'
import { runAction, SESSION_EXPIRED_MESSAGE } from '@/features/shared/actionResult'
import { findAppContext } from '@/features/shared/server'

vi.mock('@/features/shared/server', () => ({ findAppContext: vi.fn() }))

describe('runAction', () => {
  const ctx = {} as AppContext
  beforeEach(() => {
    vi.mocked(findAppContext).mockResolvedValue(ctx)
  })

  it('returns the data of the use case', async () => {
    expect(await runAction(async (given) => given === ctx)).toEqual({ ok: true, data: true })
  })

  it('returns an error without a session, instead of redirecting away from the form', async () => {
    vi.mocked(findAppContext).mockResolvedValue(null)
    const execute = vi.fn()
    expect(await runAction(execute)).toEqual({ ok: false, error: SESSION_EXPIRED_MESSAGE, sessionExpired: true })
    expect(execute).not.toHaveBeenCalled()
  })

  it('turns domain errors into messages and lets redirects through', async () => {
    const refused = runAction(() => Promise.reject(new ValidationError('Title is required', 'title')))
    expect(await refused).toEqual({ ok: false, error: 'Title is required', field: 'title' })
    await expect(runAction(async () => redirect('/notes'))).rejects.toThrow('NEXT_REDIRECT')
  })
})
