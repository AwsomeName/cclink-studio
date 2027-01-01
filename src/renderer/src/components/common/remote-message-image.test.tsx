// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { remoteWorkspaceRef, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useConversationFileOpener } from '../../features/agent-conversations/use-conversation-file-opener'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { ConversationMarkdown } from './ConversationMarkdown'
import { useToastStore } from './Toast'

const project = { endpointId: 'device', workspaceId: 'project', path: '/repo' }
const renderFile = vi.fn()
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

function Reply({ owner, source }: { owner: ProjectRef; source: string }) {
  return (
    <ConversationMarkdown
      source={source}
      workspaceKey={
        owner.kind === 'remote' && owner.transport === 'cclink'
          ? remoteAgentComposerKey(owner, 'session')
          : workspaceRefKey(owner)
      }
      onOpenFilePath={useConversationFileOpener(owner)}
    />
  )
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { fs: { renderFile } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useTabStore.setState({ tabs: [], activeTabId: null })
})

afterEach(async () => {
  await React.act(async () => root.unmount())
  host.remove()
  useToastStore.getState().dismiss()
  vi.unstubAllGlobals()
  expect(renderFile).not.toHaveBeenCalled()
})

it('opens a linked local reply as one external HTML preview without switching projects', async () => {
  const owner = { kind: 'local', path: '/我的空间' } as const
  useWorkspaceStore.getState().commitActiveWorkspace(owner)
  const file = '技术研究/交互图解.html'
  const path = '/notes/' + file
  const resolveLocalFile = vi.fn(async () => ({ path, workspacePath: '/notes', size: 20 }))
  Object.assign(window.cclinkStudio.fs, { resolveLocalFile })
  const source = `[图解](研发日记/${file}) [越界](${path})`
  await React.act(async () => root.render(<Reply owner={owner} source={source} />))
  const [link, outside] = host.querySelectorAll<HTMLElement>('.conversation-markdown-file-link')
  await React.act(async () => outside.click())
  expect(resolveLocalFile).not.toHaveBeenCalled()
  expect(useToastStore.getState().message).toContain('不在当前工作空间内')
  for (let i = 0; i < 2; i++) await React.act(async () => link.click())
  expect(resolveLocalFile).toHaveBeenCalledWith('/我的空间/研发日记/' + file, 'identity')
  expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(owner)
  expect(useTabStore.getState().tabs).toMatchObject([
    {
      type: 'browser',
      filePath: path,
      localExternal: true,
      matchedLocalRoot: '/notes',
      workspaceRef: owner,
    },
  ])
})

it.each(['cclink', 'codexhost'] as const)(
  'opens %s reply images in the owning remote tab',
  async (transport) => {
    const owner = remoteWorkspaceRef(project, transport)
    useWorkspaceStore.getState().commitActiveWorkspace(owner)
    useUIStore.getState().setAgentPanelMode('center')
    const source = '![顶栏](/repo/.cache/topbar.png)\n\n[![图](图/示例%201.png?v=2)](readme.md)'
    await React.act(async () => root.render(<Reply owner={owner} source={source} />))
    const [first, second] = host.querySelectorAll<HTMLElement>('.message-image-card')
    expect(first.textContent).toContain('远程图片')
    expect(useTabStore.getState().tabs).toHaveLength(0)
    await React.act(async () => first.click())
    expect(useTabStore.getState().tabs).toMatchObject([
      { type: 'remote-file', workspaceRef: owner, remoteFile: { path: '/repo/.cache/topbar.png' } },
    ])
    expect(useUIStore.getState().agentPanelMode).toBe('right')
    await React.act(async () => first.querySelector('button')!.click())
    expect(useTabStore.getState().tabs).toHaveLength(1)
    await React.act(async () => {
      second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const { tabs, activeTabId } = useTabStore.getState()
    expect(tabs.find((tab) => tab.id === activeTabId)?.remoteFile?.path).toBe('/repo/图/示例 1.png')
  },
)

it.each(['cclink', 'codexhost'] as const)(
  'opens workspace-relative artifact links from a %s reply',
  async (transport) => {
    const owner = remoteWorkspaceRef(project, transport)
    useWorkspaceStore.getState().commitActiveWorkspace(owner)
    const dir = '.cache/agent-artifacts/review'
    const source = [
      `![截图](${dir}/preview.png)`,
      `[交互原型](${dir}/index.html)`,
      `[报告](${dir}/report.pdf)`,
      `[说明](${dir}/使用%20说明.md)`,
    ].join('\n\n')
    await React.act(async () => root.render(<Reply owner={owner} source={source} />))
    const links = host.querySelectorAll<HTMLElement>(
      '.message-image-card, .conversation-markdown-file-link',
    )
    expect(links).toHaveLength(4)
    for (const link of links) await React.act(async () => link.click())
    expect(useTabStore.getState().tabs).toMatchObject(
      ['preview.png', 'index.html', 'report.pdf', '使用 说明.md'].map((file) => ({
        type: 'remote-file',
        workspaceRef: owner,
        remoteFile: { path: `/repo/${dir}/${file}` },
      })),
    )
  },
)

it('keeps remote images scoped when offline, outside the root, or after rebinding', async () => {
  const owner = remoteWorkspaceRef(project, 'codexhost')
  useWorkspaceStore.getState().commitActiveWorkspace(owner)
  const source =
    '![越界](../other.png) ![图](ok.png) ![网页](https://example.org/a.png) ![文档](a.md)'
  await React.act(async () => root.render(<Reply owner={owner} source={source} />))
  const [outside, valid, url, document] = host.querySelectorAll<HTMLElement>('.message-image-card')
  expect(url.textContent).toContain('在浏览器打开')
  expect(url.textContent).not.toContain('在标签页打开')
  expect(document.textContent).not.toContain('在标签页打开')
  await React.act(async () => outside.click())
  expect(useToastStore.getState().message).toContain('不在当前远程工作空间内')
  useWorkspaceStore.setState({ remoteStatus: null })
  await React.act(async () => valid.click())
  expect(useToastStore.getState().message).toContain('远程设备离线')
  useWorkspaceStore.getState().commitActiveWorkspace({ ...owner, path: '/other' })
  await React.act(async () => valid.click())
  expect(useToastStore.getState().message).toContain('请切回会话所属工作空间')
  expect(useTabStore.getState().tabs).toHaveLength(0)
})
