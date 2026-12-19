// Separate candidate build. The normal configuration does not import this file.
import config from '../../electron.vite.config'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  ...config,
  main: {
    ...config.main,
    define: { ...config.main?.define, __STUDIO_ISOLATED_VIEW_AUTOMATION__: 'true' },
  },
})
