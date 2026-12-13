import { defineConfig } from 'tsup'

// JS only: `tsc --build` writes the declarations next to it.
export default defineConfig({
  entry: ['src/index.ts', 'src/bin.ts'],
  // ESM only: every target loads it, Node 22 included (`require(esm)`).
  format: ['esm'],
  target: 'es2022',
  sourcemap: true,
  treeshake: true,
  // No shared chunks: a chunk has a hash in its name, and an old chunk stays in `dist`.
  splitting: false,
})
