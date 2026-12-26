import { test, expect, type Page } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'

test.describe.configure({ mode: 'serial' })

test.describe('Workspace', () => {
  let page: Page
  const projectName = `E2E Project ${Date.now()}`
  const noteTitle = `Spec notes ${Date.now()}`
  const linkedTitle = `Glossary ${Date.now()}`

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    page = await (await browser.newContext()).newPage()
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  /** A separate project with one "Stays put" task in To do, opened on its board; later tests keep theirs. */
  const openOwnBoard = async (name: string) => {
    const payload = await getPayload({ config })
    const owner = (await payload.find({ collection: 'users', where: { email: { equals: testUser.email } } })).docs[0]
    const project = await payload.create({
      collection: 'projects',
      data: { name: `${name} ${Date.now()}`, color: 'slate', status: 'active', owner: owner.id },
    })
    await payload.create({
      collection: 'tasks',
      data: { title: 'Stays put', project: project.id, status: 'todo', priority: 'medium', position: 1024, owner: owner.id },
      user: owner, // the project field only accepts the user's own projects
    })
    await page.goto(`${baseURL}/projects/${project.id}`)
    const card = page.getByRole('region', { name: 'To do' }).getByRole('button', { name: /Stays put/ })
    await expect(card).toBeVisible()
    return { payload, project, card }
  }

  const signIn = async (tab: Page) => {
    await tab.goto(`${baseURL}/login`)
    await tab.getByLabel('Email').fill(testUser.email)
    await tab.getByLabel('Password').fill(testUser.password)
    await tab.getByRole('button', { name: 'Sign in' }).click()
    await expect(tab.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  }

  const expectStillInTodo = async () => {
    await expect(page.getByRole('region', { name: 'To do' }).getByText('Stays put')).toBeVisible()
    await expect(page.getByRole('region', { name: 'Done' }).getByText('Stays put')).toHaveCount(0)
  }

  test('redirects to login and signs in', async () => {
    await page.goto(baseURL)
    await expect(page).toHaveURL(`${baseURL}/login`)
    await page.getByLabel('Email').fill(testUser.email)
    await page.getByLabel('Password').fill(testUser.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  })

  test('creates a project and tasks', async () => {
    await page.goto(`${baseURL}/projects`)
    await page.getByRole('button', { name: 'New project' }).click()
    await page.getByLabel('Name').fill(projectName)
    await page.getByRole('button', { name: 'Create project' }).click()
    await expect(page.getByRole('heading', { name: projectName })).toBeVisible()

    for (const title of ['Write spec', 'Ship it']) {
      await page.getByLabel('Task title').fill(title)
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(page.getByRole('region', { name: 'To do' }).getByText(title)).toBeVisible()
    }
  })

  test('drags a task to done and keeps it after reload', async () => {
    const card = page.getByRole('region', { name: 'To do' }).getByRole('button', { name: /Write spec/ })
    const saved = page.waitForResponse((response) => response.request().method() === 'POST')
    await card.dragTo(page.getByRole('region', { name: 'Done' }))
    // Optimistic: visible before the server action finishes.
    await expect(page.getByRole('region', { name: 'Done' }).getByText('Write spec')).toBeVisible()
    await saved
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)

    await page.reload()
    await expect(page.getByRole('region', { name: 'Done' }).getByText('Write spec')).toBeVisible()
    await expect(page.getByText('1/2 done')).toBeVisible()
  })

  test('reloads the board from the server when a move fails', async () => {
    const { payload, project, card } = await openOwnBoard('Archived later')
    // Archived behind the open page's back, so the server refuses the move.
    await payload.update({ collection: 'projects', id: project.id, data: { status: 'archived' } })
    await card.dragTo(page.getByRole('region', { name: 'Done' }))

    await expect(page.getByRole('main').getByRole('alert')).toContainText('is archived')
    // Only a reload from the server knows the project is archived now; a local undo would not.
    await expect(page.getByRole('main').getByText('Archived', { exact: true })).toBeVisible()
    await expectStillInTodo()
  })

  test('shows a message and reloads the board when a save never reaches the server', async () => {
    const { project, card } = await openOwnBoard('Connection lost')
    // Drop only the save (a server action POST to the page URL), not the reload that follows it.
    await page.route(
      `**/projects/${project.id}`,
      (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback()),
      { times: 1 },
    )
    await card.dragTo(page.getByRole('region', { name: 'Done' }))

    await expect(page.getByRole('main').getByRole('alert')).toContainText('reach the server')
    await expectStillInTodo()
  })

  test('keeps a form open with a message when its save never reaches the server', async () => {
    await page.goto(`${baseURL}/projects`)
    await page.route(
      '**/projects',
      (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback()),
      { times: 1 },
    )
    await page.getByRole('button', { name: 'New project' }).click()
    await page.getByLabel('Name').fill('Never saved')
    await page.getByRole('button', { name: 'Create project' }).click()

    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('reach the server')
    await expect(page.getByLabel('Name')).toHaveValue('Never saved')
  })

  test('keeps a task edit in its dialog when the save never reaches the server', async () => {
    const { project, card } = await openOwnBoard('Edit lost')
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    await expect(dialog.getByLabel('Title')).toHaveValue('Stays put')
    await page.route(
      `**/projects/${project.id}`,
      (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback()),
      { times: 1 },
    )
    await dialog.getByLabel('Title').fill('Edited while offline')
    await dialog.getByLabel('Description').fill('Typed while offline')
    await dialog.getByRole('button', { name: 'Save' }).click()

    await expect(dialog.getByRole('alert')).toContainText('reach the server')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Title')).toHaveValue('Edited while offline')
    await expect(dialog.getByLabel('Description')).toHaveValue('Typed while offline')

    // Nothing was lost on the way, so saving again (now online) works and closes the dialog.
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('region', { name: 'To do' }).getByText('Edited while offline')).toBeVisible()
  })

  test('shows errors from the task dialog inside it, not behind it', async () => {
    const { project, card } = await openOwnBoard('Dialog errors')
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    const description = dialog.getByLabel('Description')
    await expect(description).toHaveAttribute('maxlength', '5000')

    // The server's limit still applies to a value the attribute does not stop (as in the issue).
    await description.evaluate((element) => element.removeAttribute('maxlength'))
    await description.fill('x'.repeat(5001))
    await dialog.getByRole('button', { name: 'Save' }).click()
    const alert = dialog.getByRole('alert')
    await expect(alert).toContainText('5000')
    await expect(dialog).toBeVisible()
    // On top, not under the modal's backdrop.
    await alert.scrollIntoViewIfNeeded()
    expect(
      await alert.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      }),
    ).toBe(true)

    // A checklist change that fails says so in the checklist.
    await page.route(
      `**/projects/${project.id}`,
      (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback()),
      { times: 1 },
    )
    await dialog.getByLabel('Add checklist item').fill('Never saved')
    await dialog.getByLabel('Add checklist item').press('Enter')
    await expect(dialog.getByRole('alert').filter({ hasText: 'reach the server' })).toBeVisible()

    await description.fill('')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
  })

  test('keeps unsaved task edits when a checklist or blocker change finds the session expired', async () => {
    const { payload, project, card } = await openOwnBoard('Session expired')
    const { docs } = await payload.find({ collection: 'tasks', where: { project: { equals: project.id } } })
    const owner = typeof project.owner === 'object' ? project.owner : await payload.findByID({ collection: 'users', id: project.owner })
    const blocker = await payload.create({
      collection: 'tasks',
      data: { title: 'Comes first', project: project.id, status: 'todo', priority: 'medium', position: 2048, owner: owner.id },
      user: owner,
    })
    await payload.update({
      collection: 'tasks',
      id: docs[0].id,
      data: { blockedBy: [blocker.id], checklist: [{ text: 'First step', done: false, position: 1024 }] },
      user: owner,
    })
    await page.reload()
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    const description = dialog.getByLabel('Description')
    const step = dialog.getByRole('checkbox', { name: /First step/ })
    const newItem = dialog.getByLabel('Add checklist item')
    const expired = dialog.getByRole('alert').filter({ hasText: 'Your session has expired' })
    const expectEditKept = async () => {
      await page.waitForTimeout(500) // a reload would have reached /login by now
      await expect(page).toHaveURL(`${baseURL}/projects/${project.id}`)
      await expect(description).toHaveValue('Typed, not saved')
    }
    await description.fill('Typed, not saved')
    await page.context().clearCookies()

    // Ticking is undone, and a new item goes back to its input.
    await step.click()
    await expect(expired).toHaveCount(1)
    await expect(step).not.toBeChecked()
    await expectEditKept()
    // Two in a row, the second before the first is answered: both come back, one after the other.
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    const board = `**/projects/${project.id}`
    await page.route(board, async (route) => {
      if (route.request().method() === 'POST') await held
      await route.fallback()
    })
    await newItem.fill('Second step')
    await newItem.press('Enter')
    await newItem.fill('Third step')
    await newItem.press('Enter')
    await expect(dialog.getByRole('checkbox')).toHaveCount(3)
    answer()
    await expect(newItem).toHaveValue('Second step')
    await expect(dialog.getByRole('checkbox')).toHaveCount(1)
    await page.unroute(board)
    await expectEditKept()

    // A rename stays in its input, marked as not saved; Escape goes back to the saved text.
    const itemText = dialog.getByRole('textbox', { name: 'Checklist item' })
    const rename = async () => {
      await itemText.first().fill('Renamed step')
      await itemText.first().press('Enter')
    }
    await rename()
    await expect(itemText.first()).toHaveAttribute('aria-invalid', 'true')
    await expect(itemText.first()).toHaveValue('Renamed step')
    await itemText.first().press('Escape')
    await expect(itemText.first()).toHaveValue('First step')
    await expect(itemText.first()).not.toHaveAttribute('aria-invalid')
    await rename()
    await expect(itemText.first()).toHaveAttribute('aria-invalid', 'true')
    await expectEditKept()

    const removeBlocker = dialog.getByRole('button', { name: 'Remove "Comes first" from blocked by' })
    await removeBlocker.click()
    await expect(expired).toHaveCount(2)
    await expect(removeBlocker).toBeVisible()
    await expectEditKept()

    // Signed in again in another tab, everything can be saved from the same dialog.
    const other = await page.context().newPage()
    await signIn(other)
    await other.close()
    await newItem.press('Enter')
    await expect(newItem).toHaveValue('Third step')
    await newItem.press('Enter')
    await expect(newItem).toHaveValue('')
    await expect(dialog.getByRole('checkbox')).toHaveCount(3)
    await step.click()
    await itemText.first().press('Enter')
    await expect(itemText.first()).not.toHaveAttribute('aria-invalid')
    await removeBlocker.click()
    await expect(removeBlocker).toHaveCount(0)
    await expect(expired).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog).toBeHidden()
    await page.reload()
    await card.click()
    await expect(description).toHaveValue('Typed, not saved')
    await expect(dialog.getByRole('checkbox', { name: /Renamed step/ })).toBeChecked()
    await expect(dialog.getByRole('checkbox', { name: /Second step|Third step/ })).toHaveCount(2)
    await dialog.getByRole('button', { name: 'Close' }).click()
  })

  test('undoes a move and stays on the board when the session has expired', async () => {
    const { card } = await openOwnBoard('Move expired')
    await page.context().clearCookies()
    await card.dragTo(page.getByRole('region', { name: 'Done' }))
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Your session has expired')
    await expectStillInTodo()
    await signIn(page)
  })

  test('asks before a task dialog discards unsaved edits', async () => {
    const { card } = await openOwnBoard('Unsaved edits')
    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    const title = dialog.getByLabel('Title')
    /** Answers the confirm() that `act` opens and returns its message. `act` resolves only once it is answered. */
    const answerConfirm = async (accept: boolean, act: () => Promise<void>) => {
      const [message] = await Promise.all([
        page.waitForEvent('dialog').then(async (prompt) => {
          const text = prompt.message()
          await (accept ? prompt.accept() : prompt.dismiss())
          return text
        }),
        act(),
      ])
      return message
    }

    // Nothing edited: closes without asking.
    await card.click()
    await expect(title).toHaveValue('Stays put')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await card.click()
    await title.fill('Typed, not saved')

    // Esc, ×, a backdrop click and Duplicate each ask; declining keeps the edit in the open dialog.
    expect(await answerConfirm(false, () => page.keyboard.press('Escape'))).toContain('unsaved changes')
    await expect(title).toHaveValue('Typed, not saved')
    // The browser may close it without a cancelable `cancel` (a repeated Esc, per the HTML spec's
    // close watchers). Declining must bring it back with the edit.
    await answerConfirm(false, () =>
      page.locator('dialog[open]').evaluate((element) => (element as HTMLDialogElement).close()),
    )
    await expect(dialog).toBeVisible()
    await expect(title).toHaveValue('Typed, not saved')
    await answerConfirm(false, () => dialog.getByRole('button', { name: 'Close' }).click())
    await answerConfirm(false, () => page.mouse.click(5, 5))
    await answerConfirm(false, () => dialog.getByRole('button', { name: 'Duplicate' }).click())
    await expect(dialog).toBeVisible()
    await expect(title).toHaveValue('Typed, not saved')
    await expect(page.getByRole('region', { name: 'To do' }).getByRole('button', { name: /Stays put/ })).toHaveCount(1)

    // Typed back to what it was: nothing to lose.
    await title.fill('Stays put')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // Accepting discards the edit.
    await card.click()
    await title.fill('Thrown away')
    await answerConfirm(true, () => page.keyboard.press('Escape'))
    await expect(dialog).toBeHidden()
    await card.click()
    await expect(title).toHaveValue('Stays put')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()
  })

  test('searches and creates tasks from the command palette', async () => {
    const palette = page.getByRole('dialog', { name: 'Command palette' })

    // Full-text hit on a task opens it on its project board.
    await page.goto(`${baseURL}/notes`)
    // A key press before hydration finds no shortcut listener yet; press again only while still closed.
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press('ControlOrMeta+k')
      await expect(palette).toBeVisible({ timeout: 1000 })
    }).toPass()
    await palette.getByRole('combobox').fill('shi')
    await palette.getByRole('option', { name: /Ship it/ }).click()
    await expect(page.getByRole('heading', { name: projectName })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Edit task' }).getByLabel('Title')).toHaveValue('Ship it')
    await page.getByRole('dialog', { name: 'Edit task' }).getByRole('button', { name: 'Close' }).click()

    // Quick action: "new task in <project>", then type the title.
    await page.getByRole('button', { name: /Search…/ }).click()
    await palette.getByRole('combobox').fill(`new task in ${projectName}`)
    await palette.getByRole('option', { name: `New task in ${projectName}`, exact: true }).click()
    await palette.getByRole('combobox').fill('Added from palette')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Edit task' }).getByLabel('Title')).toHaveValue('Added from palette')
    await page.getByRole('dialog', { name: 'Edit task' }).getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('region', { name: 'To do' }).getByText('Added from palette')).toBeVisible()
  })

  test('marks a task blocked by a task in another project', async () => {
    const payload = await getPayload({ config })
    const owner = (await payload.find({ collection: 'users', where: { email: { equals: testUser.email } } })).docs[0]
    const other = await payload.create({
      collection: 'projects',
      data: { name: `E2E Backend ${Date.now()}`, color: 'violet', status: 'active', owner: owner.id },
    })
    await payload.create({
      collection: 'tasks',
      data: { title: 'Backend endpoint', project: other.id, status: 'todo', priority: 'medium', position: 1024, owner: owner.id },
      user: owner,
    })

    const card = page.getByRole('region', { name: 'To do' }).getByRole('button', { name: /Ship it/ })
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    await dialog.getByRole('combobox', { name: 'Add a task this one waits on…' }).fill('backend endp')
    await dialog.getByRole('option', { name: /Backend endpoint/ }).click()

    const blockedBy = dialog.getByRole('region', { name: 'Blocked by' })
    await expect(blockedBy.getByRole('link', { name: /Backend endpoint · E2E Backend/ })).toBeVisible()
    await expect(card.getByText('Blocked')).toBeVisible()
    await page.screenshot({ path: 'test-results/task-dependencies.png' })

    await blockedBy.getByRole('button', { name: 'Remove "Backend endpoint" from blocked by' }).click()
    await expect(blockedBy.getByText('Nothing. Add tasks that must be done first.')).toBeVisible()
    await expect(card.getByText('Blocked')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()
  })

  test('opens the task itself from the dashboard and from a note', async () => {
    const { payload, project } = await openOwnBoard('Task links')
    const owner = (await payload.find({ collection: 'users', where: { email: { equals: testUser.email } } })).docs[0]
    const day = 24 * 60 * 60 * 1000
    const createTask = (title: string, data: { status: 'todo' | 'in_progress' | 'review' | 'done'; dueDate?: string; completedAt?: string }) =>
      payload.create({
        collection: 'tasks',
        data: { title, project: project.id, priority: 'medium', position: 2048, owner: owner.id, ...data },
        user: owner,
      })
    const iso = (offset: number) => new Date(Date.now() + offset).toISOString()
    const open = await createTask('Link overdue', { status: 'todo', dueDate: iso(-3 * day) })
    await createTask('Link due soon', { status: 'todo', dueDate: iso(3 * day) })
    await createTask('Link in progress', { status: 'in_progress' })
    await createTask('Link in review', { status: 'review' })
    const oldDone = await createTask('Link old done', { status: 'done', completedAt: iso(-90 * day) })
    // Enough newer done tasks to push the old one past the board's limit (BOARD_DONE_LIMIT).
    for (let i = 0; i < 50; i++) await createTask(`Newer done ${i}`, { status: 'done', completedAt: iso(-day) })
    const note = await payload.create({
      collection: 'notes',
      data: { title: `Task links ${Date.now()}`, tasks: [open.id, oldDone.id], owner: owner.id },
      user: owner,
    })

    const dialog = page.getByRole('dialog', { name: 'Edit task' })
    /** Follows the link on `from` and expects that task's dialog on its board. */
    const expectOpens = async (from: string, title: string) => {
      await page.goto(`${baseURL}${from}`)
      await page.getByRole('main').getByRole('link', { name: title }).click()
      await expect(dialog.getByLabel('Title')).toHaveValue(title)
      expect(new URL(page.url()).pathname).toBe(`/projects/${project.id}`)
    }
    for (const title of ['Link overdue', 'Link due soon', 'Link in progress', 'Link in review']) {
      await expectOpens('/', title)
    }
    await expectOpens(`/notes/${note.id}`, 'Link overdue')

    // The plain board leaves the old done task out; its link loads it.
    await page.goto(`${baseURL}/projects/${project.id}`)
    await expect(page.getByRole('region', { name: 'Done' }).getByText('Newer done 0', { exact: true })).toBeVisible()
    await expect(page.getByText('Link old done')).toHaveCount(0)
    await expectOpens(`/notes/${note.id}`, 'Link old done')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()
  })

  test('shows every task in progress on the dashboard, with the real count', async () => {
    const { payload, project } = await openOwnBoard('Many in progress')
    const owner = (await payload.find({ collection: 'users', where: { email: { equals: testUser.email } } })).docs[0]
    for (let i = 1; i <= 12; i++) {
      await payload.create({
        collection: 'tasks',
        data: { title: `Busy ${i}`, project: project.id, status: 'in_progress', priority: 'medium', position: i * 1024, owner: owner.id },
        user: owner,
      })
    }
    // Other tests may have tasks in progress too.
    const { totalDocs } = await payload.count({
      collection: 'tasks',
      where: { 'owner.email': { equals: testUser.email }, status: { equals: 'in_progress' }, 'project.status': { equals: 'active' } },
    })
    expect(totalDocs).toBeGreaterThanOrEqual(12)

    await page.goto(baseURL)
    const sectionHeader = page.locator('header', { has: page.getByRole('heading', { name: 'In progress', exact: true }) })
    await expect(sectionHeader).toHaveText(`In progress${totalDocs}`)
    await expect(page.getByRole('main').getByRole('link', { name: /^Busy \d+/ })).toHaveCount(12)
  })

  test.describe('mobile navigation drawer', () => {
    const drawer = () => page.getByRole('complementary')
    const openButton = () => page.getByRole('button', { name: 'Open navigation' })
    const closeButton = () => page.getByRole('button', { name: 'Close navigation' })
    /** Presses Tab `times` times and reports, for each stop, whether focus was in the drawer or in the page. */
    const tabStops = async (times: number) => {
      const stops: string[] = []
      for (let i = 0; i < times; i++) {
        await page.keyboard.press('Tab')
        stops.push(
          await page.evaluate(() => {
            const active = document.activeElement
            // `nextjs-portal` is the dev tools button of `next dev`.
            if (!active || active === document.body || active.localName === 'nextjs-portal') return 'none'
            return active.closest('aside') ? 'drawer' : 'page'
          }),
        )
      }
      return stops
    }

    test.beforeEach(async () => {
      await page.setViewportSize({ width: 390, height: 664 })
      await page.goto(baseURL)
      await expect(openButton()).toBeVisible()
    })

    test.afterAll(async () => {
      await page.setViewportSize({ width: 1280, height: 720 })
    })

    test('is out of the tab order while closed', async () => {
      await expect(drawer()).toBeHidden()
      const stops = await tabStops(12)
      expect(stops).toContain('page')
      expect(stops).not.toContain('drawer')
    })

    test('takes focus, keeps it, and closes on Esc', async () => {
      await openButton().click()
      await expect(closeButton()).toBeFocused()
      const stops = await tabStops(25)
      expect(stops).toContain('drawer')
      expect(stops).not.toContain('page')

      await page.keyboard.press('Escape')
      await expect(drawer()).toBeHidden()
      await expect(openButton()).toBeFocused()
    })

    test('Esc closes what is open on top of the drawer first', async () => {
      await openButton().click()
      await drawer().getByRole('button', { name: /^Search/ }).click()
      const palette = page.getByRole('dialog', { name: 'Command palette' })
      await expect(palette).toBeVisible()

      await page.keyboard.press('Escape')
      await expect(palette).toBeHidden()
      await expect(closeButton()).toBeVisible()

      await drawer().getByRole('combobox', { name: 'Select a theme' }).click()
      await expect(page.getByRole('listbox')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox')).toBeHidden()
      await expect(closeButton()).toBeVisible()

      await page.keyboard.press('Escape')
      await expect(drawer()).toBeHidden()
    })

    test('closes after following a link, and the page is usable again', async () => {
      await openButton().click()
      await drawer().getByRole('link', { name: 'Projects', exact: true }).click()
      await expect(page).toHaveURL(`${baseURL}/projects`)
      await expect(drawer()).toBeHidden()
      await page.getByRole('button', { name: 'New project' }).click()
      await page.getByLabel('Name').fill('Usable')
      await expect(page.getByLabel('Name')).toHaveValue('Usable')
    })

    test('growing to the desktop layout keeps the sidebar and frees the page', async () => {
      await openButton().click()
      await expect(page.locator('main')).toHaveAttribute('inert')
      await page.setViewportSize({ width: 1280, height: 720 })
      await expect(page.locator('main')).not.toHaveAttribute('inert')
      await expect(drawer().getByRole('link', { name: 'Projects', exact: true })).toBeVisible()
      expect(await tabStops(1)).not.toEqual(['none'])
    })
  })

  test('long text in a note wraps instead of widening the page', async () => {
    const long = 'verylongsegment'.repeat(10)
    const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    await page.goto(`${baseURL}/notes/new`)
    await page.getByLabel('Title').fill(`Long text ${Date.now()}`)
    await page.getByLabel('Content').fill(
      [
        `Link: https://example.com/${long}`,
        `## ${long}`,
        `- ${long}`,
        'Run `pnpm exec something --with-a-long-option value --another-long-option value --third` now',
        `[[${long}]]`,
        `| A | B |\n| --- | --- |\n| ${long} | \`some inline code\` |`,
      ].join('\n\n'),
    )
    await page.getByRole('tab', { name: 'Preview' }).click()
    await expect(page.getByRole('paragraph').filter({ hasText: 'Link: https://example.com' })).toBeVisible()
    try {
      await page.setViewportSize({ width: 390, height: 664 })
      expect(await pageOverflow()).toBe(0)

      await page.getByRole('button', { name: 'Create note' }).click()
      const article = page.getByRole('article')
      await expect(article.getByText('Link: https://example.com')).toBeVisible()
      await expect(page.getByRole('complementary').getByRole('link', { name: `${long} (new)` })).toBeVisible()
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 720 })
        expect(await pageOverflow()).toBe(0)
      }
      // A table keeps its words whole and scrolls in its own box.
      const scroller = article.getByRole('table').locator('..')
      expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 })
    }
  })

  test('shows and removes note links to an archived project and its task', async () => {
    const { payload, project } = await openOwnBoard('Shelved')
    // Other tests leave "Stays put" tasks in active projects, which the editor lists too.
    const taskTitle = 'Shelved task'
    const owner = (await payload.find({ collection: 'users', where: { email: { equals: testUser.email } } })).docs[0]
    const task = await payload.create({
      collection: 'tasks',
      data: { title: taskTitle, project: project.id, status: 'todo', priority: 'medium', position: 2048, owner: owner.id },
      user: owner,
    })
    await payload.update({ collection: 'projects', id: project.id, data: { status: 'archived' } })
    const projectBox = page.getByRole('checkbox', { name: `${project.name} (archived)` })
    const taskBox = page.getByRole('checkbox', { name: taskTitle })
    const linksPanel = page.getByRole('complementary').last()

    // Started from the archived project, the link is visible before saving.
    await page.goto(`${baseURL}/projects/${project.id}`)
    await page.getByRole('main').getByRole('link', { name: 'New', exact: true }).click()
    await expect(projectBox).toBeChecked()

    await page.goto(`${baseURL}/notes/new?projectId=${project.id}&taskId=${task.id}`)
    await expect(taskBox).toBeChecked()
    await page.getByLabel('Title').fill(`Shelved note ${Date.now()}`)
    await page.getByRole('button', { name: 'Create note' }).click()
    await expect(linksPanel.getByRole('link', { name: project.name })).toBeVisible()
    await expect(linksPanel.getByRole('link', { name: taskTitle })).toBeVisible()

    await page.getByRole('link', { name: 'Edit', exact: true }).click()
    await expect(projectBox).toBeChecked()
    await projectBox.uncheck()
    await taskBox.uncheck()
    await page.getByRole('button', { name: 'Save note' }).click()
    await expect(page.getByRole('heading', { name: /^Shelved note/ })).toBeVisible()
    await expect(linksPanel.getByRole('heading', { name: 'Links', exact: true })).toBeVisible()
    await expect(linksPanel.getByRole('link', { name: project.name })).toHaveCount(0)
    await expect(linksPanel.getByRole('link', { name: taskTitle })).toHaveCount(0)
  })

  test('writes notes linked with [[wiki links]]', async () => {
    await page.goto(`${baseURL}/notes/new`)
    await page.getByLabel('Title').fill(noteTitle)
    await page.getByLabel('Content').fill(`## Plan\n\nTerms live in [[${linkedTitle}]].`)
    await page.getByLabel('Tags').fill('Planning')
    await page.getByLabel(projectName).check()
    await page.getByRole('button', { name: 'Create note' }).click()

    await expect(page.getByRole('heading', { name: noteTitle })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible()
    await expect(page.getByRole('link', { name: '#planning' })).toBeVisible()

    // The link target does not exist yet: following it prefills a new note.
    await page.getByRole('article').getByRole('link', { name: linkedTitle }).click()
    await expect(page.getByLabel('Title')).toHaveValue(linkedTitle)
    await page.getByRole('button', { name: 'Create note' }).click()

    await expect(page.getByRole('heading', { name: linkedTitle })).toBeVisible()
    await expect(page.getByRole('link', { name: noteTitle })).toBeVisible() // backlink
  })
})
