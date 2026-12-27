// Experimental patcher that reroutes editor/diff file opens into Orca's right sidebar.
// Detects renderer bundle filenames dynamically, requires exact single-occurrence matches,
// verifies SHA-256 backups before writing, and writes files atomically.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const MARKER = '/*orca-visor-lateral:v1*/'
const BACKUP_MANIFEST_VERSION = 1

const CLIENT_FILE_RE = /^client-[A-Za-z0-9_-]+\.js$/
const SIDEBAR_FILE_RE = /^RightSidebar-[A-Za-z0-9_-]+\.js$/
const EDITOR_FILE_RE = /^EditorPanel-[A-Za-z0-9_-]+\.js$/

const CLIENT_TARGETS = [
  {
    label: 'client:wJ',
    target: 'function wJ(e,t,n,r,i,a,o,s=`focus`,c){',
    replacement:
      'function wJ(e,t,n,r,i,a,o,s=`focus`,c){' +
      MARKER +
      'if(i===`editor`||i===`diff`){' +
      'if(s!==`none`){' +
      'try{' +
      'globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};' +
      'globalThis.__orcaSidebarFileView[n]=`file`;' +
      'globalThis.dispatchEvent(new CustomEvent(`orca-sidebar-file-open`,{detail:{worktreeId:n,fileId:t}}))' +
      '}catch{}' +
      'e.setRightSidebarOpen?.(!0);' +
      'e.setRightSidebarTab?.(`explorer`)' +
      '}' +
      'return t}',
  },
  {
    label: 'client:Wer',
    target: 'h=i&&aPn(e,o,i,m,t.mode);if(h?.kind===`refused`)return r.refused=!0,e;',
    replacement:
      'h=(Jwt(t.mode)===`editor`||Jwt(t.mode)===`diff`)?null:i&&aPn(e,o,i,m,t.mode);if(h?.kind===`refused`)return r.refused=!0,e;',
  },
  {
    label: 'client:vJ',
    target:
      'function vJ(e,t,n){return{...DH(e,t)?{activeFileId:n,activeTabType:`editor`}:{},activeFileIdByWorktree:{...e.activeFileIdByWorktree,[t]:n},activeTabTypeByWorktree:{...e.activeTabTypeByWorktree,[t]:`editor`}}}',
    replacement:
      'function vJ(e,t,n){return{...DH(e,t)?{activeFileId:n}:{},activeFileIdByWorktree:{...e.activeFileIdByWorktree,[t]:n}}}',
  },
]

const SIDEBAR_TARGET =
  'function ht(e){let t=(0,H.c)(6),{fallback:r,recoveryEnabled:i}=e,a=n(`activeWorktreeId`,gt),[o,s]=(0,U.useState)(!1),c;t[0]===Symbol.for(`react.memo_cache_sentinel`)?(c=()=>s(!0),t[0]=c):c=t[0];let l=c,u;return t[1]!==r||t[2]!==a||t[3]!==o||t[4]!==i?(u=a||o?(0,W.jsx)(j.WithFallback,{onMount:l,fallback:r,recoveryEnabled:i&&a}):(0,W.jsx)(z,{}),t[1]=r,t[2]=a,t[3]=o,t[4]=i,t[5]=u):u=t[5],u}'

function buildSidebarReplacement(editorPanelFile) {
  return [
    MARKER,
    `var _SideEd=U.lazy(()=>import(\`./${editorPanelFile}\`));`,
    'var _SideSp=new Set([`git-graph`,`pull-request`,`check-details`,`conflict-review`]);',
    'function _fileBase(f){let s=(f?.relativePath||f?.filePath||f?.id||`File`).replace(/\\\\/g,`/`);let p=s.split(`/`);return p[p.length-1]||s}',
    'function _OrigHt(e){let t=(0,H.c)(6),{fallback:r,recoveryEnabled:i}=e,a=n(`activeWorktreeId`,gt),[o,s]=(0,U.useState)(!1),c;t[0]===Symbol.for(`react.memo_cache_sentinel`)?(c=()=>s(!0),t[0]=c):c=t[0];let l=c,u;return t[1]!==r||t[2]!==a||t[3]!==o||t[4]!==i?(u=a||o?(0,W.jsx)(j.WithFallback,{onMount:l,fallback:r,recoveryEnabled:i&&a}):(0,W.jsx)(z,{}),t[1]=r,t[2]=a,t[3]=o,t[4]=i,t[5]=u):u=t[5],u}',
    'function ht(e){',
    'let wtId=n(`activeWorktreeId`),openFiles=n(`openFiles`)||[],activeFileId=n(`activeFileId`),byWt=n(`activeFileIdByWorktree`)||{},rsOpen=n(`rightSidebarOpen`),fsMap=n(`fileSearchStateByWorktree`)||{};',
    'let searchReq=wtId&&fsMap[wtId]?.active?(fsMap[wtId].focusRequestId??fsMap[wtId].searchRevision??1):0;',
    'let [mode,setMode]=(0,U.useState)(()=>(wtId&&globalThis.__orcaSidebarFileView?.[wtId])||`tree`);',
    '(0,U.useEffect)(()=>{setMode((wtId&&globalThis.__orcaSidebarFileView?.[wtId])||`tree`)},[wtId]);',
    '(0,U.useEffect)(()=>{if(searchReq){if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=`tree`}setMode(`tree`)}},[searchReq,wtId]);',
    '(0,U.useEffect)(()=>{let onOpen=ev=>{let d=ev?.detail;if(!d?.worktreeId||!wtId||d.worktreeId===wtId){setMode(`file`)}};globalThis.addEventListener(`orca-sidebar-file-open`,onOpen);return()=>globalThis.removeEventListener(`orca-sidebar-file-open`,onOpen)},[wtId]);',
    'let prefId=(wtId&&byWt[wtId])||activeFileId||null;',
    'let wsFiles=(0,U.useMemo)(()=>{let list=openFiles.filter(f=>!_SideSp.has(f.mode)&&(!wtId||f.worktreeId===wtId));if(prefId&&!list.some(f=>f.id===prefId)){let ext=openFiles.find(f=>f.id===prefId&&!_SideSp.has(f.mode));if(ext)list.push(ext)}return list},[openFiles,wtId,prefId]);',
    'let curFile=(prefId&&wsFiles.find(f=>f.id===prefId))||wsFiles[wsFiles.length-1]||null;',
    'let showFile=mode===`file`&&!!curFile;',
    'if(wsFiles.length===0)return(0,W.jsx)(_OrigHt,{...e});',
    'let goTree=()=>{if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=`tree`}setMode(`tree`)};',
    'let pickFile=f=>{if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=`file`}T.setState(st=>({activeFileId:f.id,activeFileIdByWorktree:wtId?{...st.activeFileIdByWorktree,[wtId]:f.id}:st.activeFileIdByWorktree}));setMode(`file`)};',
    'let closeOne=f=>{let st=T.getState(),pt=st.activeTabType,ptw=st.activeTabTypeByWorktree;st.closeFile?.(f.id);let nst=T.getState();if(nst.activeTabType!==pt||nst.activeTabTypeByWorktree!==ptw)T.setState({activeTabType:pt,activeTabTypeByWorktree:ptw})};',
    'let folderSvg=(0,W.jsx)(`svg`,{width:13,height:13,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:2,strokeLinecap:`round`,strokeLinejoin:`round`,children:(0,W.jsx)(`path`,{d:`M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z`})});',
    'return(0,W.jsxs)(`div`,{className:`flex flex-col flex-1 min-h-0 overflow-hidden`,children:[',
    '(0,W.jsxs)(`div`,{className:`flex items-center gap-0.5 border-b border-sidebar-border px-1.5 h-8 min-h-[32px] shrink-0 overflow-x-auto bg-app-canvas`,children:[',
    '(0,W.jsx)(`button`,{type:`button`,title:`Explore files`,onClick:goTree,className:`flex items-center justify-center h-6 w-6 shrink-0 rounded transition-colors `+(showFile?`text-muted-foreground hover:text-foreground hover:bg-muted/60`:`bg-muted text-foreground`),children:folderSvg}),',
    '(0,W.jsx)(`div`,{className:`w-px h-4 bg-sidebar-border mx-0.5 shrink-0`}),',
    'wsFiles.map(f=>{let act=showFile&&curFile?.id===f.id;return(0,W.jsxs)(`div`,{role:`button`,tabIndex:0,title:f.relativePath||f.filePath||f.id,onClick:()=>pickFile(f),onAuxClick:ev=>{if(ev.button===1){ev.preventDefault();closeOne(f)}},onKeyDown:ev=>{if(ev.key===`Enter`||ev.key===` `){ev.preventDefault();pickFile(f)}},className:`group flex items-center gap-1 h-6 max-w-[160px] px-2 rounded text-[11px] shrink-0 cursor-pointer select-none transition-colors `+(act?`bg-muted text-foreground font-medium`:`text-muted-foreground hover:text-foreground hover:bg-muted/50`),children:[',
    '(0,W.jsx)(`span`,{className:`truncate`,children:_fileBase(f)}),',
    'f.isDirty?(0,W.jsx)(`span`,{className:`w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0`,title:`Unsaved changes`}):null,',
    '(0,W.jsx)(`button`,{type:`button`,title:`Close file`,onClick:ev=>{ev.stopPropagation();closeOne(f)},className:`ml-0.5 flex items-center justify-center w-4 h-4 rounded hover:bg-foreground/15 text-muted-foreground hover:text-foreground shrink-0 leading-none`,children:`×`})',
    ']},f.id)})',
    ']}),',
    '(0,W.jsx)(`div`,{className:showFile?`hidden`:`flex flex-col flex-1 min-h-0 overflow-hidden`,children:(0,W.jsx)(_OrigHt,{...e})}),',
    'showFile&&curFile?(0,W.jsx)(`div`,{className:`flex flex-col flex-1 min-h-0 overflow-hidden`,children:(0,W.jsx)(U.Suspense,{fallback:(0,W.jsx)(`div`,{className:`flex flex-1 items-center justify-center text-xs text-muted-foreground`,children:`Loading file…`}),children:(0,W.jsx)(_SideEd,{activeFileId:curFile.id,activeViewStateId:curFile.id,isVisible:!!rsOpen,isCmdSaveOwner:!!rsOpen,markdownAnnotationsEnabled:!0},curFile.id)})}):null',
    ']})}',
  ].join('')
}

export class PatcherError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PatcherError'
    this.code = code
  }
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

export function resolveAssetsDir(options = {}) {
  if (options.assetsDir) return path.resolve(options.assetsDir)
  if (process.env.ORCA_ASSETS_DIR) return path.resolve(process.env.ORCA_ASSETS_DIR)

  const rel = path.join('resources', 'app.asar.unpacked', 'out', 'renderer', 'assets')
  const macRel = path.join('Resources', 'app.asar.unpacked', 'out', 'renderer', 'assets')
  const execDir = path.dirname(process.execPath)
  const candidates = [path.join(execDir, rel), path.join(execDir, '..', macRel)]

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
    candidates.push(path.join(localAppData, 'Programs', 'orca', rel))
  } else if (process.platform === 'darwin') {
    candidates.push(
      path.join('/Applications/Orca.app/Contents', macRel),
      path.join(homedir(), 'Applications', 'Orca.app', 'Contents', macRel),
    )
  } else {
    candidates.push(
      path.join('/opt/Orca', rel),
      path.join('/opt/orca', rel),
      path.join('/usr/lib/orca', rel),
      path.join('/usr/share/orca', rel),
    )
  }

  return candidates.find((dir) => existsSync(dir)) ?? candidates[candidates.length - 1]
}

export function resolveBackupDir(options = {}) {
  if (options.backupDir) return path.resolve(options.backupDir)

  let dataDir = process.env.ORCA_USER_DATA_PATH
  if (!dataDir) {
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming')
      dataDir = path.join(appData, 'orca')
    } else if (process.platform === 'darwin') {
      dataDir = path.join(homedir(), 'Library', 'Application Support', 'orca')
    } else {
      const xdg = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config')
      dataDir = path.join(xdg, 'orca')
    }
  }
  return path.join(dataDir, 'plugin-backups', 'visor-lateral')
}

function countOccurrences(src, needle) {
  return src.split(needle).length - 1
}

function replaceOnce(src, target, replacement, label) {
  const count = countOccurrences(src, target)
  if (count !== 1) {
    throw new PatcherError(
      'unsupported_bundle',
      `[${label}] Expected exactly 1 match but found ${count}. Aborting without modifying Orca.`,
    )
  }
  return src.replace(target, replacement)
}

function atomicWrite(filePath, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  const expectedHash = sha256(buf)
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(tmpPath, buf)
    const written = readFileSync(tmpPath)
    if (written.length !== buf.length || sha256(written) !== expectedHash) {
      throw new PatcherError('write_verify_failed', `Temporary write verification failed for ${path.basename(filePath)}.`)
    }
    renameSync(tmpPath, filePath)
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Ignore cleanup failure after a write error.
    }
    throw error
  }
}

function readBackupManifest(backupDir) {
  const manifestPath = path.join(backupDir, 'manifest.json')
  if (!existsSync(manifestPath)) return null
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (raw && typeof raw === 'object' && raw.files?.client && raw.files?.sidebar) {
      return raw
    }
    return null
  } catch {
    return null
  }
}

function verifyBackupFiles(backupDir, manifest) {
  const originalsDir = path.join(backupDir, 'originals')
  const clientBackupPath = path.join(originalsDir, manifest.files.client.name)
  const sidebarBackupPath = path.join(originalsDir, manifest.files.sidebar.name)

  if (!existsSync(clientBackupPath) || !existsSync(sidebarBackupPath)) {
    throw new PatcherError('backup_missing', 'Backup files are missing from the backup directory.')
  }

  const clientBuf = readFileSync(clientBackupPath)
  const sidebarBuf = readFileSync(sidebarBackupPath)
  const clientHash = sha256(clientBuf)
  const sidebarHash = sha256(sidebarBuf)

  if (clientHash !== manifest.files.client.originalSha256) {
    throw new PatcherError(
      'backup_corrupt',
      `SHA-256 mismatch for backed up client bundle (${manifest.files.client.name}).`,
    )
  }
  if (sidebarHash !== manifest.files.sidebar.originalSha256) {
    throw new PatcherError(
      'backup_corrupt',
      `SHA-256 mismatch for backed up sidebar bundle (${manifest.files.sidebar.name}).`,
    )
  }

  return { clientBuf, sidebarBuf }
}

function validateEsmSyntax(code, label) {
  const env = process.versions.electron
    ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    : process.env
  try {
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: code,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : String(error?.message ?? error)
    throw new PatcherError(
      'syntax_error',
      `Generated bundle ${label} failed ESM syntax check: ${stderr.slice(0, 400)}`,
    )
  }
}

export function findBundleFiles(assetsDir) {
  if (!existsSync(assetsDir)) {
    throw new PatcherError('missing_assets', `Orca renderer assets directory not found: ${assetsDir}`)
  }

  const entries = readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)

  const clientCandidates = entries.filter((name) => CLIENT_FILE_RE.test(name))
  const sidebarCandidates = entries.filter((name) => SIDEBAR_FILE_RE.test(name))
  const editorCandidates = entries.filter((name) => EDITOR_FILE_RE.test(name))

  const matchedClients = []
  for (const name of clientCandidates) {
    const src = readFileSync(path.join(assetsDir, name), 'utf8')
    if (src.includes(MARKER) || countOccurrences(src, CLIENT_TARGETS[0].target) === 1) {
      matchedClients.push(name)
    }
  }

  const matchedSidebars = []
  for (const name of sidebarCandidates) {
    const src = readFileSync(path.join(assetsDir, name), 'utf8')
    if (src.includes(MARKER) || countOccurrences(src, SIDEBAR_TARGET) === 1) {
      matchedSidebars.push(name)
    }
  }

  if (matchedClients.length > 1) {
    throw new PatcherError(
      'ambiguous_bundle',
      `Multiple matching client bundles found: ${matchedClients.join(', ')}`,
    )
  }
  if (matchedSidebars.length > 1) {
    throw new PatcherError(
      'ambiguous_bundle',
      `Multiple matching RightSidebar bundles found: ${matchedSidebars.join(', ')}`,
    )
  }
  if (matchedClients.length === 0) {
    throw new PatcherError(
      'unsupported_bundle',
      'No compatible client-*.js bundle found for this Orca build.',
    )
  }
  if (matchedSidebars.length === 0) {
    throw new PatcherError(
      'unsupported_bundle',
      'No compatible RightSidebar-*.js bundle found for this Orca build.',
    )
  }
  if (editorCandidates.length !== 1) {
    throw new PatcherError(
      'unsupported_bundle',
      `Expected exactly 1 EditorPanel-*.js bundle but found ${editorCandidates.length}.`,
    )
  }

  return {
    client: matchedClients[0],
    sidebar: matchedSidebars[0],
    editorPanel: editorCandidates[0],
  }
}

export function patchClientSource(src) {
  if (src.includes(MARKER)) {
    throw new PatcherError('already_patched', 'Client bundle already contains the sidebar file viewer marker.')
  }
  let out = src
  for (const step of CLIENT_TARGETS) {
    out = replaceOnce(out, step.target, step.replacement, step.label)
  }
  return out
}

export function patchSidebarSource(src, editorPanelFile) {
  if (src.includes(MARKER)) {
    throw new PatcherError('already_patched', 'RightSidebar bundle already contains the sidebar file viewer marker.')
  }
  if (!editorPanelFile || !EDITOR_FILE_RE.test(editorPanelFile)) {
    throw new PatcherError('invalid_editor_file', `Invalid EditorPanel bundle name: ${editorPanelFile}`)
  }
  return replaceOnce(src, SIDEBAR_TARGET, buildSidebarReplacement(editorPanelFile), 'RightSidebar:ht')
}

export function inspectStatus(options = {}) {
  const assetsDir = resolveAssetsDir(options)
  const backupDir = resolveBackupDir(options)
  const manifest = readBackupManifest(backupDir)
  const hasBackup = manifest !== null

  if (!existsSync(assetsDir)) {
    return {
      state: 'missing-assets',
      assetsDir,
      backupDir,
      hasBackup,
      files: null,
      message: `Orca renderer assets directory not found: ${assetsDir}`,
    }
  }

  let files
  try {
    files = findBundleFiles(assetsDir)
  } catch (error) {
    return {
      state: 'incompatible',
      assetsDir,
      backupDir,
      hasBackup,
      files: null,
      message: error.message,
    }
  }

  const clientSrc = readFileSync(path.join(assetsDir, files.client), 'utf8')
  const sidebarSrc = readFileSync(path.join(assetsDir, files.sidebar), 'utf8')
  const clientPatched = clientSrc.includes(MARKER)
  const sidebarPatched = sidebarSrc.includes(MARKER)

  if (clientPatched && sidebarPatched) {
    return {
      state: 'patched',
      assetsDir,
      backupDir,
      hasBackup,
      files,
      message: `Patch is active on ${files.client} and ${files.sidebar}.`,
    }
  }

  if (clientPatched || sidebarPatched) {
    return {
      state: 'partial',
      assetsDir,
      backupDir,
      hasBackup,
      files,
      message: `Only one bundle is patched (${clientPatched ? files.client : files.sidebar}). Revert before re-applying.`,
    }
  }

  try {
    patchClientSource(clientSrc)
    patchSidebarSource(sidebarSrc, files.editorPanel)
  } catch (error) {
    return {
      state: 'incompatible',
      assetsDir,
      backupDir,
      hasBackup,
      files,
      message: error.message,
    }
  }

  return {
    state: 'unpatched-compatible',
    assetsDir,
    backupDir,
    hasBackup,
    files,
    message: `Ready to patch ${files.client} and ${files.sidebar} (using ${files.editorPanel}).`,
  }
}

export function applyPatch(options = {}) {
  const assetsDir = resolveAssetsDir(options)
  const backupDir = resolveBackupDir(options)
  const validateSyntax = options.validateSyntax !== false

  const status = inspectStatus({ assetsDir, backupDir })
  if (status.state === 'patched') {
    return {
      ok: true,
      changed: false,
      state: 'patched',
      needsReload: false,
      assetsDir,
      backupDir,
      files: status.files,
      message: `Already patched (${status.files.client}, ${status.files.sidebar}).`,
    }
  }
  if (status.state === 'missing-assets') {
    throw new PatcherError('missing_assets', status.message)
  }
  if (status.state === 'partial') {
    throw new PatcherError('partial_state', status.message)
  }
  if (status.state !== 'unpatched-compatible') {
    throw new PatcherError('unsupported_bundle', status.message)
  }

  const { files } = status
  const clientPath = path.join(assetsDir, files.client)
  const sidebarPath = path.join(assetsDir, files.sidebar)
  const clientOrigBuf = readFileSync(clientPath)
  const sidebarOrigBuf = readFileSync(sidebarPath)
  const clientOrigHash = sha256(clientOrigBuf)
  const sidebarOrigHash = sha256(sidebarOrigBuf)

  // Compute and verify both patched outputs completely in memory before touching disk.
  const clientPatched = patchClientSource(clientOrigBuf.toString('utf8'))
  const sidebarPatched = patchSidebarSource(sidebarOrigBuf.toString('utf8'), files.editorPanel)
  const clientPatchedBuf = Buffer.from(clientPatched, 'utf8')
  const sidebarPatchedBuf = Buffer.from(sidebarPatched, 'utf8')

  if (validateSyntax) {
    validateEsmSyntax(clientPatched, files.client)
    validateEsmSyntax(sidebarPatched, files.sidebar)
  }

  // Persist verified SHA-256 originals before mutating Orca assets.
  const originalsDir = path.join(backupDir, 'originals')
  mkdirSync(originalsDir, { recursive: true })
  atomicWrite(path.join(originalsDir, files.client), clientOrigBuf)
  atomicWrite(path.join(originalsDir, files.sidebar), sidebarOrigBuf)

  const manifest = {
    version: BACKUP_MANIFEST_VERSION,
    marker: MARKER,
    assetsDir,
    createdAt: new Date().toISOString(),
    files: {
      client: {
        name: files.client,
        originalSha256: clientOrigHash,
        originalSize: clientOrigBuf.length,
        patchedSha256: sha256(clientPatchedBuf),
        patchedSize: clientPatchedBuf.length,
      },
      sidebar: {
        name: files.sidebar,
        originalSha256: sidebarOrigHash,
        originalSize: sidebarOrigBuf.length,
        patchedSha256: sha256(sidebarPatchedBuf),
        patchedSize: sidebarPatchedBuf.length,
      },
      editorPanel: {
        name: files.editorPanel,
      },
    },
  }
  atomicWrite(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  verifyBackupFiles(backupDir, manifest)

  // Write both patched bundles atomically, rolling back the first if the second fails.
  let wroteClient = false
  try {
    atomicWrite(clientPath, clientPatchedBuf)
    wroteClient = true
    atomicWrite(sidebarPath, sidebarPatchedBuf)
  } catch (error) {
    if (wroteClient) {
      try {
        atomicWrite(clientPath, clientOrigBuf)
      } catch {
        // Leave original backup intact for manual recovery via revertPatch().
      }
    }
    throw error
  }

  return {
    ok: true,
    changed: true,
    state: 'patched',
    needsReload: true,
    assetsDir,
    backupDir,
    files,
    manifest,
    message: `Applied sidebar file viewer patch to ${files.client} and ${files.sidebar}.`,
  }
}

export function revertPatch(options = {}) {
  const assetsDir = resolveAssetsDir(options)
  const backupDir = resolveBackupDir(options)

  if (!existsSync(assetsDir)) {
    throw new PatcherError('missing_assets', `Orca renderer assets directory not found: ${assetsDir}`)
  }

  const manifest = readBackupManifest(backupDir)
  if (!manifest) {
    throw new PatcherError('backup_missing', `No backup manifest found in ${backupDir}.`)
  }

  const { clientBuf, sidebarBuf } = verifyBackupFiles(backupDir, manifest)
  const clientPath = path.join(assetsDir, manifest.files.client.name)
  const sidebarPath = path.join(assetsDir, manifest.files.sidebar.name)

  // Refuse to write old backups onto a newer Orca version with different bundle filenames.
  if (!existsSync(clientPath) || !existsSync(sidebarPath)) {
    throw new PatcherError(
      'backup_mismatch',
      'Current Orca bundle filenames do not match the saved backup (Orca may have updated). Refusing to overwrite.',
    )
  }

  const currentClientBuf = readFileSync(clientPath)
  const currentSidebarBuf = readFileSync(sidebarPath)
  const currentClientHash = sha256(currentClientBuf)
  const currentSidebarHash = sha256(currentSidebarBuf)

  const clientAlreadyOriginal = currentClientHash === manifest.files.client.originalSha256
  const sidebarAlreadyOriginal = currentSidebarHash === manifest.files.sidebar.originalSha256
  if (clientAlreadyOriginal && sidebarAlreadyOriginal) {
    return {
      ok: true,
      changed: false,
      state: 'unpatched',
      needsReload: false,
      assetsDir,
      backupDir,
      files: {
        client: manifest.files.client.name,
        sidebar: manifest.files.sidebar.name,
        editorPanel: manifest.files.editorPanel?.name ?? null,
      },
      message: 'Original bundles are already restored.',
    }
  }

  const clientMatchesBackup =
    clientAlreadyOriginal ||
    currentClientHash === manifest.files.client.patchedSha256 ||
    currentClientBuf.toString('utf8').includes(MARKER)
  const sidebarMatchesBackup =
    sidebarAlreadyOriginal ||
    currentSidebarHash === manifest.files.sidebar.patchedSha256 ||
    currentSidebarBuf.toString('utf8').includes(MARKER)

  if (!clientMatchesBackup || !sidebarMatchesBackup) {
    throw new PatcherError(
      'backup_mismatch',
      'Current bundles do not match either the backed-up originals or the patched hashes. Refusing to overwrite.',
    )
  }

  atomicWrite(clientPath, clientBuf)
  atomicWrite(sidebarPath, sidebarBuf)

  const restoredClientHash = sha256(readFileSync(clientPath))
  const restoredSidebarHash = sha256(readFileSync(sidebarPath))
  if (
    restoredClientHash !== manifest.files.client.originalSha256 ||
    restoredSidebarHash !== manifest.files.sidebar.originalSha256
  ) {
    throw new PatcherError('restore_verify_failed', 'Restored file SHA-256 verification failed.')
  }

  return {
    ok: true,
    changed: true,
    state: 'unpatched',
    needsReload: true,
    assetsDir,
    backupDir,
    files: {
      client: manifest.files.client.name,
      sidebar: manifest.files.sidebar.name,
      editorPanel: manifest.files.editorPanel?.name ?? null,
    },
    message: `Restored original ${manifest.files.client.name} and ${manifest.files.sidebar.name}.`,
  }
}
