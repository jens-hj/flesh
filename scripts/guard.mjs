// Ends what a test started, however the test itself ends: finished, failed, interrupted or killed.
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Waits until the test closes its end of the pipe, which the system does for a test that was killed. Everything that has
// the folder in its environment or its command line belongs to the test, also what a daemon started in a group of its own.
const WATCH = `
cat >/dev/null
for signal in TERM KILL; do
  for p in $(grep -lsF -- "$1" /proc/[0-9]*/cmdline /proc/[0-9]*/environ | cut -d/ -f3 | sort -u); do
    [ "$p" = "$$" ] || kill -$signal "$p" 2>/dev/null
  done
  [ $signal = TERM ] && sleep 0.5
done
i=0
while [ -e "$1" ] && [ $i -lt 20 ]; do rm -rf -- "$1" 2>/dev/null; i=$((i+1)); [ -e "$1" ] && sleep 0.1; done
`

/** Guards `dir`, a folder made for this test alone. Returns a function that ends everything and removes the folder. */
export function guard(dir) {
  if (!/\/flesh-[^/]+$/.test(dir)) throw Error(`Not a folder of a test: ${dir}`)
  const w = spawn('sh', ['-c', WATCH, 'guard', dir], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
  const gone = new Promise(r => w.once('exit', r))
  w.stdin.on('error', () => {})
  const end = () => { w.stdin.end(); return gone }
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => end().then(() => process.exit(1)))
  return end
}

/** Call this before the first start of a daemon in `home`. It throws if FLESH data is there already: a test never takes the
 *  drafts, messages or attachments of the user along. Make data up instead, by sending it to the daemon of the test. */
export function onlyMadeUp(home) {
  const no = what => { throw Error(`${what}. A test uses made-up data only, see "Test copies" in AGENTS.md`) }
  if (lstatSync(home).isSymbolicLink() || realpathSync(home) === realpathSync(homedir())) no(`${home} is not a folder of its own`)
  const has = dir => { try { return readdirSync(join(home, dir)) } catch { return [] } }
  for (const dir of ['.config', '.config/flesh', '.cache', '.cache/flesh', '.flesh']) {
    if (existsSync(join(home, dir)) && lstatSync(join(home, dir)).isSymbolicLink()) no(`${dir} leads out of the test`)
  }
  // The key of the test's own daemon is all that may be there
  for (const [dir, fine] of [['.config/flesh', ['mesh']], ['.config/flesh/mesh', ['owner.header']], ['.cache/flesh', []], ['.flesh', []]]) {
    const more = has(dir).filter(name => !fine.includes(name))
    if (more.length) no(`${dir} already holds ${more.join(', ')}`)
  }
}
