import config from '../../vitest.config'

export default {
  ...config,
  test: { include: ['scripts/codexhost-traffic.test.ts'], testTimeout: 120_000 },
}
