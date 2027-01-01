import { createEmptySnapshot } from './workspace-state-codec'
import { it, expect } from 'vitest'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  ensureProjectStateGitExclude,
  writeProjectManifest,
  writeProjectSnapshot,
  getProjectStateFilePath,
  writeStateFile,
} from './workspace-state-storage'

it.each([true, false])(
  'rotates a valid manifest only when preserveCurrent=%s',
  async (preserve) => {
    const dir = await mkdtemp(join(tmpdir(), 'manifest-'))
    try {
      const file = join(dir, 'project.json')
      const manifest = { version: 1 as const, projectId: 'own', createdAt: 1 }
      const original = JSON.stringify({ ...manifest, projectId: 'old' })
      await writeFile(file, original)
      await writeFile(file + '.bak', 'kept')
      await writeProjectManifest(file, manifest, preserve)
      expect(await readFile(file + '.bak', 'utf8')).toBe(preserve ? original : 'kept')
      expect(await readFile(file, 'utf8')).toBe(JSON.stringify(manifest, null, 2))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)
it('preserves V2 bytes and refuses a future primary independently of memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'central-'))
  try {
    const file = join(dir, 'workspace-state.json')
    const v2 = { version: 2, workspaces: {}, localWorkspaces: {} }
    const old = JSON.stringify(v2) + '\n'
    await writeFile(file, old)
    await writeStateFile(file, v2)
    expect(await readFile(file + '.bak', 'utf8')).toBe(old)
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(v2, null, 2))
    const future = '{"version":3}'
    await writeFile(file, future)
    await expect(writeStateFile(file, v2)).rejects.toThrow('较新版本')
    expect(await readFile(file, 'utf8')).toBe(future)
    expect(await readFile(file + '.bak', 'utf8')).toBe(old)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps the user rules of an exclude file shared by worktrees saving at once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'exclude-'))
  try {
    const common = join(dir, 'main', '.git')
    const exclude = join(common, 'info', 'exclude')
    await mkdir(join(common, 'info'), { recursive: true })
    const roots = [join(dir, 'main')]
    for (let i = 0; i < 8; i++) {
      const root = join(dir, 'tree' + i)
      const gitDir = join(common, 'worktrees', 'tree' + i)
      await mkdir(root)
      await mkdir(gitDir, { recursive: true })
      await writeFile(join(gitDir, 'commondir'), '../..')
      await writeFile(join(root, '.git'), 'gitdir: ' + gitDir)
      roots.push(root)
    }
    for (let round = 0; round < 10; round++) {
      await writeFile(exclude, '/my-private-notes\n')
      await Promise.all(roots.map(ensureProjectStateGitExclude))
      const lines = (await readFile(exclude, 'utf8')).split('\n')
      expect(lines).toContain('/my-private-notes')
      expect(lines.filter((line) => line === '/.cclink-studio/state/')).toHaveLength(1)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('prunes live terminal records from both central and project files on rewrite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'terminal-tabs-'))
  try {
    const file = join(dir, 'workspace-state.json')
    const snapshot = createEmptySnapshot(dir)
    const terminal = { sessionId: 'pty' }
    const terminalRecord = { outputBuffer: [{ text: 'private-output' }], commandHistory: ['pwd'] }
    snapshot.sections.tabs = {
      activeTabId: 'live',
      tabs: [{ id: 'live', type: 'terminal', terminal, terminalRecord }],
    }
    await writeStateFile(file, {
      version: 2,
      workspaces: { current: snapshot },
      localWorkspaces: {},
    })
    await writeProjectSnapshot(dir, null, 'project', snapshot)
    const central = JSON.parse(await readFile(file, 'utf8')).workspaces.current
    const project = JSON.parse(await readFile(getProjectStateFilePath(dir), 'utf8')).snapshot
    for (const saved of [central, project]) {
      expect(saved.sections.tabs).toEqual({
        activeTabId: 'live',
        tabs: [{ id: 'live', type: 'terminal', terminal }],
      })
    }
    expect(snapshot.sections.tabs).toMatchObject({ tabs: [{ terminalRecord }] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
