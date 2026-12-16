// Bundles scripts/weekend.ts for `npm run weekend`, with the @shared alias the
// app's own build uses.
import { resolve } from 'node:path'

export default {
  input: resolve(import.meta.dirname, 'weekend.ts'),
  platform: 'node',
  resolve: { alias: { '@shared': resolve(import.meta.dirname, '../src/shared') } },
  output: { file: resolve(import.meta.dirname, '../node_modules/.cache/weekend/weekend.mjs'), format: 'esm' }
}
