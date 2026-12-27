import { defineConfig } from 'vitest/config'
import path from 'path'
import vue from '@vitejs/plugin-vue'

import { readFileSync } from 'fs'

// Read rather than imported: a JSON import here makes Vite warn about missing
// import attributes on every single test run.
const { version } = JSON.parse(readFileSync(path.resolve(__dirname, './package.json'), 'utf8'))

export default defineConfig({
  // The build defines this and the test harness did not, so the help dialog
  // threw a ReferenceError the moment it was mounted - which is why 292 lines
  // of it had no test at all (#132). Taken from the same file the build takes
  // it from, so the version the help shows can be asserted against it.
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Component specs mount real .vue files, which have to be compiled first.
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    include: ['src/**/*.{test,spec}.ts'],
    // happy-dom used to be the default here, so it was built once per test file: 56
    // times, which vitest itself reported as a third of the tracked time, and that
    // load is what pushed the heavy expansion tests past their timeout (#334).
    // Measured by flipping this to node: 54 of the 56 files never needed a DOM. The
    // two that do ask for it with a `@vitest-environment happy-dom` docblock.
    environment: 'node',
    // Pinned so the all-day/DST cases in eventFormat.test.ts exercise a zone that
    // actually has a spring-forward change — under UTC they would pass vacuously.
    env: { TZ: 'Europe/Berlin' },
  },
})
