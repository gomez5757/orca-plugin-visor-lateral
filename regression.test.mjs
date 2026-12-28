import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync as write, readFileSync as read, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { revertPatch } from './patcher.mjs'

const root = mkdtempSync(join(tmpdir(), 'restore-test-'))
const hash = data => createHash('sha256').update(data).digest('hex')
const assetsDir = join(root, 'app.asar.unpacked/out/renderer/assets')
const backupsRoot = join(root, 'backups')
const backupDir = join(backupsRoot, 'unknown')
const side = true
const originals = side ? join(backupDir, 'originals') : backupDir
const opt = { assetsDir, backupDir, resourcesDir: root, backupsRoot }
const keys = side ? ['client', 'sidebar'] : ['notices', 'client']
const files = {}
try {
  for (const dir of [originals, assetsDir]) mkdirSync(dir, { recursive: true })
  for (const key of keys) {
    const name = key + '.js'
    files[key] = { name, originalSha256: hash('base'), patchedSha256: hash('edited') }
    write(join(originals, name), 'base')
    write(join(assetsDir, name), 'edited')
  }
  write(join(backupDir, 'manifest.json'), JSON.stringify({ files }))
  const first = join(assetsDir, files[keys[0]].name)
  const second = join(originals, files[keys[1]].name)
  const reject = () => {
    if (side) assert.throws(() => revertPatch(opt))
    else assert.equal(revertPatch(opt).ok, false)
  }
  write(second, 'broken')
  reject()
  assert.equal(read(first, 'utf8'), 'edited')
  write(second, 'base')
  const later = '/*orca-visor-lateral:v1*/later'
  write(first, later)
  reject()
  assert.equal(read(first, 'utf8'), later)
  write(first, 'edited')
  assert.equal(revertPatch(opt).changed, true)
  assert.equal(read(first, 'utf8'), 'base')
  assert.equal(revertPatch(opt).changed, false)
} finally {
  rmSync(root, { recursive: true, force: true })
}
