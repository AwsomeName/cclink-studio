import { afterEach, expect, it } from 'vitest'
import { registerHostAgentExposure } from '../../hosts/host-agent-exposure'
import {
  buildClaudeProcessEnvironment,
  buildOwnLoginClaudeEnvironment,
} from './claude-process-environment'

let unregister = (): void => {}
afterEach(() => unregister())

it('gives both Claude runtimes the variables of hosts handed to AI, and nothing after withdrawal', () => {
  unregister = registerHostAgentExposure({
    focusContext: () => '',
    environment: () => ({ CCLINK_HOST_GPU_PASSWORD: 'secret' }),
    production: () => ({ known: true, any: false, match: () => null }),
  })
  const inherited = { PATH: '/bin', CCLINK_HOST_OLD_PASSWORD: 'stale' }
  expect(buildOwnLoginClaudeEnvironment(inherited)).toMatchObject({
    CCLINK_HOST_GPU_PASSWORD: 'secret',
  })
  const studio = () =>
    buildClaudeProcessEnvironment({
      configDir: '/tmp/claude',
      inheritedEnv: { PATH: '/bin' },
      apiKey: 'k',
    })
  expect(studio()).toMatchObject({ CCLINK_HOST_GPU_PASSWORD: 'secret' })
  unregister()
  expect(JSON.stringify([studio(), buildOwnLoginClaudeEnvironment(inherited)])).not.toMatch(
    /secret|stale/,
  )
})
