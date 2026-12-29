// V8 compiles on background threads. When such a thread runs out of memory it waits until the main thread has collected
// the garbage, but in `process.exit()` the main thread waits for that thread: Node hangs after about one of 100 runs.
// Tests import this file so that baseline code is made on the main thread.
import { setFlagsFromString } from 'node:v8'

setFlagsFromString('--no-concurrent-sparkplug')
