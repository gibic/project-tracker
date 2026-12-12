import type { FormEvent } from 'react'

/**
 * `onSubmit` handler that passes the form's data to `handle`, for forms whose save runs in its own
 * transition. Not `<form action={fn}>`: React resets an uncontrolled form as soon as that function
 * returns, which here is before the save is answered, so a failed save would show its message over
 * empty fields and the typed values would be lost. Browser validation (`required`) still runs first.
 */
export const submitFormData =
  (handle: (formData: FormData) => void) =>
  (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    handle(new FormData(event.currentTarget))
  }
