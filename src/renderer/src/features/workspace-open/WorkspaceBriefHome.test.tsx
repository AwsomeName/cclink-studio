// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useCommandStore } from '../../stores/command-store'
import { WorkspaceBriefHome } from './WorkspaceBriefHome'
import { briefDrafts, protectBriefDraft } from './workspace-brief-draft'
import type { WorkspaceBriefSnapshot } from '@shared/workspace-brief'

vi.mock('./diary-files', () => ({ revealInFileTree: vi.fn() }))
import { revealInFileTree } from './diary-files'

vi.mock('../../components/sidebar/FileTree', () => ({ openFileTreeNode: vi.fn() }))
afterEach(() => {
  briefDrafts.clear()
  vi.unstubAllGlobals()
})
it.each(['missing', 'saved'] as const)(
  'from %s places AI output in the form, restores a draft and writes only on explicit save',
  async (status) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const snapshot: WorkspaceBriefSnapshot = {
      brief: status === 'missing' ? null : { version: 1, summary: '', facts: [] },
      workspaceKey: '/demo',
      status,
      gitMode: 'git-local',
      revision: null,
      resolvedPaths: {},
    }
    const proposal = { version: 1, summary: '电源板原型', facts: [] }
    const saveBrief = vi.fn(async () => ({ ...snapshot, status: 'saved', brief: proposal }))
    const getBrief = vi.fn(async () =>
      saveBrief.mock.calls.length ? { ...snapshot, status: 'saved', brief: proposal } : snapshot,
    )
    vi.stubGlobal('cclinkStudio', {
      fs: { getHomePath: async () => '/home/user' },
      workspaceState: {
        generateBrief: vi.fn(async () => proposal),
        saveBrief,
        getBrief,
        onBriefChanged: () => () => {},
      },
    })
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    const click = async (label: string) => {
      const button = [...el.querySelectorAll('button')].find((b) => b.textContent === label)
      expect(button).toBeDefined()
      await act(async () => button!.click())
    }
    try {
      await act(async () =>
        root.render(
          <WorkspaceBriefHome
            workspace={{ kind: 'local', path: '/demo' }}
            name="电源"
            electronics
          />,
        ),
      )
      await click('写说明')
      expect(el.querySelectorAll('.brief-input-row')).toHaveLength(0)
      await click('＋ 添加资料')
      expect(el.querySelectorAll('.brief-input-row')).toHaveLength(1)
      const field = el.querySelector('textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          field,
          '手写说明',
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('AI 提炼草稿')
      expect(el.querySelector('textarea')?.value).toBe('电源板原型')
      expect(saveBrief).not.toHaveBeenCalled()
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          field,
          '再次手写',
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('AI 提炼草稿')
      await click('AI 提炼草稿')
      await act(async () => root.render(null))
      await act(async () =>
        root.render(
          <WorkspaceBriefHome
            workspace={{ kind: 'local', path: '/demo' }}
            name="电源"
            electronics
          />,
        ),
      )
      await click('恢复原草稿')
      expect(el.querySelector('textarea')?.value).toBe('再次手写')
      await click('AI 提炼草稿')
      for (const prefix of ['- ', '# ', '\x60\x60\x60', '![']) {
        proposal.summary = '第一行\n' + prefix + '示例'
        await click('AI 提炼草稿')
        await click('保存')
        expect(el.querySelector('[role=status]')?.textContent).toContain('行首不能使用 Markdown')
        expect(saveBrief).not.toHaveBeenCalled()
      }
      proposal.summary = '电源板原型'
      await click('AI 提炼草稿')
      for (const reason of ['原说明不可写或已变更，请重新加载', 'Git 操作失败：secret-data']) {
        saveBrief.mockRejectedValueOnce(
          new Error("Error invoking remote method 'saveBrief': Error: " + reason),
        )
        await click('保存')
        expect(el.querySelector('[role=status]')?.textContent).toBe(
          reason.startsWith('Git')
            ? '保存失败，请检查 Git 状态、写入权限或外部修改后重试。'
            : reason,
        )
      }
      if (status === 'saved') {
        let complete!: () => void
        saveBrief.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              complete = () =>
                resolve({ ...snapshot, status: 'saved', revision: 'a'.repeat(64), brief: proposal })
            }),
        )
        await click('保存')
        await act(async () => root.render(null))
        await act(async () =>
          root.render(
            <WorkspaceBriefHome
              workspace={{ kind: 'local', path: '/demo' }}
              name="电源"
              electronics
            />,
          ),
        )
        const current = el.querySelector('textarea')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
            current,
            '第二版',
          )
          current.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => complete())
        expect(current.value).toBe('第二版')
        vi.stubGlobal('confirm', () => true)
        await act(async () => protectBriefDraft('/demo'))
        expect(saveBrief).toHaveBeenLastCalledWith(
          expect.objectContaining({
            brief: expect.objectContaining({ summary: '第二版' }),
            revision: 'a'.repeat(64),
          }),
        )
        return
      }
      await click('保存')
      expect(saveBrief).toHaveBeenCalledWith({
        workspacePath: '/demo',
        brief: proposal,
        revision: null,
        expectedGitMode: 'git-local',
        tracked: false,
      })
      expect(el.querySelector('.brief-summary')?.textContent).toBe('电源板原型')
      expect(el.textContent).not.toContain('AI 提炼草稿')
      expect(el.querySelector('nav')?.textContent).toContain('生产检查')
    } finally {
      await act(async () => root.unmount())
      el.remove()
    }
  },
)

it('keeps the draft and cancels switching when an empty tracked brief is declined', async () => {
  briefDrafts.set('/demo', {
    value: { version: 1, summary: ' ', facts: [] },
    dirty: true,
    expectedGitMode: 'git-tracked',
    tracked: true,
    revision: null,
  })
  const saveBrief = vi.fn()
  vi.stubGlobal('cclinkStudio', { workspaceState: { saveBrief } })
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false))
  await expect(protectBriefDraft('/demo')).rejects.toThrow('已取消切换')
  expect(briefDrafts.has('/demo')).toBe(true)
  expect(saveBrief).not.toHaveBeenCalled()
})

it('shows the inaccessible workspace reason and reloads to the missing brief state', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const message = '远端工作空间路径不存在或不可访问'
  const readFile = vi
    .fn()
    .mockResolvedValueOnce({
      success: false,
      remoteError: { code: 'REMOTE_WORKSPACE_NOT_FOUND', message },
    })
    .mockResolvedValueOnce({
      success: false,
      remoteError: { code: 'REMOTE_FILE_NOT_FOUND', message: '找不到说明' },
    })
  vi.stubGlobal('cclinkStudio', { remote: { readFile } })
  const el = document.createElement('div')
  const root = createRoot(el)
  try {
    await act(async () =>
      root.render(
        <WorkspaceBriefHome
          workspace={{
            kind: 'remote',
            transport: 'codexhost',
            endpointId: 'mac',
            workspaceId: '/w',
            path: '/w',
          }}
          name="远程项目"
          electronics={false}
        />,
      ),
    )
    expect(el.textContent).toContain(message)
    await act(async () =>
      [...el.querySelectorAll('button')].find((b) => b.textContent === '重新加载')!.click(),
    )
    expect(readFile).toHaveBeenCalledTimes(2)
    expect(el.textContent).not.toMatch(/重新加载|找不到说明|不可访问/)
  } finally {
    await act(async () => root.unmount())
  }
})

it('treats a generic CCLink missing-file failure as an unwritten brief', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fail = (message: string) => ({
    success: false,
    error: message,
    remoteError: { code: 'REMOTE_FILE_FAILED', message },
  })
  for (const [message, shown] of [
    ["ENOENT: no such file or directory, open '/w/.cclink-studio/workspace-brief.json'", false],
    ['文件不存在', false],
    ['连接已断开', true],
  ] as const) {
    vi.stubGlobal('cclinkStudio', {
      remote: { readFile: vi.fn().mockResolvedValue(fail(message)) },
    })
    const el = document.createElement('div')
    const root = createRoot(el)
    try {
      await act(async () =>
        root.render(
          <WorkspaceBriefHome
            workspace={{
              kind: 'remote',
              transport: 'cclink',
              endpointId: 'mac',
              workspaceId: '/w',
              path: '/w',
            }}
            name="远程项目"
            electronics={false}
          />,
        ),
      )
      expect(el.textContent!.includes('重新加载')).toBe(shown)
    } finally {
      await act(async () => root.unmount())
    }
  }
})

it('dispatches the registered new conversation command from the CodexHost home', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    remote: { readFile: async () => ({ success: false, error: 'ENOENT' }) },
  })
  const execute = vi
    .spyOn(useCommandStore.getState(), 'executeCommand')
    .mockResolvedValue({ ok: true })
  const el = document.createElement('div')
  const root = createRoot(el)
  try {
    await act(async () =>
      root.render(
        <WorkspaceBriefHome
          workspace={{
            kind: 'remote',
            transport: 'codexhost',
            endpointId: 'mac',
            workspaceId: '/w',
            path: '/w',
          }}
          name="远程项目"
          electronics={false}
        />,
      ),
    )
    await act(async () =>
      [...el.querySelectorAll('button')].find((b) => b.textContent === '新建会话')!.click(),
    )
    expect(execute).toHaveBeenCalledWith('agent.newConversation', { source: 'toolbar' })
  } finally {
    execute.mockRestore()
    await act(async () => root.unmount())
  }
})

it.each([
  ['local', 16384],
  ['remote', 16384],
  ['remote', 16385],
] as const)(
  'resolves the local directory or checks the remote UTF-8 limit (%s, %i bytes)',
  async (kind, size) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const workspace =
      kind === 'local'
        ? { kind, path: '/w' }
        : {
            kind,
            transport: 'codexhost' as const,
            endpointId: 'mac',
            workspaceId: '/w',
            path: '/w',
          }
    const brief = {
      version: 1,
      summary: '项目',
      facts: [
        { id: '1', label: '目录', value: './docs/' },
        { id: '2', label: '越界', value: './../docs/' },
      ],
    }
    const json = JSON.stringify(brief)
    const content = json + ' '.repeat(size - new TextEncoder().encode(json).length)
    expect(content.length).toBeLessThan(16384)
    vi.stubGlobal('cclinkStudio', {
      fs: { getHomePath: async () => '/home/user' },
      workspaceState: {
        getBrief: async () => ({ brief, status: 'saved', resolvedPaths: { './docs/': 'dir' } }),
        onBriefChanged: () => () => {},
      },
      remote: {
        readFile: async () => ({ success: true, file: { content, complete: true } }),
        listFileTree: async ({ path }: { path: string }) => ({
          success: true,
          tree: { path, children: [{ name: 'docs', path: '/w/docs', type: 'directory' }] },
        }),
      },
    })
    const el = document.createElement('div')
    const root = createRoot(el)
    try {
      await act(async () =>
        root.render(<WorkspaceBriefHome workspace={workspace} name="项目" electronics={false} />),
      )
      if (kind === 'local') {
        const button = el.querySelector<HTMLButtonElement>('.brief-path')!
        await act(async () => button.click())
        expect(revealInFileTree).toHaveBeenCalledWith('/w/docs')
      } else if (size === 16384) {
        expect([...el.querySelectorAll('.brief-path')].map((el) => el.textContent)).toEqual([
          './docs/',
        ])
        expect(el.querySelector('.brief-summary')?.textContent).toBe('项目')
      } else expect(el.textContent).toContain('项目说明文件格式有误')
    } finally {
      await act(async () => root.unmount())
    }
  },
)
