// Orca v2 trusted-worker entrypoint for Sidebar File Viewer (Experimental).
// Opt-in only: never touches Orca files while `enabled` is false (default).
import { createTranslator } from './i18n.mjs'
import { applyPatch, inspectStatus, revertPatch } from './patcher.mjs'

const STORAGE_KEY = 'lastOperation'

function reloadShortcut() {
  return process.platform === 'darwin' ? 'Cmd+R' : 'Ctrl+R'
}

function formatAlreadyIntegrated(t, rawMessage = '') {
  const inMatch = rawMessage.match(/detected in (.+?)\. No patch needed\.$/)
  if (inMatch) return t('alreadyIntegratedIn', { where: inMatch[1] })

  const assetMatch = rawMessage.match(/detected \(([^)]+)\)\. No patch needed\.$/)
  if (assetMatch) return t('alreadyIntegratedAsset', { marker: assetMatch[1] })

  const clientMatch = rawMessage.match(/^Client bundle .*?\(([^)]+)\)\./)
  if (clientMatch) return t('alreadyIntegratedClient', { marker: clientMatch[1] })

  const sidebarMatch = rawMessage.match(/^RightSidebar bundle .*?\(([^)]+)\)\./)
  if (sidebarMatch) return t('alreadyIntegratedSidebar', { marker: sidebarMatch[1] })

  return t('alreadyIntegrated')
}

function extractPartialBundle(rawMessage = '', files = null) {
  const match = rawMessage.match(/patched \(([^)]+)\)/)
  if (match) return match[1]
  return files?.client ?? files?.sidebar ?? 'bundle'
}

function formatPatcherError(t, code, detail = '') {
  switch (code) {
    case 'missing_assets': {
      const assetsDir = detail.replace(/^Orca renderer assets directory not found:\s*/, '')
      return t('missingAssets', { assetsDir })
    }
    case 'partial_state':
      return t('statePartial', { bundle: extractPartialBundle(detail) })
    case 'already_integrated':
      return formatAlreadyIntegrated(t, detail)
    case 'already_patched':
      return t('errorAlreadyPatched')
    case 'unsupported_bundle':
      return t('errorUnsupportedBundle', { detail })
    case 'backup_mismatch':
      if (detail.includes('filenames do not match')) {
        return t('errorBackupMismatchFilenames')
      }
      if (detail.includes('backed-up originals or the patched hashes')) {
        return t('errorBackupMismatchHashes')
      }
      return t('errorBackupMismatch', { detail })
    case 'backup_missing': {
      const match = detail.match(/found in (.+?)\.?$/)
      return t('errorBackupMissing', { backupDir: match ? match[1] : detail })
    }
    case 'backup_corrupt':
      return t('errorBackupCorrupt', { detail })
    case 'ambiguous_bundle':
      return t('errorAmbiguousBundle', { detail })
    case 'write_verify_failed':
      return t('errorWriteVerifyFailed', { detail })
    case 'restore_verify_failed':
      return t('errorRestoreVerifyFailed')
    case 'syntax_error':
      return t('errorSyntaxError', { detail })
    case 'invalid_editor_file': {
      const name = detail.replace(/^Invalid EditorPanel bundle name:\s*/, '')
      return t('errorInvalidEditorFile', { detail: name })
    }
    default:
      return detail
  }
}

const STATE_CODE_KEYS = {
  patched: 'stateCodePatched',
  partial: 'stateCodePartial',
  'unpatched-compatible': 'stateCodeUnpatchedCompatible',
  unpatched: 'stateCodeUnpatched',
  'missing-assets': 'stateCodeMissingAssets',
  already_integrated: 'stateCodeAlreadyIntegrated',
  incompatible: 'stateCodeIncompatible',
}

function formatStatusState(t, state) {
  const key = STATE_CODE_KEYS[state]
  return key ? t(key) : String(state ?? '')
}

function formatStatusDetail(t, status) {
  switch (status.state) {
    case 'patched':
      return t('statePatched', {
        client: status.files?.client ?? 'client',
        sidebar: status.files?.sidebar ?? 'RightSidebar',
      })
    case 'partial':
      return t('statePartial', { bundle: extractPartialBundle(status.message, status.files) })
    case 'unpatched-compatible':
      return t('stateUnpatchedCompatible', {
        client: status.files?.client ?? 'client',
        sidebar: status.files?.sidebar ?? 'RightSidebar',
        editorPanel: status.files?.editorPanel ?? 'EditorPanel',
      })
    case 'missing-assets':
      return t('missingAssets', { assetsDir: status.assetsDir })
    case 'already_integrated':
      return formatAlreadyIntegrated(t, status.message)
    case 'incompatible':
      if (status.message?.startsWith('Multiple matching')) {
        return formatPatcherError(t, 'ambiguous_bundle', status.message)
      }
      return formatPatcherError(t, 'unsupported_bundle', status.message)
    default:
      return status.message
  }
}

function formatApplyDetail(t, result) {
  if (result.state === 'already_integrated') {
    return formatAlreadyIntegrated(t, result.message)
  }
  if (result.state === 'patched' && result.files) {
    return result.changed
      ? t('applySuccess', { client: result.files.client, sidebar: result.files.sidebar })
      : t('applyAlreadyPatched', { client: result.files.client, sidebar: result.files.sidebar })
  }
  return result.message
}

function formatRevertDetail(t, result) {
  if (result.changed && result.files) {
    return t('revertSuccess', { client: result.files.client, sidebar: result.files.sidebar })
  }
  return t('revertAlreadyRestored')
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
  let t = createTranslator('auto')

  async function notify(body) {
    try {
      if (orca.host?.has?.('notifications.show')) {
        await orca.host.call('notifications.show', { title: t('pluginTitle'), body })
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

  async function readSettings() {
    try {
      const settings = await orca.settings?.get()
      return {
        enabled: Boolean(settings?.enabled),
        language: typeof settings?.language === 'string' ? settings.language : 'auto',
      }
    } catch (error) {
      orca.log(`settings read failed: ${error?.message ?? error}`)
      return { enabled: false, language: 'auto' }
    }
  }

  async function refreshTranslator() {
    const settings = await readSettings()
    t = createTranslator(settings.language)
    return settings
  }

  async function runExclusive(actionKey, task) {
    if (busy) {
      const message = t('operationBusy', { action: t(actionKey) })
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
    await refreshTranslator()
    return runExclusive('actionApply', async () => {
      try {
        const result = applyPatch()
        await saveRecord({ action: 'apply', source, ok: true, state: result.state, changed: result.changed })
        const detail = formatApplyDetail(t, result)
        const message = result.needsReload
          ? `${detail} ${t('reloadToApply', { shortcut: reloadShortcut() })}`
          : detail
        orca.log(`[apply:${source}] ${message}`)
        if (result.needsReload || source === 'command') {
          await notify(message)
        }
        return message
      } catch (error) {
        const code = error?.code ?? 'error'
        const detail = formatPatcherError(t, code, String(error?.message ?? error))
        const message = t('patchAborted', { code, detail })
        await saveRecord({ action: 'apply', source, ok: false, code, error: message })
        orca.log(`[apply:${source}] ${message}`)
        await notify(message)
        return message
      }
    })
  }

  async function handleRevert(source) {
    await refreshTranslator()
    return runExclusive('actionRevert', async () => {
      try {
        const result = revertPatch()
        await saveRecord({ action: 'revert', source, ok: true, state: result.state, changed: result.changed })
        const detail = formatRevertDetail(t, result)
        const message = result.needsReload
          ? `${detail} ${t('reloadToRevert', { shortcut: reloadShortcut() })}`
          : detail
        orca.log(`[revert:${source}] ${message}`)
        if (result.needsReload || source === 'command') {
          await notify(message)
        }
        return message
      } catch (error) {
        const code = error?.code ?? 'error'
        const detail = formatPatcherError(t, code, String(error?.message ?? error))
        const message = t('revertAborted', { code, detail })
        await saveRecord({ action: 'revert', source, ok: false, code, error: message })
        orca.log(`[revert:${source}] ${message}`)
        await notify(message)
        return message
      }
    })
  }

  async function handleStatus() {
    await refreshTranslator()
    const status = inspectStatus()
    const detail = formatStatusDetail(t, status)
    const lines = [
      t('statusState', { state: formatStatusState(t, status.state) }),
      detail,
      t('statusAssets', { assetsDir: status.assetsDir }),
      t('statusBackups', {
        backupDir: status.backupDir,
        backupState: status.hasBackup ? t('backupPresent') : t('backupNone'),
      }),
      t('statusSettingEnabled', { enabled: lastEnabled ? t('boolTrue') : t('boolFalse') }),
    ]
    const message = lines.join('\n')
    orca.log(`[status] ${status.state} - ${detail}`)
    return message
  }

  disposables.push(orca.commands.register('apply', () => handleApply('command')))
  disposables.push(orca.commands.register('revert', () => handleRevert('command')))
  disposables.push(orca.commands.register('status', () => handleStatus()))

  const initialSettings = await refreshTranslator()
  lastEnabled = initialSettings.enabled

  if (orca.settings?.onDidChange) {
    const sub = orca.settings.onDidChange(async () => {
      const nextSettings = await refreshTranslator()
      if (nextSettings.enabled === lastEnabled) return
      lastEnabled = nextSettings.enabled
      if (nextSettings.enabled) {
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
