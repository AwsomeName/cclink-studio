import { defineConfig, mergeConfig } from 'vitest/config'
import config from '../../vitest.config'

export default mergeConfig(
  config,
  defineConfig({
    test: {
      projects: ['on-demand', 'legacy-cdp'].map((name) => ({
        extends: true as const,
        define: { __STUDIO_TEST_LEGACY_CDP__: JSON.stringify(name === 'legacy-cdp') },
        test: { name },
      })),
    },
  }),
)
