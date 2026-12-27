import ts from 'typescript'
import { it, expect } from 'vitest'
import { mkdtemp, readFile, writeFile, stat, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { ScheduledTaskDefinitionStore } from './scheduled-task-definition-store'

it('keeps definition storage independent of the runner and service, including type imports', async () => {
  const source = await readFile(
    new URL('./scheduled-task-definition-store.ts', import.meta.url),
    'utf8',
  )
  const dependencies = ts.preProcessFile(source).importedFiles.map(({ fileName }) => fileName)
  expect(
    dependencies.filter((name) => /scheduled-task-(agent-runner|service)(\.|$)/.test(name)),
  ).toEqual([])
})

it.each([
  ['prepared', true, false, false],
  ['prepared', true, true, false],
  ['target-written', true, true, false],
  ['source-removed', false, true, false],
  ['source-removed', true, true, true],
  ['target-written', true, false, true],
] as const)(
  'recovers %s from actual bytes (source=%s target=%s conflict=%s)',
  async (phase, source, target, conflict) => {
    const root = await mkdtemp(join(tmpdir(), 'conversion-'))
    try {
      const store = new ScheduledTaskDefinitionStore(root, Date.now, async () => 'w')
      const id = randomUUID()
      const from = '.cclink-studio/scheduled-tasks/' + id + '.json'
      const to = '.cclink-studio/shared/scheduled-tasks/' + id + '.json'
      const journal = join(root, '.cclink-studio/scheduled-task-migrations', id + '.json')
      const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
      const v1 = '{"revision":1}',
        v2 = '{"revision":2}\n'
      for (const path of [journal, join(root, from), join(root, to)])
        await mkdir(dirname(path), { recursive: true })
      if (source) await writeFile(join(root, from), v1)
      if (target) await writeFile(join(root, to), conflict ? v2.trim() : v2)
      await writeFile(
        journal,
        JSON.stringify({
          schemaVersion: 1,
          operationId: randomUUID(),
          workspaceId: 'w',
          taskId: id,
          from: 'local',
          to: 'shared',
          sourceRelativePath: from,
          targetRelativePath: to,
          sourceBackupRelativePath:
            '.cclink-studio/scheduled-task-migrations/' + id + '.source.bak',
          sourceRevision: 1,
          targetRevision: 2,
          sourceFileSha256: hash(v1),
          targetFileSha256: hash(v2),
          createdAt: 1,
          phase,
        }),
      )
      await expect(store.inspectDefinitions(root)).rejects.toThrow('待处理转换')
      const result = await store.readDefinitions(root)
      const exists = (path: string) =>
        stat(path).then(
          () => true,
          () => false,
        )
      expect(result.issues.some((i) => i.kind === 'migration-conflict')).toBe(conflict)
      expect(await exists(journal)).toBe(conflict)
      expect(await exists(join(root, from))).toBe(source && (!target || conflict))
      expect(await exists(join(root, to))).toBe(target)
      if (target && !conflict) expect(await readFile(join(root, to), 'utf8')).toBe(v2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
