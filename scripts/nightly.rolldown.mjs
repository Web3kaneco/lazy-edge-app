// Bundles scripts/nightly.ts for `npm run nightly`, with the @shared alias the
// app's own build uses.
import { resolve } from 'node:path'

export default {
  input: resolve(import.meta.dirname, 'nightly.ts'),
  platform: 'node',
  resolve: { alias: { '@shared': resolve(import.meta.dirname, '../src/shared') } },
  output: { file: resolve(import.meta.dirname, '../node_modules/.cache/nightly/nightly.mjs'), format: 'esm' }
}
