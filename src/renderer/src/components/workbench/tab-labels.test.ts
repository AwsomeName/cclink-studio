import { describe, expect, it } from 'vitest'
import type { Tab } from '../../types'
import { buildTabDisplayLabels, extractBrowserDomain } from './tab-labels'

function makeFileTab(
  id: string,
  title: string,
  filePath?: string,
  type: Tab['type'] = 'editor',
): Tab {
  return { id, type, title, icon: '📄', filePath }
}

function makeTerminalTab(id: string, title: string, cwd: string): Tab {
  return {
    id,
    type: 'terminal',
    title,
    icon: '>',
    terminal: {
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'local-shell',
        workspaceRef: { kind: 'local', path: '/workspace' },
        cwd,
      },
      permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: [] },
      status: 'running',
      closePolicy: 'terminate-process',
    },
  }
}

function makeBrowserTab(id: string, title: string, initialUrl?: string): Tab {
  return { id, type: 'browser', title, icon: '🌐', initialUrl }
}

describe('tab-labels', () => {
  it('同名文件在标题前加上级目录，只剩一个时恢复原名', () => {
    const a = makeFileTab('a', '发布说明.md', '/repo/docs/发布说明.md')
    const b = makeFileTab('b', '发布说明.md', '/repo/release/发布说明.md')

    expect(buildTabDisplayLabels([a, b])).toEqual({
      a: 'docs/发布说明.md',
      b: 'release/发布说明.md',
    })
    expect(buildTabDisplayLabels([a])).toEqual({
      a: '发布说明.md',
    })
  })

  it('末级目录仍相同时继续向上取目录，直到区分或到根', () => {
    const web = makeFileTab('web', 'index.ts', '/repo/packages/web/src/index.ts')
    const api = makeFileTab('api', 'index.ts', '/repo/packages/api/src/index.ts')
    const docs = makeFileTab('docs', 'index.ts', '/repo/docs/index.ts')

    expect(buildTabDisplayLabels([web, api, docs])).toEqual({
      web: 'web/src/index.ts',
      api: 'api/src/index.ts',
      docs: 'docs/index.ts',
    })
  })

  it('同名终端使用 cwd 的末级目录并在冲突时继续向上取，完全相同时停在根', () => {
    const t1 = makeTerminalTab('t1', 'zsh', '~/Desktop/cclink-studio')
    const t2 = makeTerminalTab('t2', 'zsh', '~/Desktop/cclink-studio/packages/web')
    expect(buildTabDisplayLabels([t1, t2])).toEqual({
      t1: 'zsh',
      t2: 'web/zsh',
    })

    const sameA = makeTerminalTab('s1', 'zsh', '/srv/app')
    const sameB = makeTerminalTab('s2', 'zsh', '/srv/app')
    expect(buildTabDisplayLabels([sameA, sameB])).toEqual({
      s1: 'srv/app/zsh',
      s2: 'srv/app/zsh',
    })
  })

  it('支持远程文件与 Windows 反斜杠路径区分', () => {
    const r1: Tab = {
      id: 'r1',
      type: 'remote-file',
      title: 'README.md',
      icon: '📄',
      remoteFile: {
        serverId: 's1',
        workspaceId: 'w1',
        workspacePath: 'C:\\proj',
        path: 'C:\\proj\\client\\README.md',
      },
    }
    const r2: Tab = {
      id: 'r2',
      type: 'remote-file',
      title: 'README.md',
      icon: '📄',
      remoteFile: {
        serverId: 's1',
        workspaceId: 'w1',
        workspacePath: 'C:\\proj',
        path: 'C:\\proj\\server\\README.md',
      },
    }

    expect(buildTabDisplayLabels([r1, r2])).toEqual({
      r1: 'client/README.md',
      r2: 'server/README.md',
    })
  })

  it('网页标题相同且域名不同时在标题后补 · 域名，同域名则不重复补', () => {
    const w1 = makeBrowserTab('w1', '浏览器')
    const w2 = makeBrowserTab('w2', '浏览器')
    expect(
      buildTabDisplayLabels([w1, w2], {
        w1: { title: '控制台', url: 'https://api.meetmou.com/console' },
        w2: { title: '控制台', url: 'https://console.cloud.tencent.com/lighthouse' },
      }),
    ).toEqual({
      w1: '控制台 · api.meetmou.com',
      w2: '控制台 · console.cloud.tencent.com',
    })

    expect(
      buildTabDisplayLabels([w1, w2], {
        w1: { title: '控制台', url: 'https://www.cnblogs.com/a' },
        w2: { title: '控制台', url: 'https://cnblogs.com/b' },
      }),
    ).toEqual({
      w1: '控制台',
      w2: '控制台',
    })
  })

  it('extractBrowserDomain 去掉前导 www. 并忽略非 http(s) 地址', () => {
    expect(extractBrowserDomain('https://www.zhihu.com/creator')).toBe('zhihu.com')
    expect(extractBrowserDomain('http://localhost:5173/')).toBe('localhost:5173')
    expect(extractBrowserDomain('about:blank')).toBeNull()
    expect(extractBrowserDomain('file:///tmp/a.html')).toBeNull()
  })
})
