import { classicEmberSupport, ember, extensions } from '@embroider/vite'
import { babel } from '@rollup/plugin-babel'
import { defineConfig } from 'vite'

// The gateway of the host: the Benchdog server is behind the prefix /api/benchdog.
const PREFIX = '/api/benchdog'
const proxy = {
  [PREFIX]: {
    target: process.env.BENCHDOG_SERVER ?? 'http://127.0.0.1:4600',
    rewrite: path => `/benchdog/api${path.slice(PREFIX.length)}`,
  },
}

export default defineConfig({
  plugins: [classicEmberSupport(), ember(), babel({ babelHelpers: 'runtime', extensions })],
  server: { proxy },
  preview: { proxy },
})
