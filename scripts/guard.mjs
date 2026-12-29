// Ends what a test started, however the test itself ends: finished, failed, interrupted or killed.
import { spawn } from 'node:child_process'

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
