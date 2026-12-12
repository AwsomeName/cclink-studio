import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectGitSyncDiagnostic } from './git-sync-diagnostic-report'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('collectGitSyncDiagnostic', () => {
  it('某一步卡住时仍输出其余结果，并标出卡在哪一步', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      cclinkStudio: {
        git: {
          getSnapshot: () => new Promise(() => undefined),
          listSyncEvents: vi.fn().mockResolvedValue([]),
        },
        workspaceState: { get: vi.fn().mockResolvedValue({ sections: {} }) },
      },
    })
    const collecting = collectGitSyncDiagnostic('/tmp/project', 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    const text = await collecting

    expect(text).toContain('- 当前项目：/tmp/project')
    expect(text).toContain('Git 状态读取失败：超过 1 秒未返回')
    expect(text).toMatch(/采集耗时：Git 状态 \d+ms（失败：超过 1 秒未返回） · 项目状态文件 \d+ms/)
    expect(text).toContain('### 最近同步与 Git 操作（本次运行，最多 50 条）\n- 暂无记录')
  })
})
