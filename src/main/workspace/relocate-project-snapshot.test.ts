import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, cp, mkdir, mkdtemp, realpath, rename, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

let mockHomeDir = tmpdir()
let mockUserDataDir = tmpdir()

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'home') return mockHomeDir
      if (name === 'userData') return mockUserDataDir
      return tmpdir()
    },
  },
}))

import {
  rebaseLocalPath,
  rebaseMovedProjectSections,
  rebaseProjectConversations,
} from './relocate-project-snapshot'
import { WorkspaceStateService } from './workspace-state-service'

describe('relocate-project-snapshot helpers', () => {
  it('rebases local paths only within the exact old root boundary', () => {
    expect(rebaseLocalPath('/u/old', '/u/old', '/u/new')).toBe('/u/new')
    expect(rebaseLocalPath('/u/old/docs/a.md', '/u/old', '/u/new')).toBe('/u/new/docs/a.md')
    expect(rebaseLocalPath('/u/old-other/a.md', '/u/old', '/u/new')).toBe('/u/old-other/a.md')
  })

  it('rebases tabs, fileTree, and editorDrafts for a moved project', () => {
    const sections = rebaseMovedProjectSections(
      {
        tabs: {
          activeTabId: 't1',
          tabs: [
            {
              id: 't1',
              type: 'editor',
              filePath: '/u/old/notes.md',
              workspaceRef: { kind: 'local', path: '/u/old' },
            },
            {
              id: 't2',
              type: 'conversation',
              workspaceRef: { kind: 'local', path: '/u/old' },
              conversation: {
                runtime: { location: 'local', workspaceRef: { kind: 'local', path: '/u/old' } },
              },
            },
          ],
        },
        fileTree: {
          expandedPaths: ['/u/old', '/u/old/sub'],
          selectedPath: '/u/old/notes.md',
        },
        editorDrafts: {
          files: {
            '/u/old/notes.md': { path: '/u/old/notes.md', dirty: true },
            'virtual:1': { path: 'virtual:1', dirty: true },
          },
          markdownViewStates: {
            '/u/old/notes.md': { scrollTop: 42, updatedAt: 1 },
          },
        },
      },
      '/u/old',
      '/u/new',
    )
    expect(sections.tabs).toMatchObject({
      tabs: [
        { filePath: '/u/new/notes.md', workspaceRef: { kind: 'local', path: '/u/new' } },
        {
          workspaceRef: { kind: 'local', path: '/u/new' },
          conversation: {
            runtime: { workspaceRef: { kind: 'local', path: '/u/new' } },
          },
        },
      ],
    })
    expect(sections.fileTree).toEqual({
      expandedPaths: ['/u/new', '/u/new/sub'],
      selectedPath: '/u/new/notes.md',
    })
    expect(sections.editorDrafts).toEqual({
      files: {
        '/u/new/notes.md': { path: '/u/new/notes.md', dirty: true },
        'virtual:1': { path: 'virtual:1', dirty: true },
      },
      markdownViewStates: {
        '/u/new/notes.md': { scrollTop: 42, updatedAt: 1 },
      },
    })
  })

  it('rebases verified project conversations and records their previous local paths', () => {
    const result = rebaseProjectConversations(
      {
        conversations: {
          c1: {
            id: 'c1',
            title: '历史会话',
            runtime: { location: 'local', workspaceRef: { kind: 'local', path: '/u/old' } },
          },
          c2: {
            id: 'c2',
            title: '新会话',
            runtime: { location: 'local', workspaceRef: { kind: 'local', path: '/u/new' } },
          },
        },
        conversationOrder: ['c1', 'c2'],
        activeConversationId: 'c1',
      },
      '/u/new',
    )
    expect(result.relocatedFromPaths).toEqual(['/u/old'])
    expect(
      (result.assembled.conversations.c1.runtime as { workspaceRef: { path: string } }).workspaceRef
        .path,
    ).toBe('/u/new')
  })
})

describe('WorkspaceStateService moved/renamed project conversation recovery', () => {
  let rootDir: string
  let oldPath: string

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'cclink-relocate-')))
    mockHomeDir = rootDir
    mockUserDataDir = join(rootDir, 'userData')
    oldPath = join(rootDir, 'original-research')
    await mkdir(mockUserDataDir, { recursive: true })
    await mkdir(oldPath, { recursive: true })
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('rebases conversations, tabs, and fileTree when a project folder is renamed', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          'conv-1': {
            id: 'conv-1',
            title: '原始分析',
            createdAt: 100,
            updatedAt: 200,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: oldPath },
            },
            messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          },
        },
        conversationOrder: ['conv-1'],
        activeConversationId: 'conv-1',
      },
      'local:user',
    )
    await service.setSection(
      oldPath,
      'tabs',
      {
        activeTabId: 'tab-1',
        tabs: [
          {
            id: 'tab-1',
            type: 'editor',
            filePath: join(oldPath, 'doc.md'),
            workspaceRef: { kind: 'local', path: oldPath },
          },
        ],
      },
      'local:user',
    )

    const newPath = join(rootDir, 'renamed-research')
    await rename(oldPath, newPath)
    const resolvedNew = await realpath(newPath)

    const snapshot = await service.getSnapshot(resolvedNew, 'local:user')
    const agentSection = snapshot.sections.agentConversations as {
      conversations: Record<string, { runtime: { workspaceRef: { kind: string; path: string } } }>
      conversationOrder: string[]
    }
    expect(agentSection.conversationOrder).toEqual(['conv-1'])
    expect(agentSection.conversations['conv-1'].runtime.workspaceRef).toEqual({
      kind: 'local',
      path: resolvedNew,
    })
    expect(snapshot.relocatedFromPaths).toContain(oldPath)
    expect(snapshot.sections.tabs).toMatchObject({
      tabs: [
        {
          filePath: join(resolvedNew, 'doc.md'),
          workspaceRef: { kind: 'local', path: resolvedNew },
        },
      ],
    })
  })

  it('recovers original conversations even after the renamed folder was already opened once with a new empty chat', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          'conv-old': {
            id: 'conv-old',
            title: '历史研究对话',
            createdAt: 100,
            updatedAt: 200,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: oldPath },
            },
            messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'important' }] }],
          },
        },
        conversationOrder: ['conv-old'],
        activeConversationId: 'conv-old',
      },
      'local:user',
    )

    const newPath = join(rootDir, 'bio-research')
    await rename(oldPath, newPath)
    const resolvedNew = await realpath(newPath)

    // Simulate previous buggy version overwriting state/<owner>.json index with only a fresh chat
    await service.setSection(
      resolvedNew,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          'conv-fresh': {
            id: 'conv-fresh',
            title: '新会话',
            createdAt: 500,
            updatedAt: 500,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: resolvedNew },
            },
            messages: [],
          },
        },
        conversationOrder: ['conv-fresh'],
        activeConversationId: 'conv-fresh',
      },
      'local:user',
    )

    // Reopening must still discover conv-old from split storage and rebase its workspaceRef to resolvedNew
    const recovered = await service.getSnapshot(resolvedNew, 'local:user')
    const section = recovered.sections.agentConversations as {
      conversations: Record<string, { runtime: { workspaceRef: { path: string } } }>
      conversationOrder: string[]
    }
    expect(section.conversationOrder).toContain('conv-old')
    expect(section.conversations['conv-old'].runtime.workspaceRef.path).toBe(resolvedNew)
    expect(recovered.relocatedFromPaths).toContain(oldPath)
  })

  it('does not inherit or rebase conversations when a project folder is copied while the original still exists', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          'conv-1': {
            id: 'conv-1',
            title: '原项目会话',
            createdAt: 100,
            updatedAt: 200,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: oldPath },
            },
            messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'secret' }] }],
          },
        },
        conversationOrder: ['conv-1'],
        activeConversationId: 'conv-1',
      },
      'local:user',
    )

    const copiedPath = join(rootDir, 'copied-research')
    await cp(oldPath, copiedPath, { recursive: true })
    const resolvedCopy = await realpath(copiedPath)

    const snapshot = await service.getSnapshot(resolvedCopy, 'local:user')
    const section = snapshot.sections.agentConversations as
      | { conversations?: Record<string, unknown> }
      | undefined
    expect(section?.conversations ?? {}).toEqual({})
  })

  it('persists rebased conversations and never reports a recreated directory at the old path as relocatedFromPaths', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          'conv-1': {
            id: 'conv-1',
            title: '历史研究',
            createdAt: 100,
            updatedAt: 200,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: oldPath },
            },
            messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          },
        },
        conversationOrder: ['conv-1'],
        activeConversationId: 'conv-1',
      },
      'local:user',
    )

    const newPath = join(rootDir, 'moved-research')
    await rename(oldPath, newPath)
    const resolvedNew = await realpath(newPath)

    // First open at newPath persists rebased conversation body to disk and reports missing oldPath
    const first = await service.getSnapshot(resolvedNew, 'local:user')
    expect(first.relocatedFromPaths).toEqual([oldPath])

    // User later creates a brand-new project at the old path
    await mkdir(oldPath, { recursive: true })

    // Reopening newPath must NOT report oldPath in relocatedFromPaths (so the new project at oldPath is never evicted)
    const second = await service.getSnapshot(resolvedNew, 'local:user')
    expect(second.relocatedFromPaths).toBeUndefined()
    const section = second.sections.agentConversations as {
      conversations: Record<string, { runtime: { workspaceRef: { path: string } } }>
    }
    expect(section.conversations['conv-1'].runtime.workspaceRef.path).toBe(resolvedNew)
  })

  it('recognizes persisted projectStrip paths for missing-directory checks', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: [oldPath],
        recentWorkspaceRefs: [{ kind: 'local', path: join(rootDir, 'recent-missing') }],
      },
      null,
    )
    expect(service.isPersistedProjectStripPath(oldPath)).toBe(true)
    expect(service.isPersistedProjectStripPath(join(rootDir, 'recent-missing'))).toBe(true)
    expect(service.isPersistedProjectStripPath(join(rootDir, 'unlisted'))).toBe(false)
  })

  it('rebases editorDrafts, tabs, and conversations when merging a moved project central fallback', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    // Initial writable write creates project.json + project state under oldPath
    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: {
          c1: {
            id: 'c1',
            title: '原会话',
            createdAt: 100,
            updatedAt: 100,
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'codex',
              workspaceRef: { kind: 'local', path: oldPath },
            },
            messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'first' }] }],
          },
        },
        conversationOrder: ['c1'],
        activeConversationId: 'c1',
      },
      'local:user',
    )

    // Make .cclink-studio/state read-only so newer conversations + dirty drafts land in central fallback
    const stateDir = join(oldPath, '.cclink-studio', 'state')
    await chmod(stateDir, 0o555)
    try {
      await service.setSection(
        oldPath,
        'agentConversations',
        {
          schemaVersion: 2,
          conversations: {
            c2: {
              id: 'c2',
              title: 'fallback 会话',
              createdAt: 200,
              updatedAt: 200,
              runtime: {
                location: 'local',
                transport: 'local',
                backend: 'codex',
                workspaceRef: { kind: 'local', path: oldPath },
              },
              messages: [{ id: 'm2', role: 'user', content: [{ type: 'text', text: 'second' }] }],
            },
          },
          conversationOrder: ['c1', 'c2'],
          activeConversationId: 'c2',
        },
        'local:user',
      )
      await service.setSection(
        oldPath,
        'editorDrafts',
        {
          files: {
            [join(oldPath, 'draft.md')]: {
              path: join(oldPath, 'draft.md'),
              dirty: true,
              currentContent: 'unsaved notes',
            },
          },
          markdownViewStates: {
            [join(oldPath, 'draft.md')]: { scrollTop: 120, updatedAt: 250 },
          },
        },
        'local:user',
      )
    } finally {
      await chmod(stateDir, 0o755)
    }

    const newPath = join(rootDir, 'moved-from-fallback')
    await rename(oldPath, newPath)
    const resolvedNew = await realpath(newPath)

    const restored = await service.getSnapshot(resolvedNew, 'local:user')
    const agent = restored.sections.agentConversations as {
      conversations: Record<string, { runtime: { workspaceRef: { path: string } } }>
      conversationOrder: string[]
    }
    expect(agent.conversationOrder).toEqual(expect.arrayContaining(['c1', 'c2']))
    expect(agent.conversations.c1.runtime.workspaceRef.path).toBe(resolvedNew)
    expect(agent.conversations.c2.runtime.workspaceRef.path).toBe(resolvedNew)
    expect(restored.sections.editorDrafts).toEqual({
      files: {
        [join(resolvedNew, 'draft.md')]: {
          path: join(resolvedNew, 'draft.md'),
          dirty: true,
          currentContent: 'unsaved notes',
        },
      },
      markdownViewStates: {
        [join(resolvedNew, 'draft.md')]: { scrollTop: 120, updatedAt: 250 },
      },
    })
  })
})
