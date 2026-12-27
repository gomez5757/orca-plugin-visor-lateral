// Experimental patcher that reroutes editor/diff file opens into Orca's right sidebar.
// Detects renderer bundle filenames and minified bindings dynamically across builds
// (including <1.4.320 Rollup and 1.4.320+ Rolldown), detects native sidebar file viewer
// integrations (`already_integrated`), requires exact single-occurrence matches,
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

const NATIVE_ASSET_FILE_RE = /SidebarFileViewer|sidebar-file-view/i
const NATIVE_SOURCE_PATTERNS = [
  { label: 'SidebarFileViewer', re: /\bSidebarFileViewer\b/ },
  { label: 'sidebar-file-view', re: /sidebar-file-view/ },
  { label: 'showFile', re: /\bshowFile\b/ },
]

// Matches open-tab helper in both <1.4.320 (wJ) and 1.4.320+ (oJ).
const CLIENT_OPEN_TAB_RE =
  /function ([A-Za-z0-9_$]+)\(([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)=[`'"]focus[`'"],([A-Za-z0-9_$]+)\)\{/g

// Matches placement guard in both <1.4.320 (Wer/aPn) and 1.4.320+ (yEn).
const CLIENT_PLACEMENT_RE =
  /([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)&&([A-Za-z0-9_$]+)\(([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),\2,([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\.mode\);if\(\1\?\.kind===[`'"]refused[`'"]\)return ([A-Za-z0-9_$]+)\.refused=!0,\4;/g

// Matches content-type normalizer in both <1.4.320 (Jwt) and 1.4.320+ (LSt).
const CLIENT_MODE_NORMALIZER_RE =
  /function ([A-Za-z0-9_$]+)\(([A-Za-z0-9_$]+)\)\{return \2===[`'"]conflict-review[`'"]\|\|\2===[`'"]check-details[`'"]\|\|\2===[`'"]git-graph[`'"]\|\|\2===[`'"]pull-request[`'"]\|\|\2===[`'"]diff[`'"]\?\2:[`'"]editor[`'"]\}/g

// Matches active-file setter helper in both <1.4.320 (vJ/DH) and 1.4.320+ (tJ/HH).
const CLIENT_ACTIVATE_FILE_RE =
  /function ([A-Za-z0-9_$]+)\(([A-Za-z0-9_$]+),([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\)\{return\{\.\.\.([A-Za-z0-9_$]+)\(\2,\3\)\?\{activeFileId:\4,activeTabType:[`'"]editor[`'"]\}:\{\},activeFileIdByWorktree:\{\.\.\.\2\.activeFileIdByWorktree,\[\3\]:\4\},activeTabTypeByWorktree:\{\.\.\.\2\.activeTabTypeByWorktree,\[\3\]:[`'"]editor[`'"]\}\}\}/g

// Matches RightSidebar explorer wrapper header in both Rollup ((0,H.c)/(0,U.useState))
// and Rolldown (U.c/W.useState) builds.
const SIDEBAR_EXPLORER_HEADER_RE =
  /function ([A-Za-z0-9_$]+)\(([A-Za-z0-9_$]+)\)\{let [A-Za-z0-9_$]+=(?:\(0,)?[A-Za-z0-9_$]+\.c\)?\(\d+\),\{fallback:[A-Za-z0-9_$]+,recoveryEnabled:[A-Za-z0-9_$]+\}=\2,([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\([`'"]activeWorktreeId[`'"],[A-Za-z0-9_$]+\),\[[A-Za-z0-9_$]+,[A-Za-z0-9_$]+\]=(?:\(0,)?([A-Za-z0-9_$]+)\.useState\)?\(!1\)/g

// Exact legacy <1.4.320 RightSidebar fallback signature for store binding lookup.
const LEGACY_SIDEBAR_STORE_TARGET =
  'function ht(e){let t=(0,H.c)(6),{fallback:r,recoveryEnabled:i}=e,a=n(`activeWorktreeId`,gt),[o,s]=(0,U.useState)(!1),c;t[0]===Symbol.for(`react.memo_cache_sentinel`)?(c=()=>s(!0),t[0]=c):c=t[0];let l=c,u;return t[1]!==r||t[2]!==a||t[3]!==o||t[4]!==i?(u=a||o?(0,W.jsx)(j.WithFallback,{onMount:l,fallback:r,recoveryEnabled:i&&a}):(0,W.jsx)(z,{}),t[1]=r,t[2]=a,t[3]=o,t[4]=i,t[5]=u):u=t[5],u}'

const SIDEBAR_STORE_CALL_RE = /toggleRightSidebar,[A-Za-z0-9_$]+=([A-Za-z0-9_$]+)\(/g
const SIDEBAR_STORE_METHOD_RE = /\b([A-Za-z0-9_$]+)\.(?:getState|setState)\(/g

function buildSidebarReplacement({
  fnName,
  propName,
  selectorHook,
  reactId,
  jsxId,
  storeId,
  origFnSource,
  editorPanelFile,
}) {
  const renamedOrig = origFnSource.replace(
    new RegExp(`^function ${escapeRegExp(fnName)}\\(`),
    'function _OrigExplorer(',
  )

  return [
    MARKER,
    `var _SideEd=${reactId}.lazy(()=>import(\`./${editorPanelFile}\`));`,
    'var _SideSp=new Set([`git-graph`,`pull-request`,`check-details`,`conflict-review`]);',
    'function _fileBase(f){let s=(f?.relativePath||f?.filePath||f?.id||`File`).replace(/\\\\/g,`/`);let p=s.split(`/`);return p[p.length-1]||s}',
    renamedOrig,
    `function ${fnName}(${propName}){`,
    `let wtId=${selectorHook}(\`activeWorktreeId\`),openFiles=${selectorHook}(\`openFiles\`)||[],activeFileId=${selectorHook}(\`activeFileId\`),byWt=${selectorHook}(\`activeFileIdByWorktree\`)||{},rsOpen=${selectorHook}(\`rightSidebarOpen\`),fsMap=${selectorHook}(\`fileSearchStateByWorktree\`)||{};`,
    'let searchReq=wtId&&fsMap[wtId]?.active?(fsMap[wtId].focusRequestId??fsMap[wtId].searchRevision??1):0;',
    `let [mode,setMode]=${reactId}.useState(()=>(wtId&&globalThis.__orcaSidebarFileView?.[wtId])||\`tree\`);`,
    `${reactId}.useEffect(()=>{setMode((wtId&&globalThis.__orcaSidebarFileView?.[wtId])||\`tree\`)},[wtId]);`,
    `${reactId}.useEffect(()=>{if(searchReq){if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=\`tree\`}setMode(\`tree\`)}},[searchReq,wtId]);`,
    `${reactId}.useEffect(()=>{let onOpen=ev=>{let d=ev?.detail;if(!d?.worktreeId||!wtId||d.worktreeId===wtId){setMode(\`file\`)}};globalThis.addEventListener(\`orca-sidebar-file-open\`,onOpen);return()=>globalThis.removeEventListener(\`orca-sidebar-file-open\`,onOpen)},[wtId]);`,
    'let prefId=(wtId&&byWt[wtId])||activeFileId||null;',
    `let wsFiles=${reactId}.useMemo(()=>{let list=openFiles.filter(f=>!_SideSp.has(f.mode)&&(!wtId||f.worktreeId===wtId));if(prefId&&!list.some(f=>f.id===prefId)){let ext=openFiles.find(f=>f.id===prefId&&!_SideSp.has(f.mode));if(ext)list.push(ext)}return list},[openFiles,wtId,prefId]);`,
    'let curFile=(prefId&&wsFiles.find(f=>f.id===prefId))||wsFiles[wsFiles.length-1]||null;',
    'let showFile=mode===`file`&&!!curFile;',
    `if(wsFiles.length===0)return ${jsxId}.jsx(_OrigExplorer,{...${propName}});`,
    'let goTree=()=>{if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=`tree`}setMode(`tree`)};',
    `let pickFile=f=>{if(wtId){globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};globalThis.__orcaSidebarFileView[wtId]=\`file\`}${storeId}.setState(st=>({activeFileId:f.id,activeFileIdByWorktree:wtId?{...st.activeFileIdByWorktree,[wtId]:f.id}:st.activeFileIdByWorktree}));setMode(\`file\`)};`,
    `let closeOne=f=>{let st=${storeId}.getState(),pt=st.activeTabType,ptw=st.activeTabTypeByWorktree;st.closeFile?.(f.id);let nst=${storeId}.getState();if(nst.activeTabType!==pt||nst.activeTabTypeByWorktree!==ptw)${storeId}.setState({activeTabType:pt,activeTabTypeByWorktree:ptw})};`,
    `let folderSvg=${jsxId}.jsx(\`svg\`,{width:13,height:13,viewBox:\`0 0 24 24\`,fill:\`none\`,stroke:\`currentColor\`,strokeWidth:2,strokeLinecap:\`round\`,strokeLinejoin:\`round\`,children:${jsxId}.jsx(\`path\`,{d:\`M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z\`})});`,
    `return ${jsxId}.jsxs(\`div\`,{className:\`flex flex-col flex-1 min-h-0 overflow-hidden\`,children:[`,
    `${jsxId}.jsxs(\`div\`,{className:\`flex items-center gap-0.5 border-b border-sidebar-border px-1.5 h-8 min-h-[32px] shrink-0 overflow-x-auto bg-app-canvas\`,children:[`,
    `${jsxId}.jsx(\`button\`,{type:\`button\`,title:\`Explore files\`,onClick:goTree,className:\`flex items-center justify-center h-6 w-6 shrink-0 rounded transition-colors \`+(showFile?\`text-muted-foreground hover:text-foreground hover:bg-muted/60\`:\`bg-muted text-foreground\`),children:folderSvg}),`,
    `${jsxId}.jsx(\`div\`,{className:\`w-px h-4 bg-sidebar-border mx-0.5 shrink-0\`}),`,
    `wsFiles.map(f=>{let act=showFile&&curFile?.id===f.id;return ${jsxId}.jsxs(\`div\`,{role:\`button\`,tabIndex:0,title:f.relativePath||f.filePath||f.id,onClick:()=>pickFile(f),onAuxClick:ev=>{if(ev.button===1){ev.preventDefault();closeOne(f)}},onKeyDown:ev=>{if(ev.key===\`Enter\`||ev.key===\` \`){ev.preventDefault();pickFile(f)}},className:\`group flex items-center gap-1 h-6 max-w-[160px] px-2 rounded text-[11px] shrink-0 cursor-pointer select-none transition-colors \`+(act?\`bg-muted text-foreground font-medium\`:\`text-muted-foreground hover:text-foreground hover:bg-muted/50\`),children:[`,
    `${jsxId}.jsx(\`span\`,{className:\`truncate\`,children:_fileBase(f)}),`,
    `f.isDirty?${jsxId}.jsx(\`span\`,{className:\`w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0\`,title:\`Unsaved changes\`}):null,`,
    `${jsxId}.jsx(\`button\`,{type:\`button\`,title:\`Close file\`,onClick:ev=>{ev.stopPropagation();closeOne(f)},className:\`ml-0.5 flex items-center justify-center w-4 h-4 rounded hover:bg-foreground/15 text-muted-foreground hover:text-foreground shrink-0 leading-none\`,children:\`×\`})`,
    ']},f.id)})',
    ']}),',
    `${jsxId}.jsx(\`div\`,{className:showFile?\`hidden\`:\`flex flex-col flex-1 min-h-0 overflow-hidden\`,children:${jsxId}.jsx(_OrigExplorer,{...${propName}})}),`,
    `showFile&&curFile?${jsxId}.jsx(\`div\`,{className:\`flex flex-col flex-1 min-h-0 overflow-hidden\`,children:${jsxId}.jsx(${reactId}.Suspense,{fallback:${jsxId}.jsx(\`div\`,{className:\`flex flex-1 items-center justify-center text-xs text-muted-foreground\`,children:\`Loading file…\`}),children:${jsxId}.jsx(_SideEd,{activeFileId:curFile.id,activeViewStateId:curFile.id,isVisible:!!rsOpen,isCmdSaveOwner:!!rsOpen,markdownAnnotationsEnabled:!0},curFile.id)})}):null`,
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

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findAllMatches(src, re) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`
  const clone = new RegExp(re.source, flags)
  const matches = []
  let m
  while ((m = clone.exec(src)) !== null) {
    matches.push(m)
    if (m[0].length === 0) clone.lastIndex += 1
  }
  return matches
}

function matchExactlyOne(src, re, label) {
  const matches = findAllMatches(src, re)
  if (matches.length !== 1) {
    throw new PatcherError(
      'unsupported_bundle',
      `[${label}] Expected exactly 1 match but found ${matches.length}. Aborting without modifying Orca.`,
    )
  }
  return matches[0]
}

function replaceRange(src, start, end, replacement) {
  return src.slice(0, start) + replacement + src.slice(end)
}

function extractBalancedFunction(src, startIndex) {
  const openBrace = src.indexOf('{', startIndex)
  if (openBrace === -1) return null

  let depth = 0
  let quote = null
  const templateBraceStack = []

  for (let i = openBrace; i < src.length; i += 1) {
    const ch = src[i]
    const next = src[i + 1]

    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (quote === '`' && ch === '$' && next === '{') {
        templateBraceStack.push(depth)
        depth += 1
        quote = null
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }

    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (
        templateBraceStack.length > 0 &&
        depth === templateBraceStack[templateBraceStack.length - 1]
      ) {
        templateBraceStack.pop()
        quote = '`'
        continue
      }
      if (depth === 0) {
        return {
          start: startIndex,
          end: i + 1,
          source: src.slice(startIndex, i + 1),
        }
      }
    }
  }
  return null
}

function detectNativeIntegrationInSource(src) {
  if (!src || src.includes(MARKER)) return null
  for (const { label, re } of NATIVE_SOURCE_PATTERNS) {
    if (re.test(src)) return label
  }
  return null
}

function detectNativeIntegrationInAssetsDir(assetsDir) {
  if (!existsSync(assetsDir)) return null
  const entries = readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)

  const matchedFile = entries.find((name) => NATIVE_ASSET_FILE_RE.test(name))
  if (matchedFile) {
    return { source: 'asset', marker: matchedFile }
  }
  return null
}

function resolveSidebarStoreId(src) {
  const callMatches = findAllMatches(src, SIDEBAR_STORE_CALL_RE)
  if (callMatches.length === 1) return callMatches[0][1]

  const methodMatches = findAllMatches(src, SIDEBAR_STORE_METHOD_RE)
  const uniqueIds = [...new Set(methodMatches.map((m) => m[1]))]
  if (uniqueIds.length === 1) return uniqueIds[0]

  if (src.includes(LEGACY_SIDEBAR_STORE_TARGET) && /\bT\b/.test(src)) {
    return 'T'
  }

  throw new PatcherError(
    'unsupported_bundle',
    '[RightSidebar:store] Could not uniquely identify the Orca store binding. Aborting without modifying Orca.',
  )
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
    if (
      src.includes(MARKER) ||
      detectNativeIntegrationInSource(src) !== null ||
      findAllMatches(src, CLIENT_OPEN_TAB_RE).length === 1
    ) {
      matchedClients.push(name)
    }
  }

  const matchedSidebars = []
  for (const name of sidebarCandidates) {
    const src = readFileSync(path.join(assetsDir, name), 'utf8')
    if (
      src.includes(MARKER) ||
      detectNativeIntegrationInSource(src) !== null ||
      findAllMatches(src, SIDEBAR_EXPLORER_HEADER_RE).length === 1
    ) {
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
  const nativeMarker = detectNativeIntegrationInSource(src)
  if (nativeMarker) {
    throw new PatcherError(
      'already_integrated',
      `Client bundle already appears to include native sidebar file viewer integration (${nativeMarker}).`,
    )
  }

  const modeMatch = matchExactlyOne(src, CLIENT_MODE_NORMALIZER_RE, 'client:modeNormalizer')
  const modeFn = modeMatch[1]

  const openMatch = matchExactlyOne(src, CLIENT_OPEN_TAB_RE, 'client:openTab')
  const [openTarget, , pStore, pFileId, pWtId, , pType, , , pFocus] = openMatch
  const openReplacement =
    openTarget +
    MARKER +
    `if(${pType}===\`editor\`||${pType}===\`diff\`){` +
    `if(${pFocus}!==\`none\`){` +
    'try{' +
    'globalThis.__orcaSidebarFileView=globalThis.__orcaSidebarFileView||{};' +
    `globalThis.__orcaSidebarFileView[${pWtId}]=\`file\`;` +
    `globalThis.dispatchEvent(new CustomEvent(\`orca-sidebar-file-open\`,{detail:{worktreeId:${pWtId},fileId:${pFileId}}}))` +
    '}catch{}' +
    `${pStore}.setRightSidebarOpen?.(!0);` +
    `${pStore}.setRightSidebarTab?.(\`explorer\`)` +
    '}' +
    `return ${pFileId}}`

  const placementMatch = matchExactlyOne(src, CLIENT_PLACEMENT_RE, 'client:placement')
  const [, resVar, intentVar, placementFn, stateVar, wtVar, fileIdVar, fileObjVar, refObjVar] =
    placementMatch
  const placementReplacement =
    `${resVar}=(${modeFn}(${fileObjVar}.mode)===\`editor\`||${modeFn}(${fileObjVar}.mode)===\`diff\`)?null:${intentVar}&&${placementFn}(${stateVar},${wtVar},${intentVar},${fileIdVar},${fileObjVar}.mode);` +
    `if(${resVar}?.kind===\`refused\`)return ${refObjVar}.refused=!0,${stateVar};`

  const activateMatch = matchExactlyOne(src, CLIENT_ACTIVATE_FILE_RE, 'client:activateFile')
  const [, actFn, aState, aWtId, aFileId, aHelper] = activateMatch
  const activateReplacement =
    `function ${actFn}(${aState},${aWtId},${aFileId}){return{...${aHelper}(${aState},${aWtId})?{activeFileId:${aFileId}}:{},activeFileIdByWorktree:{...${aState}.activeFileIdByWorktree,[${aWtId}]:${aFileId}}}}`

  let out = src
  out = replaceRange(out, openMatch.index, openMatch.index + openMatch[0].length, openReplacement)

  // Re-locate subsequent anchors after shifting offsets.
  const p2 = matchExactlyOne(out, CLIENT_PLACEMENT_RE, 'client:placement')
  out = replaceRange(out, p2.index, p2.index + p2[0].length, placementReplacement)

  const a2 = matchExactlyOne(out, CLIENT_ACTIVATE_FILE_RE, 'client:activateFile')
  out = replaceRange(out, a2.index, a2.index + a2[0].length, activateReplacement)

  return out
}

export function patchSidebarSource(src, editorPanelFile) {
  if (src.includes(MARKER)) {
    throw new PatcherError('already_patched', 'RightSidebar bundle already contains the sidebar file viewer marker.')
  }
  const nativeMarker = detectNativeIntegrationInSource(src)
  if (nativeMarker) {
    throw new PatcherError(
      'already_integrated',
      `RightSidebar bundle already appears to include native sidebar file viewer integration (${nativeMarker}).`,
    )
  }
  if (!editorPanelFile || !EDITOR_FILE_RE.test(editorPanelFile)) {
    throw new PatcherError('invalid_editor_file', `Invalid EditorPanel bundle name: ${editorPanelFile}`)
  }

  const headerMatch = matchExactlyOne(src, SIDEBAR_EXPLORER_HEADER_RE, 'RightSidebar:explorer')
  const [, fnName, propName, wtVar, selectorHook, reactId] = headerMatch
  const block = extractBalancedFunction(src, headerMatch.index)
  if (!block) {
    throw new PatcherError(
      'unsupported_bundle',
      `[RightSidebar:explorer] Could not extract balanced body for function ${fnName}.`,
    )
  }

  const jsxRe = new RegExp(
    `(?:\\(0,)?([A-Za-z0-9_$]+)\\.jsx\\)?\\([A-Za-z0-9_$]+\\.WithFallback,\\{onMount:[A-Za-z0-9_$]+,fallback:[A-Za-z0-9_$]+,recoveryEnabled:[A-Za-z0-9_$]+&&${escapeRegExp(wtVar)}\\}`,
    'g',
  )
  const jsxMatch = matchExactlyOne(block.source, jsxRe, 'RightSidebar:jsx')
  const jsxId = jsxMatch[1]
  const storeId = resolveSidebarStoreId(src)

  const replacement = buildSidebarReplacement({
    fnName,
    propName,
    selectorHook,
    reactId,
    jsxId,
    storeId,
    origFnSource: block.source,
    editorPanelFile,
  })

  return replaceRange(src, block.start, block.end, replacement)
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

  const nativeAsset = detectNativeIntegrationInAssetsDir(assetsDir)
  if (nativeAsset) {
    return {
      state: 'already_integrated',
      assetsDir,
      backupDir,
      hasBackup,
      files: null,
      message: `Native sidebar file viewer integration detected (${nativeAsset.marker}). No patch needed.`,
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

  const nativeClient = detectNativeIntegrationInSource(clientSrc)
  const nativeSidebar = detectNativeIntegrationInSource(sidebarSrc)
  if (nativeClient || nativeSidebar) {
    const where = nativeSidebar
      ? `${files.sidebar} (${nativeSidebar})`
      : `${files.client} (${nativeClient})`
    return {
      state: 'already_integrated',
      assetsDir,
      backupDir,
      hasBackup,
      files,
      message: `Native sidebar file viewer integration detected in ${where}. No patch needed.`,
    }
  }

  try {
    patchClientSource(clientSrc)
    patchSidebarSource(sidebarSrc, files.editorPanel)
  } catch (error) {
    return {
      state: error.code === 'already_integrated' ? 'already_integrated' : 'incompatible',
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
  if (status.state === 'already_integrated') {
    return {
      ok: true,
      changed: false,
      state: 'already_integrated',
      needsReload: false,
      assetsDir,
      backupDir,
      files: status.files,
      message: status.message,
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
