import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeProductDefineAction } from './product-define-service'
import { executeProductDevelopAction } from './product-develop-service'
import { parse } from 'yaml'
import { designDigest } from './product-digest'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createDevelopWorkspace(): Promise<{
  ws: string
  featurePath: string
  digestA: string
  digestB: string
}> {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'studio-dev-svc-')))
  tempDirs.push(ws)
  const featurePath = 'product/1-基础界面/workbench'
  const featureDir = join(ws, featurePath)
  await mkdir(join(ws, 'product/_shared'), { recursive: true })
  await mkdir(join(featureDir, 'screens'), { recursive: true })
  await mkdir(join(featureDir, 'mockups'), { recursive: true })

  const htmlA = '<!doctype html><html><body><section data-state="默认">主屏</section></body></html>'
  const htmlB = '<!doctype html><html><body><section data-state="默认">次屏</section></body></html>'
  await writeFile(
    join(featureDir, 'node.yaml'),
    'id: workbench\nkind: feature\ntitle: 横屏工作台\nscreens: [workbench, mode-default]\nrefs: [home/home]\n',
  )
  await writeFile(
    join(featureDir, 'screens/workbench.yaml'),
    'name: 横屏工作台\nstates:\n  - {name: 默认}\n',
  )
  await writeFile(
    join(featureDir, 'screens/mode-default.yaml'),
    'name: 默认模式工作台\nstates:\n  - {name: 默认}\n',
  )
  await writeFile(join(featureDir, 'mockups/workbench.html'), htmlA)
  await writeFile(join(featureDir, 'mockups/mode-default.html'), htmlB)

  return {
    ws,
    featurePath,
    digestA: designDigest(
      htmlA,
      parse(await readFile(join(featureDir, 'screens/workbench.yaml'), 'utf8')),
      'workbench',
    ),
    digestB: designDigest(
      htmlB,
      parse(await readFile(join(featureDir, 'screens/mode-default.yaml'), 'utf8')),
      'mode-default',
    ),
  }
}

describe('executeProductDevelopAction', () => {
  it('支持单张与合批派工、requestId 幂等查重、取消批次与带决定的重试', async () => {
    const { ws, featurePath, digestA, digestB } = await createDevelopWorkspace()

    // 未定稿前拒绝派工
    await expect(
      executeProductDevelopAction({
        action: 'enqueue',
        workspacePath: ws,
        featurePath,
        screens: { workbench: digestA },
        requestId: 'req-before-confirm',
      }),
    ).rejects.toThrow('请先确认')

    // 确认两张画面设计
    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'mode-default',
      expectedDigest: digestB,
    })

    // 合批派工
    const batch = await executeProductDevelopAction({
      action: 'enqueue',
      workspacePath: ws,
      featurePath,
      screens: { workbench: digestA, 'mode-default': digestB },
      requestId: 'req-batch-1',
    })
    expect(batch).toMatchObject({ ok: true, action: 'enqueue', status: '排队中' })
    expect(batch.prompt).toContain('横屏工作台')
    expect(batch.prompt).toContain('默认模式工作台')
    expect(batch.prompt).toContain('home/home')

    // 相同 requestId 但不同画面范围必须拒绝
    await expect(
      executeProductDevelopAction({
        action: 'enqueue',
        workspacePath: ws,
        featurePath,
        screens: { workbench: digestA },
        requestId: 'req-batch-1',
      }),
    ).rejects.toThrow('同请求标识对应的画面范围或摘要已变化')

    // 相同 requestId 且范围完全一致：幂等复用同一批次，不建第二条 job
    const dedup = await executeProductDevelopAction({
      action: 'enqueue',
      workspacePath: ws,
      featurePath,
      screens: { workbench: digestA, 'mode-default': digestB },
      requestId: 'req-batch-1',
    })
    expect(dedup.deduplicated).toBe(true)
    expect(dedup.jobId).toBe(batch.jobId)

    const devPath = join(ws, featurePath, 'runs/2-develop/screens.json')
    const devAfterEnqueue = JSON.parse(await readFile(devPath, 'utf8'))
    expect(Object.keys(devAfterEnqueue.jobs)).toEqual([batch.jobId])
    expect(devAfterEnqueue.jobs[batch.jobId]).toMatchObject({
      node: 'workbench',
      status: '排队中',
      attempt: 1,
      requestId: 'req-batch-1',
    })

    // 取消时 expectedStatus 不一致被拦截
    await expect(
      executeProductDevelopAction({
        action: 'cancel',
        workspacePath: ws,
        featurePath,
        jobId: batch.jobId,
        expectedStatus: '执行失败',
      }),
    ).rejects.toThrow('批次状态已变')

    // 正常取消排队
    const cancelled = await executeProductDevelopAction({
      action: 'cancel',
      workspacePath: ws,
      featurePath,
      jobId: batch.jobId,
      expectedStatus: '排队中',
    })
    expect(cancelled).toMatchObject({ ok: true, action: 'cancel', status: '已取消' })

    // 重试时 expectedStatus 或 expectedAttempt 不匹配被拦截
    await expect(
      executeProductDevelopAction({
        action: 'retry',
        workspacePath: ws,
        featurePath,
        jobId: batch.jobId,
        expectedStatus: '执行失败',
        expectedAttempt: 1,
      }),
    ).rejects.toThrow('批次状态已变')

    // 重试已取消批次并附带决定，attempt 递增为 2，旧 outcomes 清零
    const retried = await executeProductDevelopAction({
      action: 'retry',
      workspacePath: ws,
      featurePath,
      jobId: batch.jobId,
      expectedStatus: '已取消',
      expectedAttempt: 1,
      decision: '复用现有底部导航栏组件',
    })
    expect(retried).toMatchObject({ ok: true, action: 'retry', status: '排队中' })
    expect(retried.prompt).toContain('复用现有底部导航栏组件')

    const devAfterRetry = JSON.parse(await readFile(devPath, 'utf8'))
    expect(devAfterRetry.jobs[batch.jobId]).toMatchObject({
      status: '排队中',
      attempt: 2,
      outcomes: {},
      decisions: ['复用现有底部导航栏组件'],
    })
  })

  it('拒绝引用画面、关联待你定、损坏状态文件、符号链接逃逸和切工作空间中断', async () => {
    const { ws, featurePath, digestA } = await createDevelopWorkspace()
    const featureDir = join(ws, featurePath)

    // 拒绝非自有画面（如引用画面）
    await expect(
      executeProductDevelopAction({
        action: 'enqueue',
        workspacePath: ws,
        featurePath,
        screens: { 'home/home': digestA },
        requestId: 'req-ref',
      }),
    ).rejects.toThrow('画面标识格式无效')

    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })

    // 存在关联待你定时拒绝派工
    await writeFile(
      join(featureDir, 'node.yaml'),
      'id: workbench\nkind: feature\ntitle: 横屏工作台\nscreens: [workbench]\nasks:\n  - 离线缓存保留多久\naskLinks:\n  workbench: [0]\n',
    )
    await expect(
      executeProductDevelopAction({
        action: 'enqueue',
        workspacePath: ws,
        featurePath,
        screens: { workbench: digestA },
        requestId: 'req-ask',
      }),
    ).rejects.toThrow('待你定')

    // 恢复无 asks，但切工作空间 assertCurrent 中止
    await writeFile(
      join(featureDir, 'node.yaml'),
      'id: workbench\nkind: feature\ntitle: 横屏工作台\nscreens: [workbench]\n',
    )
    await expect(
      executeProductDevelopAction(
        {
          action: 'enqueue',
          workspacePath: ws,
          featurePath,
          screens: { workbench: digestA },
          requestId: 'req-switch',
        },
        {
          assertCurrent: () => {
            throw new Error('工作空间已切换')
          },
        },
      ),
    ).rejects.toThrow('工作空间已切换')

    // 内部 runs/2-develop 符号链接逃逸被拒
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'studio-dev-out-')))
    tempDirs.push(outside)
    await mkdir(join(featureDir, 'runs'), { recursive: true })
    await symlink(outside, join(featureDir, 'runs/2-develop'))
    await expect(
      executeProductDevelopAction({
        action: 'enqueue',
        workspacePath: ws,
        featurePath,
        screens: { workbench: digestA },
        requestId: 'req-symlink',
      }),
    ).rejects.toThrow('符号链接')
  })

  it('支持标记开发批次已完成并通过整功能复核写入 verifiedRevision（打通 ② 开发闭环）', async () => {
    const { ws, featurePath, digestA, digestB } = await createDevelopWorkspace()

    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'mode-default',
      expectedDigest: digestB,
    })

    const batch = await executeProductDevelopAction({
      action: 'enqueue',
      workspacePath: ws,
      featurePath,
      screens: { workbench: digestA, 'mode-default': digestB },
      requestId: 'req-close-loop',
    })

    // 未完成前整功能复核应被拒
    await expect(
      executeProductDevelopAction({
        action: 'verifyFeature',
        workspacePath: ws,
        featurePath,
      }),
    ).rejects.toThrow('尚未完成')

    // 标记批次已完成
    const done = await executeProductDevelopAction({
      action: 'completeJob',
      workspacePath: ws,
      featurePath,
      jobId: batch.jobId,
      expectedStatus: '排队中',
      outcome: '已完成',
      note: '已核对编译与单测通过',
    })
    expect(done).toMatchObject({ ok: true, action: 'completeJob', status: '已完成' })

    // 通过整功能复核并写入 verifiedRevision
    const verified = await executeProductDevelopAction({
      action: 'verifyFeature',
      workspacePath: ws,
      featurePath,
    })
    expect(verified).toMatchObject({ ok: true, action: 'verifyFeature', status: '已通过' })

    const devJson = JSON.parse(
      await readFile(join(ws, featurePath, 'runs/2-develop/screens.json'), 'utf8'),
    )
    expect(typeof devJson.verifiedRevision).toBe('string')
    expect(devJson.verifiedRevision.length).toBe(64)
  })
})

it('省略 screens 自动发现双画面和有效场景，忽略 B、无效场景，按 YAML 语义复核', async () => {
  const { ws, featurePath, digestA, digestB } = await createDevelopWorkspace()
  const dir = join(ws, featurePath)
  const target = { workspacePath: ws, featurePath }
  await writeFile(join(dir, 'node.yaml'), 'kind: feature\nid: f')
  await mkdir(join(dir, 'scenes'))
  await writeFile(join(dir, 'scenes/sync.yaml'), 'id: sync\nkind: scene')
  await writeFile(join(dir, 'scenes/bad.yaml'), 'kind: feature')
  await writeFile(join(dir, 'screens/other.b.yaml'), 'name: B')
  const screens = {
    workbench: digestA,
    'mode-default': digestB,
    sync: designDigest(null, { id: 'sync', kind: 'scene' }, 'sync'),
  }
  for (const [screenId, expectedDigest] of Object.entries(screens))
    await executeProductDefineAction({ ...target, action: 'confirm', screenId, expectedDigest })
  const batch = await executeProductDevelopAction({
    ...target,
    action: 'enqueue',
    screens,
    requestId: 'all',
  })
  expect(batch.prompt).toContain('scenes/sync.yaml')
  expect(batch.prompt).not.toContain('mockups/sync.html')
  await executeProductDevelopAction({
    ...target,
    action: 'completeJob',
    jobId: batch.jobId,
    expectedStatus: '排队中',
    outcome: '已完成',
  })
  await writeFile(join(dir, 'scenes/sync.yaml'), 'kind: scene\nid: sync # 调整排版')
  expect(
    (await executeProductDevelopAction({ ...target, action: 'verifyFeature' })).message,
  ).toContain('3/3')
  await writeFile(join(dir, 'scenes/sync.yaml'), 'id: sync\nresult: 已同步')
  await expect(executeProductDevelopAction({ ...target, action: 'verifyFeature' })).rejects.toThrow(
    '定稿',
  )
})
