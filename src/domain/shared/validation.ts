import { ValidationError } from './errors'

export const requireText = (
  value: unknown,
  field: string,
  { min = 1, max }: { min?: number; max: number },
): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length < min) throw new ValidationError(`${field} is required`, field)
  if (text.length > max) throw new ValidationError(`${field} must be at most ${max} characters`, field)
  return text
}

export const optionalText = (value: unknown, field: string, max: number): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length > max) throw new ValidationError(`${field} must be at most ${max} characters`, field)
  return text
}

export const oneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T => {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}`, field)
}

/** Drops `undefined` entries so a partial update can be spread over the current values. */
export const definedFields = <T extends object>(input: T): Partial<T> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>

/**
 * The entries of `values` whose key the caller sent in `given`. A partial update writes only
 * these, so it cannot undo a concurrent change to a field it did not touch.
 */
export const givenFields = <T extends object>(values: T, given: object): Partial<T> =>
  Object.fromEntries(Object.entries(values).filter(([key]) => key in given)) as Partial<T>
