import { test, expect, type Dialog, type Locator, type Page } from '@playwright/test'

import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'

test.describe.configure({ mode: 'serial' })

test.describe('Note editor', () => {
  let page: Page
  let editor: Locator
  const stamp = Date.now()
  const targetTitle = `Launch plan ${stamp}`

  /** The document: one line per row, without the placeholder. */
  const text = () =>
    editor.evaluate((el) =>
      [...el.querySelectorAll('.cm-line')]
        .map((line) => [...line.childNodes].filter((n) => !(n instanceof HTMLElement && n.classList.contains('cm-placeholder'))).map((n) => n.textContent).join(''))
        .join('\n'),
    )

  const newNote = async (title: string) => {
    await page.goto(`${baseURL}/notes/new`)
    await page.getByLabel('Title').fill(title)
    editor = page.getByRole('textbox', { name: 'Content' })
    await editor.click()
  }

  const save = async (name = 'Create note') => {
    await page.getByRole('button', { name }).click()
    await expect(page.getByRole('article')).toBeVisible()
  }

  const signIn = async (tab: Page) => {
    await tab.goto(`${baseURL}/login`)
    await tab.getByLabel('Email').fill(testUser.email)
    await tab.getByLabel('Password').fill(testUser.password)
    await tab.getByRole('button', { name: 'Sign in' }).click()
    await expect(tab.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  }

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    page = await (await browser.newContext()).newPage()
    await signIn(page)
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  test('is a labelled text editor with a placeholder and syntax colouring', async () => {
    await newNote(`Look ${stamp}`)
    await expect(editor).toBeVisible()
    await expect(page.locator('.cm-placeholder')).toContainText('Markdown supported')

    await page.keyboard.type('# Heading')
    await expect(page.locator('.cm-line').first()).toContainText('# Heading')
    // The heading is styled by the markdown language, not left as plain text.
    const weight = await page.locator('.cm-line span').filter({ hasText: 'Heading' }).first().evaluate((el) => getComputedStyle(el).fontWeight)
    expect(Number(weight)).toBeGreaterThanOrEqual(600)
  })

  test('continues lists and quotes on Enter and ends them on a second Enter', async () => {
    await newNote(`Lists ${stamp}`)
    await page.keyboard.type('- one\ntwo\n\nthree\n1. first\nsecond\n\n- [ ] todo\nmore\n\n> quoted\nstill')
    expect(await text()).toBe('- one\n- two\nthree\n1. first\n2. second\n- [ ] todo\n- [ ] more\n> quoted\n> still')

    await save()
    await expect(page.getByRole('article').getByRole('listitem')).toHaveCount(6) // "three" is a paragraph
    await expect(page.getByRole('article').locator('blockquote')).toContainText('quoted')
  })

  test('Tab nests a list item and Shift+Tab brings it back', async () => {
    await newNote(`Nesting ${stamp}`)
    await page.keyboard.type('- parent\nchild')
    await page.keyboard.press('Tab')
    expect(await text()).toBe('- parent\n    - child')
    await page.keyboard.press('Shift+Tab')
    expect(await text()).toBe('- parent\n- child')
    await page.keyboard.press('Tab')
    await save()
    await expect(page.getByRole('article').locator('ul ul > li')).toHaveText('child')
  })

  test('Tab outside a list moves focus on instead of trapping the keyboard', async () => {
    await newNote(`Focus ${stamp}`)
    await page.keyboard.type('just a paragraph')
    await page.keyboard.press('Tab')
    expect(await text()).toBe('just a paragraph')
    await expect(page.getByLabel('Tags')).toBeFocused()
  })

  test('formats with Ctrl+B, Ctrl+I and Ctrl+E, and toggles them off', async () => {
    await newNote(`Format ${stamp}`)
    await page.keyboard.type('bold')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Control+b')
    expect(await text()).toBe('**bold**')
    await page.keyboard.press('Control+b')
    expect(await text()).toBe('bold')

    await page.keyboard.press('Control+b')
    await page.keyboard.press('End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+i')
    await page.keyboard.type('slanted')
    await page.keyboard.press('End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+e')
    await page.keyboard.type('code')
    expect(await text()).toBe('**bold** _slanted_ `code`')

    await save()
    const article = page.getByRole('article')
    await expect(article.locator('strong')).toHaveText('bold')
    await expect(article.locator('em')).toHaveText('slanted')
    await expect(article.locator('code')).toHaveText('code')
  })

  test('undoes and redoes typing, and keeps text and history across the Preview tab', async () => {
    await newNote(`History ${stamp}`)
    await page.keyboard.type('first line')
    await page.getByRole('tab', { name: 'preview' }).click()
    await expect(page.getByRole('paragraph').filter({ hasText: 'first line' })).toBeVisible()
    await expect(editor).toBeHidden()

    await page.getByRole('tab', { name: 'write' }).click()
    await expect(editor).toBeVisible()
    expect(await text()).toBe('first line')
    await editor.click()
    await page.keyboard.press('Control+z')
    expect(await text()).toBe('')
    await page.keyboard.press('Control+Shift+z')
    expect(await text()).toBe('first line')
  })

  test('closes brackets and backticks as they are typed', async () => {
    await newNote(`Brackets ${stamp}`)
    await page.keyboard.type('a (b) [c] `d`')
    expect(await text()).toBe('a (b) [c] `d`') // typing the closer steps over the inserted one
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('(')
    expect(await text()).toBe('()')
  })

  test('saves with Ctrl+Enter, and the saved note reopens in the editor', async () => {
    await newNote(targetTitle)
    await page.keyboard.type('## Goals\n\nShip the editor.')
    await page.keyboard.press('Control+Enter')
    await expect(page.getByRole('heading', { name: targetTitle })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Goals' })).toBeVisible()

    await page.getByRole('link', { name: 'Edit' }).click()
    editor = page.getByRole('textbox', { name: 'Content' })
    await expect(editor).toBeVisible()
    expect(await text()).toBe('## Goals\n\nShip the editor.')
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' Done.')
    await save('Save note')
    await expect(page.getByText('Ship the editor. Done.')).toBeVisible()
  })

  test('suggests existing note titles after [[ and completes the link', async () => {
    await newNote(`Linker ${stamp}`)
    await page.keyboard.type('See [[launch pl')
    const option = page.getByRole('option', { name: targetTitle })
    await expect(option).toBeVisible()
    expect(await text()).toBe('See [[launch pl]]') // closing brackets were added while typing

    // CodeMirror ignores Enter for 75 ms after a popup opens, so a stray keystroke never accepts it.
    await page.waitForTimeout(150)
    await page.keyboard.press('Enter') // accepts the suggestion; no newline
    expect(await text()).toBe(`See [[${targetTitle}]]`)
    await page.keyboard.type(' for details')
    await expect(page.locator('.cm-wikilink')).toHaveText(`[[${targetTitle}]]`)

    await save()
    await expect(page.getByRole('article').getByRole('link', { name: targetTitle })).toBeVisible()
  })

  test('shows no suggestion popup for titles that do not exist, and Escape dismisses it', async () => {
    await newNote(`Quiet ${stamp}`)
    await page.keyboard.type('[[zzzqqq')
    await page.waitForTimeout(600) // longer than the lookup debounce
    await expect(page.getByRole('option')).toHaveCount(0)

    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('[[launch pl')
    await expect(page.getByRole('option', { name: targetTitle })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('option')).toHaveCount(0)
    expect(await text()).toBe('[[launch pl]]')
  })

  test('keeps the title, tags and body when its save never reaches the server', async () => {
    await newNote(`Offline ${stamp}`)
    await page.keyboard.type('Written while offline')
    await page.getByLabel('Tags').fill('draft, offline')
    await page.route(
      '**/notes/new',
      (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.fallback()),
      { times: 1 },
    )
    await page.getByRole('button', { name: 'Create note' }).click()

    await expect(page.locator('form').getByRole('alert')).toContainText('reach the server')
    await expect(page.getByLabel('Title')).toHaveValue(`Offline ${stamp}`)
    await expect(page.getByLabel('Tags')).toHaveValue('draft, offline')
    expect(await text()).toBe('Written while offline')

    // Saving again (now online) creates the note with everything that was typed.
    await save()
    await expect(page.getByRole('heading', { name: `Offline ${stamp}` })).toBeVisible()
    await expect(page.getByRole('article')).toContainText('Written while offline')
    await expect(page.getByRole('link', { name: '#offline' })).toBeVisible()
  })

  test('keeps the draft when the session has expired, and saves it after signing in again in another tab', async () => {
    const title = `Expired ${stamp}`
    await newNote(title)
    await page.keyboard.type('Written before the session ended')
    await page.getByLabel('Tags').fill('expired')
    await page.context().clearCookies()

    await page.getByRole('tab', { name: 'preview' }).click()
    await expect(page.getByText('Your session has expired')).toBeVisible()
    await page.getByRole('tab', { name: 'write' }).click()
    await page.getByRole('button', { name: 'Create note' }).click()
    await expect(page.locator('form').getByRole('alert')).toContainText('Your session has expired')
    await expect(page).toHaveURL(`${baseURL}/notes/new`)
    await expect(page.getByLabel('Title')).toHaveValue(title)
    await expect(page.getByLabel('Tags')).toHaveValue('expired')
    expect(await text()).toBe('Written before the session ended')

    const other = await page.context().newPage()
    await signIn(other)
    await other.close()
    await save()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expect(page.getByRole('article')).toContainText('Written before the session ended')
    await expect(page.getByRole('link', { name: '#expired' })).toBeVisible()
  })

  test.describe('asks before unsaved changes are lost', () => {
    /** Runs `leave`, which must open exactly one dialog, and answers it. Returns its type. */
    const answer = async (accept: boolean, leave: () => Promise<unknown>) => {
      const types: string[] = []
      const onDialog = async (dialog: Dialog) => {
        types.push(dialog.type())
        await (accept ? dialog.accept() : dialog.dismiss())
      }
      page.on('dialog', onDialog)
      try {
        await leave()
        await expect.poll(() => types.length).toBeGreaterThan(0)
        await page.waitForTimeout(300) // a second prompt would show up right after
      } finally {
        page.off('dialog', onDialog)
      }
      expect(types).toHaveLength(1)
      return types[0]
    }

    /** Runs `leave`, which must not open a dialog. */
    const withoutPrompt = async (leave: () => Promise<unknown>) => {
      const messages: string[] = []
      const onDialog = async (dialog: Dialog) => {
        messages.push(dialog.message())
        await dialog.accept()
      }
      page.on('dialog', onDialog)
      try {
        await leave()
      } finally {
        page.off('dialog', onDialog)
      }
      expect(messages).toEqual([])
    }

    const dashboardLink = () => page.getByRole('navigation').getByRole('link', { name: 'Dashboard' })
    const dashboard = () => page.getByRole('heading', { name: 'Dashboard' })

    /** Notes list -> New note, by links, so Back stays inside the app. */
    const draftFromNotes = async (title: string) => {
      await page.goto(`${baseURL}/notes`)
      await page.getByRole('main').getByRole('link', { name: 'New note' }).first().click()
      await expect(page).toHaveURL(`${baseURL}/notes/new`)
      await page.getByLabel('Title').fill(title)
      editor = page.getByRole('textbox', { name: 'Content' })
      await editor.click()
      await page.keyboard.type('A long draft')
    }

    const expectDraft = async (title: string) => {
      await expect(page).toHaveURL(`${baseURL}/notes/new`)
      await expect(page.getByLabel('Title')).toHaveValue(title)
      expect(await text()).toBe('A long draft')
    }

    test('sidebar link: stay keeps the draft, leave goes on', async () => {
      const title = `Guard link ${stamp}`
      await draftFromNotes(title)
      expect(await answer(false, () => dashboardLink().click())).toBe('confirm')
      await expectDraft(title)
      expect(await answer(true, () => dashboardLink().click())).toBe('confirm')
      await expect(dashboard()).toBeVisible()
    })

    test('link that loads a full page asks only once', async () => {
      await draftFromNotes(`Guard admin ${stamp}`)
      expect(await answer(true, () => page.getByRole('link', { name: 'Admin panel' }).click())).toBe('confirm')
      await expect(page).toHaveURL(/\/admin/, { timeout: 20_000 }) // the dev server may still have to compile it
    })

    test('command palette', async () => {
      const title = `Guard palette ${stamp}`
      await draftFromNotes(title)
      const goToProjects = async () => {
        await page.keyboard.press('Control+k')
        await page.getByRole('option', { name: 'Projects', exact: true }).click()
      }
      expect(await answer(false, goToProjects)).toBe('confirm')
      await expectDraft(title)
      expect(await answer(true, goToProjects)).toBe('confirm')
      await expect(page).toHaveURL(`${baseURL}/projects`)
    })

    test('command palette: another new note replaces the draft only after asking', async () => {
      const title = `Guard replace ${stamp}`
      const other = `Other ${stamp}`
      await draftFromNotes(title)
      const createOther = async () => {
        await page.keyboard.press('Control+k')
        await page.getByPlaceholder('Search projects, tasks and notes').fill(other)
        await page.getByRole('option', { name: `Create note “${other}”` }).click()
      }
      expect(await answer(false, createOther)).toBe('confirm')
      await expectDraft(title)
      expect(await answer(true, createOther)).toBe('confirm')
      await expect(page.getByLabel('Title')).toHaveValue(other)
      expect(await text()).toBe('')

      // The new editor is guarded on its own: clean now, and "stay" returns to its own URL.
      await editor.click()
      await page.keyboard.type('Second draft')
      expect(await answer(false, () => page.evaluate(() => window.history.go(-2)))).toBe('confirm')
      await expect(page).toHaveURL(`${baseURL}/notes/new?title=${encodeURIComponent(other)}`)
      expect(await text()).toBe('Second draft')
    })

    test('browser Back and Forward, more than once', async () => {
      const title = `Guard back ${stamp}`
      await draftFromNotes(title)
      const back = () => page.evaluate(() => window.history.back())
      expect(await answer(false, back)).toBe('confirm')
      await expectDraft(title)
      expect(await answer(false, back)).toBe('confirm')
      await expectDraft(title)
      expect(await answer(true, back)).toBe('confirm')
      await expect(page).toHaveURL(`${baseURL}/notes`)
      await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible()

      // The entry behind the editor survived "stay": Forward returns to it, now without a draft.
      await withoutPrompt(() => page.goForward())
      await expect(page).toHaveURL(`${baseURL}/notes/new`)
    })

    test('reload', async () => {
      const title = `Guard reload ${stamp}`
      await draftFromNotes(title)
      expect(await answer(false, () => page.evaluate(() => window.location.reload()))).toBe('beforeunload')
      await expectDraft(title)
    })

    test('sign out: stay keeps the draft and the session', async () => {
      const title = `Guard sign out ${stamp}`
      await draftFromNotes(title)
      expect(await answer(false, () => page.getByRole('button', { name: 'Sign out' }).click())).toBe('confirm')
      await expectDraft(title)
      await withoutPrompt(() => save())
    })

    test('does not ask when nothing changed, was undone, or was saved', async () => {
      await page.goto(`${baseURL}/notes/new?title=Prefilled`)
      await expect(page.getByLabel('Title')).toHaveValue('Prefilled')
      await expect(page.getByRole('textbox', { name: 'Content' })).toBeVisible()
      await withoutPrompt(async () => {
        await dashboardLink().click()
        await expect(dashboard()).toBeVisible()
      })

      const title = `Guard saved ${stamp}`
      await draftFromNotes(title)
      await withoutPrompt(async () => {
        await save()
        await page.getByRole('link', { name: 'Edit' }).click()
        await expect(page.getByRole('textbox', { name: 'Content' })).toBeVisible()
        await page.getByLabel('Tags').fill('temporary')
        await page.getByLabel('Tags').fill('')
        await dashboardLink().click()
        await expect(dashboard()).toBeVisible()
      })
    })

    test('editing an existing note: a changed tag is enough to ask', async () => {
      await newNote(`Guard edit ${stamp}`)
      await save()
      await page.getByRole('link', { name: 'Edit' }).click()
      await expect(page).toHaveURL(/\/edit$/)
      await page.getByLabel('Tags').fill('changed')
      expect(await answer(false, () => dashboardLink().click())).toBe('confirm')
      await expect(page.getByLabel('Tags')).toHaveValue('changed')
      await withoutPrompt(() => save('Save note'))
      await expect(page.getByRole('link', { name: '#changed' })).toBeVisible()
    })
  })
})
