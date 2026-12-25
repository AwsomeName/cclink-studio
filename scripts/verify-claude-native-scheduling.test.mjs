import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { auditClaudeNativeScheduling } from './verify-claude-native-scheduling.mjs'

const BASELINE_SDK_TOOLS = [
  'export interface CronCreateInput {}',
  'export interface CronDeleteInput {}',
  'export interface CronListInput {}',
  'export interface RemoteTriggerInput {}',
  'export interface ScheduleWakeupInput {}',
].join('\n')

test('accepts the pinned managed SDK native scheduling surface without package.json dependency', async () => {
  const result = await auditClaudeNativeScheduling()
  assert.equal(result.sdkVersion, '0.3.211')
  assert.deepEqual(result.deniedTools, [
    'CronCreate',
    'CronDelete',
    'CronList',
    'RemoteTrigger',
    'ScheduleWakeup',
  ])
})

test('fails when an SDK tools fixture adds a new scheduling tool', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-scheduling-audit-'))
  const fixturePath = join(directory, 'sdk-tools.d.ts')
  try {
    await writeFile(
      fixturePath,
      `${BASELINE_SDK_TOOLS}\nexport interface RoutineCreateInput {}\n`,
      'utf8',
    )
    await assert.rejects(
      auditClaudeNativeScheduling({ sdkToolsPath: fixturePath }),
      /RoutineCreate/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
