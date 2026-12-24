import { defineConfig } from 'tsup'

// JS only: `tsc --build` writes the declarations next to it.
export default defineConfig({
  entry: ['src/index.ts', 'src/bin.ts'],
  // ESM only: every target loads it, Node 22 included (`require(esm)`).
  format: ['esm'],
  target: 'es2022',
  sourcemap: true,
  treeshake: true,
  // A chunk of an earlier build does not stay in the package.
  clean: true,
})
