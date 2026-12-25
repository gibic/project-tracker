// Next.js runs this file in the browser before the app (and its router) starts.
import { onPopState } from '@/features/shared/unsavedChanges'

window.addEventListener('popstate', onPopState)
