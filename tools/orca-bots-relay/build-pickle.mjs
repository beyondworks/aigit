import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const [bundlePath, outputPath] = process.argv.slice(2)
if (!bundlePath || !outputPath) {
  process.stderr.write('Usage: node build-pickle.mjs COMMON_RELAY_MJS NEW_PICKLE_RELAY_MJS\n')
  process.exit(2)
}
const bundle = readFileSync(bundlePath)
const expected = '29065a43e37acb95925c0592aa6c448f0353c3fb053bbc26524a64dedd6b7bbb'
if (createHash('sha256').update(bundle).digest('hex') !== expected) {
  throw new Error('Common relay bundle does not match the recovered Muse/Dots baseline')
}
const transportEnd = bundle.indexOf('\nasync function runStatus() {')
if (transportEnd < 0) throw new Error('Missing common relay entry-point boundary')
const transport = bundle.subarray(0, transportEnd)
const entry = readFileSync(new URL('./pickle/relay.mjs', import.meta.url))
writeFileSync(outputPath, Buffer.concat([transport, Buffer.from('\n\n'), entry]), { flag: 'wx', mode: 0o600 })
