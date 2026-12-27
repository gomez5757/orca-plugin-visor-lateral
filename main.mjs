// Orca v2 trusted-worker entrypoint for Sidebar File Viewer (Experimental).
// Opt-in only: never touches Orca files while `enabled` is false (default).
import { applyPatch, inspectStatus, revertPatch } from './patcher.mjs'

const PLUGIN_TITLE = 'Sidebar File Viewer'
const STORAGE_KEY = 'lastOperation'

function reloadShortcut() {
  return process.platform === 'darwin' ? 'Cmd+R' : 'Ctrl+R'
}

let activeDisposables = []

export function deactivate() {
  for (const d of activeDisposables) {
    try {
      d?.dispose?.()
    } catch {
      // Ignore disposal errors during shutdown.
    }
  }
  activeDisposables = []
}

export default async function activate(orca) {
  deactivate()
  const disposables = activeDisposables
  let busy = false
  let lastEnabled = false

  async function notify(body) {
    try {
      if (orca.host?.has?.('notifications.show')) {
        await orca.host.call('notifications.show', { title: PLUGIN_TITLE, body })
      }
    } catch (error) {
      orca.log(`notification failed: ${error?.message ?? error}`)
    }
  }

  async function saveRecord(record) {
    try {
      await orca.storage?.set(STORAGE_KEY, {
        ...record,
        at: new Date().toISOString(),
      })
    } catch (error) {
      orca.log(`storage write failed: ${error?.message ?? error}`)
    }
  }

  async function readEnabled() {
    try {
      const settings = await orca.settings?.get()
      return Boolean(settings?.enabled)
    } catch (error) {
      orca.log(`settings read failed: ${error?.message ?? error}`)
      return false
    }
  }

  async function runExclusive(label, task) {
    if (busy) {
      const message = `Another operation is already running; skipping ${label}.`
      orca.log(message)
      return message
    }
    busy = true
    try {
      return await task()
    } finally {
      busy = false
    }
  }

  async function handleApply(source) {
    return runExclusive('apply', async () => {
      try {
        const result = applyPatch()
        await saveRecord({ action: 'apply', source, ok: true, state: result.state, changed: result.changed })
        const message = result.needsReload
          ? `${result.message} Reload Orca (${reloadShortcut()}) to activate the change.`
          : result.message
        orca.log(`[apply:${source}] ${message}`)
        if (result.needsReload || source === 'command') {
          await notify(message)
        }
        return message
      } catch (error) {
        const message = `Patch aborted (${error?.code ?? 'error'}): ${error?.message ?? error}`
        await saveRecord({ action: 'apply', source, ok: false, code: error?.code ?? 'error', error: message })
        orca.log(`[apply:${source}] ${message}`)
        await notify(message)
        return message
      }
    })
  }

  async function handleRevert(source) {
    return runExclusive('revert', async () => {
      try {
        const result = revertPatch()
        await saveRecord({ action: 'revert', source, ok: true, state: result.state, changed: result.changed })
        const message = result.needsReload
          ? `${result.message} Reload Orca (${reloadShortcut()}) to finish reverting.`
          : result.message
        orca.log(`[revert:${source}] ${message}`)
        if (result.needsReload || source === 'command') {
          await notify(message)
        }
        return message
      } catch (error) {
        const message = `Revert aborted (${error?.code ?? 'error'}): ${error?.message ?? error}`
        await saveRecord({ action: 'revert', source, ok: false, code: error?.code ?? 'error', error: message })
        orca.log(`[revert:${source}] ${message}`)
        await notify(message)
        return message
      }
    })
  }

  async function handleStatus() {
    const status = inspectStatus()
    const lines = [
      `State: ${status.state}`,
      status.message,
      `Assets: ${status.assetsDir}`,
      `Backups: ${status.backupDir} (${status.hasBackup ? 'present' : 'none'})`,
      `Setting enabled: ${lastEnabled}`,
    ]
    const message = lines.join('\n')
    orca.log(`[status] ${status.state} - ${status.message}`)
    return message
  }

  disposables.push(orca.commands.register('apply', () => handleApply('command')))
  disposables.push(orca.commands.register('revert', () => handleRevert('command')))
  disposables.push(orca.commands.register('status', () => handleStatus()))

  lastEnabled = await readEnabled()

  if (orca.settings?.onDidChange) {
    const sub = orca.settings.onDidChange(async () => {
      const nextEnabled = await readEnabled()
      if (nextEnabled === lastEnabled) return
      lastEnabled = nextEnabled
      if (nextEnabled) {
        await handleApply('settings')
      } else {
        await handleRevert('settings')
      }
    })
    if (sub) disposables.push(sub)
  }

  // Never touch Orca files while `enabled` is false (default).
  if (!lastEnabled) {
    const status = inspectStatus()
    orca.log(`Inactive (enabled=false). Current status: ${status.state}.`)
    return
  }

  const current = inspectStatus()
  if (current.state === 'unpatched-compatible') {
    await handleApply('startup')
  } else {
    orca.log(`Startup check (enabled=true): ${current.state} - ${current.message}`)
  }
}
