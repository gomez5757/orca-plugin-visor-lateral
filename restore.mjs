import { readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

function replace(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, bytes, { flag: 'wx' })
    if (!readFileSync(temp).equals(bytes)) throw new Error('Verification failed')
    renameSync(temp, file)
  } finally {
    try { unlinkSync(temp) } catch {}
  }
}

// Verify the whole plan before writing and recheck each file just before replacing it.
export function restoreFiles(plan) {
  const done = []
  function check({ file, before }) {
    if (!readFileSync(file).equals(before)) throw new Error('File changed during restore')
  }
  plan.forEach(check)
  try {
    for (const step of plan) {
      check(step)
      if (step.before.equals(step.after)) continue
      replace(step.file, step.after)
      done.push(step)
      if (!readFileSync(step.file).equals(step.after)) throw new Error('Restore failed')
    }
    return done.length
  } catch (error) {
    const failures = []
    for (const step of done.reverse()) {
      try {
        check({ file: step.file, before: step.after })
        replace(step.file, step.before)
      } catch { failures.push(step.file) }
    }
    if (failures.length) throw new Error('Manual recovery required: ' + failures.join(', '))
    throw error
  }
}
