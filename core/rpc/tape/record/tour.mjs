// Every place the recorder visits, in order. A step that cannot be reached is reported, not skipped silently.
// Nothing here creates an agent chat, signs in, or presses a button that submits a form.
// Short enough that an unreachable place costs seconds, long enough for a loaded machine.
const pause = (page, ms = 3000) => page.waitForTimeout(ms)
const button = (page, name, exact = true) => page.getByRole('button', { name, exact }).first()
const click = async (page, name, exact) => {
  await button(page, name, exact).click()
  await pause(page)
}
const item = async (page, name) => {
  await page.getByRole('menuitem', { name }).first().click()
  await pause(page)
}
const escape = async (page) => {
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
  }
}
const home = async (page) => {
  await escape(page)
  const back = page.getByRole('button', { name: 'Back to app' })
  if (await back.isVisible()) await back.click()
  // The rail button toggles the sidebar, so press it only when the project list is not showing.
  if (!(await button(page, 'Project actions for shop').isVisible())) await click(page, 'Workspaces')
}
const workspace = async (page, name) => {
  await home(page)
  await page.getByText(name, { exact: true }).first().click()
  await pause(page, 4000)
}
const tree = (page, name) => page.getByText(name, { exact: true }).last()
const type = async (page, text) => {
  await page.locator('.xterm-helper-textarea:visible').first().focus()
  await page.keyboard.type(text, { delay: 30 })
  await page.keyboard.press('Enter')
  await pause(page, 2000)
}

export const SETTINGS_PAGES = [
  'General', 'Agents', 'AI Provider Accounts', 'Chat UI', 'Orchestration', 'Automations', 'MCP servers',
  'Remote Murcott Servers', 'Integrations', 'Artifacts', 'Input & Editing', 'Terminal', 'Git & review',
  'Appearance', 'Keyboard shortcuts', 'Privacy & security', 'Experimental', 'shop', 'Stats & Usage'
]

// Several settings entries share a name with a rail button, so only the settings sidebar column counts.
const settingsEntry = async (page, name) => {
  const matches = page.getByRole('button', { name, exact: false })
  for (let i = 0; i < (await matches.count()); i++) {
    const box = await matches.nth(i).boundingBox()
    if (box && box.x > 36 && box.x < 320) {
      await matches.nth(i).click()
      return
    }
  }
  throw new Error(`no settings entry named ${name}`)
}

export const steps = [
  ['start', async (page) => {
    const tip = button(page, 'Got it')
    if (await tip.isVisible()) await tip.click()
    const hidden = button(page, 'Expand hidden worktrees for shop')
    if (await hidden.isVisible()) {
      await hidden.click()
      await click(page, 'Show worktree')
    }
    await pause(page)
  }],
  ['workspace-main-terminal', async (page) => {
    await workspace(page, 'main')
    await type(page, 'ls')
    await type(page, 'git status --short')
    await type(page, 'git log --oneline')
  }],
  ['right-explorer', async (page) => {
    await click(page, 'Explorer (⌘⇧E)')
    await tree(page, 'src').click()
    await pause(page)
  }],
  ['tab-file-cart', async (page) => {
    await tree(page, 'cart.mjs').dblclick()
    await pause(page, 5000)
  }],
  ['tab-file-readme', async (page) => {
    await tree(page, 'README.md').dblclick()
    await pause(page, 5000)
  }],
  ['right-explorer-search', async (page) => {
    await click(page, 'Search files')
    await page.keyboard.type('sum')
    await page.keyboard.press('Enter')
    await pause(page)
  }],
  ['right-source-control', async (page) => {
    await home(page)
    await click(page, 'Source Control (⌘⇧G)')
  }],
  ['tab-diff', async (page) => {
    await page.getByText('cart.mjs', { exact: true }).last().click()
    await pause(page, 5000)
  }],
  ['tab-diff-all', async (page) => {
    await click(page, 'View all')
    await pause(page, 3000)
  }],
  ['right-agents', (page) => click(page, 'Agents')],
  ['right-checks', (page) => click(page, 'Checks')],
  ['right-ports', (page) => click(page, 'Ports (⌘⇧I)')],
  ['tab-new-menu', (page) => click(page, 'New tab')],
  ['tab-pane-actions', async (page) => {
    await escape(page)
    await click(page, 'Pane Actions')
  }],
  ['workspace-discount', async (page) => {
    await workspace(page, 'feature/discount')
    await click(page, 'Explorer (⌘⇧E)')
    await click(page, 'Source Control (⌘⇧G)')
  }],
  ['left-activity', async (page) => {
    await home(page)
    await click(page, 'Activity')
  }],
  ['left-tasks', (page) => click(page, 'Tasks')],
  ['left-automations', async (page) => {
    await home(page)
    await click(page, 'Automations')
  }],
  ['left-customize', async (page) => {
    await home(page)
    await click(page, 'Customize')
  }],
  ['workspace-board', async (page) => {
    await home(page)
    await click(page, 'Workspace board')
  }],
  ['new-bot', async (page) => {
    await home(page)
    await click(page, 'New bot')
  }],
  ['new-bot-group-folder-menu', async (page) => {
    await home(page)
    await click(page, 'New bot, group chat or folder')
  }],
  ['group-chat-dialog', async (page) => {
    const entry = page.getByRole('menuitem', { name: /group chat/i }).first()
    // Without any bot the entry is greyed out; say so instead of waiting for a click to time out.
    if ((await entry.getAttribute('aria-disabled')) === 'true') throw new Error('menu entry disabled: needs a bot')
    await entry.click()
    await pause(page)
  }],
  ['add-project-dialog', async (page) => {
    await home(page)
    await click(page, 'Add project')
  }],
  ['new-worktree-dialog', async (page) => {
    await home(page)
    await page.getByText('shop', { exact: true }).first().hover()
    await click(page, 'Create new worktree for shop')
  }],
  ['project-menu', async (page) => {
    await home(page)
    await page.getByText('shop', { exact: true }).first().hover()
    await click(page, 'Project actions for shop')
  }],
  ['workspace-options', async (page) => {
    await home(page)
    await click(page, 'Workspace options')
  }],
  ['search-palette', async (page) => {
    await home(page)
    await click(page, 'Search bots, workspaces, and browser tabs')
    await page.keyboard.type('sum')
    await pause(page)
  }],
  ['onboarding-checklist', async (page) => {
    await home(page)
    await click(page, 'Onboarding checklist', false)
  }],
  ['status-usage', async (page) => {
    await home(page)
    await click(page, 'Usage')
  }],
  ['status-resources', async (page) => {
    await home(page)
    await click(page, 'Resource Manager', false)
  }],
  ['status-ports', async (page) => {
    await home(page)
    await click(page, 'Ports, ', false)
  }],
  ['status-remote', async (page) => {
    await home(page)
    await click(page, 'Remote host connection status')
  }],
  ['status-updates', async (page) => {
    await home(page)
    // The indicator only exists when the host could look updates up; host.sh blocks outbound network.
    const indicator = button(page, ' update', false)
    if (!(await indicator.isVisible())) throw new Error('no update indicator: the host has no outbound network')
    await indicator.click()
    await pause(page)
  }],
  ['settings-open', async (page) => {
    await home(page)
    await click(page, 'Settings')
    await item(page, /^Settings/)
  }],
  ...SETTINGS_PAGES.map((name) => [
    `settings-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`,
    async (page) => {
      await settingsEntry(page, name)
      await pause(page)
    }
  ])
]
