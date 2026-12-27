import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('..', import.meta.url))
const debug = process.argv.includes('--debug')
const args = ['build', '--locked', '--message-format=json-render-diagnostics']
if (!debug) args.push('--release')
const output = execFileSync('cargo', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 << 20 })
const artifact = output.trim().split('\n').map(line => JSON.parse(line))
  .find(row => row.reason === 'compiler-artifact' && row.target.name === 'agent_memory_core' && row.target.kind.includes('cdylib'))
const library = artifact?.filenames.find(file => /\.(dylib|dll|so)$/.test(file))
if (!library) throw new Error('Cargo did not produce the agent-memory native library')
const dir = join(cwd, 'native')
mkdirSync(dir, { recursive: true })
const destination = join(dir, `${process.platform}-${process.arch}.node`)
// Cargo may target a different architecture than Node (e.g. under Rosetta).
// Test the actual library before atomically replacing a running host's addon.
const staging = mkdtempSync(join(dir, '.build-'))
try {
  const candidate = join(staging, 'candidate.node')
  copyFileSync(library, candidate)
  execFileSync(process.execPath, ['--input-type=commonjs', '-e', `
    const addon = require(process.argv[1])
    for (const name of ['call', 'Request', 'RecallState']) {
      if (typeof addon[name] !== 'function') throw Error('Missing native export: ' + name)
    }
    JSON.parse(addon.call('recall.defaults', 'null'))
  `, candidate], { stdio: 'inherit', timeout: 10000 })
  renameSync(candidate, destination)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
