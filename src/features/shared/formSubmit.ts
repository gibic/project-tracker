import type { FormEvent } from 'react'

/**
 * `onSubmit` handler that hands the form's values to `submit`.
 *
 * Use it instead of `<form action={submit}>` for forms with uncontrolled inputs. React resets an
 * action form when its action finishes, failed or not, which would wipe what the user typed just
 * when the save was refused or never reached the server. With `onSubmit` the form only changes when
 * the code resets it (or unmounts it after a successful save).
 */
export const onFormSubmit = (submit: (formData: FormData) => void) => (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault()
  submit(new FormData(event.currentTarget))
}
