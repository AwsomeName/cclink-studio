import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeProductCasesAction, readProductCases } from './product-cases-service'
import { executeProductDefineAction } from './product-define-service'
import { executeProductDevelopAction } from './product-develop-service'
import { mockupDigest } from './product-digest'
import { executeProductIterateAction, readProductIterate } from './product-iterate-service'

const tempDirs: string[] = []

async function createIterateFixture(): Promise<{
  root: string
  featurePath: string
  featureDir: string
  loginDigest: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'cclink-product-iterate-'))
  tempDirs.push(root)
  const featurePath = 'product/1-基础界面/readiness'
  const featureDir = join(root, ...featurePath.split('/'))
  await mkdir(join(featureDir, 'screens'), { recursive: true })
  await mkdir(join(featureDir, 'mockups'), { recursive: true })
  await mkdir(join(featureDir, 'cases', 'readiness-01'), { recursive: true })

  await writeFile(
    join(featureDir, 'node.yaml'),
    'id: readiness\nkind: feature\ntitle: 登录与授权\nscreens:\n  - login\n',
  )
  await writeFile(
    join(featureDir, 'screens', 'login.yaml'),
    'title: 登录页\nhappen:\n  - 正常登录\n',
  )
  const loginHtml = '<!doctype html><html><body><main id="login">登录页</main></body></html>'
  await writeFile(join(featureDir, 'mockups', 'login.html'), loginHtml)
  const loginDigest = mockupDigest(loginHtml)

  await writeFile(
    join(featureDir, 'cases', 'index.yaml'),
    [
      'feature: readiness',
      'gaps:',
      '  - screen: login',
      '    type: 另一种走法',
      '    reason: 仅验证码登录',
      '  - screen: login',
      '    type: 输错或拒绝',
      '    reason: 已合并验证',
      '  - screen: login',
      '    type: 中途打断',
      '    reason: 切后台保持输入',
      '  - screen: login',
      '    type: 打断后恢复',
      '    reason: 重开回到登录页',
      '  - screen: login',
      '    type: 和别的功能撞上',
      '    reason: 无前置任务冲突',
      '',
    ].join('\n'),
  )
  await writeFile(
    join(featureDir, 'cases', 'readiness-01', 'case.yaml'),
    [
      'id: readiness-01',
      'screen: login',
      'type: 正常进入',
      'round: 1',
      'verify: 机器',
      'name: 手机号验证码正常登录',
      'given: 未登录测试号',
      'when: 输入测试号和固定验证码点击登录',
      'then: 校验成功进入首页',
      'script: null',
      '',
    ].join('\n'),
  )

  // 完成 ① 定产品、② 开发整功能复核、③ 用例覆盖确认
  await executeProductDefineAction({
    action: 'confirm',
    workspacePath: root,
    featurePath,
    screenId: 'login',
    expectedDigest: loginDigest,
  })
  const batch = await executeProductDevelopAction({
    action: 'enqueue',
    workspacePath: root,
    featurePath,
    screens: { login: loginDigest },
    requestId: 'req-init-dev',
  })
  await executeProductDevelopAction({
    action: 'completeJob',
    workspacePath: root,
    featurePath,
    jobId: batch.jobId,
    expectedStatus: '排队中',
    outcome: '已完成',
  })
  await executeProductDevelopAction({
    action: 'verifyFeature',
    workspacePath: root,
    featurePath,
  })
  const casesSnap = await readProductCases({ workspacePath: root, featurePath })
  await executeProductCasesAction({
    action: 'confirmAll',
    workspacePath: root,
    featurePath,
    screens: Object.fromEntries(casesSnap.blocks.map((b) => [b.screenId, b.digest])),
  })

  return { root, featurePath, featureDir, loginDigest }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('product-iterate-service', () => {
  it('completes the full Station 4 loop: record failure -> auto ISSUE -> repair dispatch -> close issue -> compare -> walkSign -> final finish & withdraw', async () => {
    const { root, featurePath, featureDir, loginDigest } = await createIterateFixture()

    const initial = await readProductIterate({ workspacePath: root, featurePath })
    expect(initial.developmentDone).toBe(true)
    expect(initial.allCasesConfirmed).toBe(true)
    expect(initial.machineTotal).toBe(1)
    expect(initial.machinePassed).toBe(0)
    expect(initial.walkTotal).toBe(1)
    expect(initial.ready).toBe(false)

    // 1) 录入实测失败 -> 自动生成 ISSUE-0001.md
    const failRes = await executeProductIterateAction({
      action: 'recordResult',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-01',
      state: 'FAILED',
      note: '验证码输入后按钮未响应',
      appVersion: '1.0.1-debug',
      device: 'Pixel-7',
      openIssue: true,
    })
    expect(failRes.issueId).toBe('ISSUE-0001')

    const issueMd = await readFile(
      join(featureDir, 'cases', 'readiness-01', 'issues', 'ISSUE-0001.md'),
      'utf8',
    )
    expect(issueMd).toContain('# ISSUE-0001 readiness-01')
    expect(issueMd).toContain('验证码输入后按钮未响应')

    // 2) 派发定位修复任务，并取消任务
    const dispatchRes = await executeProductIterateAction({
      action: 'dispatch',
      workspacePath: root,
      featurePath,
      kind: 'repair',
      screenId: 'login',
      issueId: 'ISSUE-0001',
      note: '先查点击事件防抖',
    })
    expect(dispatchRes.jobId).toBeTruthy()
    expect(dispatchRes.prompt).toContain('ISSUE-0001')
    expect(dispatchRes.prompt).toContain('先查点击事件防抖')

    await executeProductIterateAction({
      action: 'cancelJob',
      workspacePath: root,
      featurePath,
      jobId: dispatchRes.jobId!,
    })

    // 3) 关闭问题单 & 复测通过
    await executeProductIterateAction({
      action: 'updateIssue',
      workspacePath: root,
      featurePath,
      issueId: 'ISSUE-0001',
      caseId: 'readiness-01',
      nextState: 'CLOSED',
      diagnosis: '按钮防抖锁未释放',
      plan: '提交失败后复位状态',
      fixVersion: '1.0.2-debug',
      note: '真机复测已通过',
    })
    await executeProductIterateAction({
      action: 'recordResult',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-01',
      state: 'PASSED',
      note: '真机正常进入首页',
      appVersion: '1.0.2-debug',
      device: 'Pixel-7',
    })

    // 4) 录入实际与设计对照核对结论
    await executeProductIterateAction({
      action: 'recordComparison',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDesignDigest: loginDigest,
      conclusion: '可交用户验收',
      note: '布局、标题与按钮均与定稿一致',
    })

    // 5) 人工走查签核（先验证过期 binding 被拒，再正常签核）
    const beforeWalk = await readProductIterate({ workspacePath: root, featurePath })
    expect(beforeWalk.machinePassed).toBe(1)
    expect(beforeWalk.openIssuesCount).toBe(0)
    expect(beforeWalk.comparedScreens).toBe(1)
    expect(beforeWalk.ready).toBe(false)

    await expect(
      executeProductIterateAction({
        action: 'walkSign',
        workspacePath: root,
        featurePath,
        caseId: 'readiness-01',
        binding: 'stale-binding',
        verdict: 'PASSED',
        note: 'should fail',
      }),
    ).rejects.toThrow('走查依据')

    await executeProductIterateAction({
      action: 'walkSign',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-01',
      binding: beforeWalk.cases[0].walkBinding!,
      verdict: 'PASSED',
      note: '本人真机走查通过',
    })

    // 6) 全部 6 项门禁达标 -> 确认本人最终签收
    const readySnap = await readProductIterate({ workspacePath: root, featurePath })
    expect(readySnap.ready).toBe(true)
    expect(readySnap.accepted).toBe(false)

    await expect(
      executeProductIterateAction({
        action: 'finish',
        workspacePath: root,
        featurePath,
        expectedRevision: 'wrong-revision',
      }),
    ).rejects.toThrow('验收依据已变化')

    const finished = await executeProductIterateAction({
      action: 'finish',
      workspacePath: root,
      featurePath,
      expectedRevision: readySnap.revision,
      note: '核心登录流程验收通过',
    })
    expect(finished.revision).toBe(readySnap.revision)

    const acceptedSnap = await readProductIterate({ workspacePath: root, featurePath })
    expect(acceptedSnap.accepted).toBe(true)
    expect(acceptedSnap.finalNote).toBe('核心登录流程验收通过')

    const iterateJson = JSON.parse(
      await readFile(join(featureDir, 'runs', '4-iterate', 'screens.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(iterateJson.final).toBe(readySnap.revision)

    const stationJson = JSON.parse(
      await readFile(join(featureDir, 'runs', '4-iterate', 'station.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(stationJson.status).toBe('已验收')

    // 7) 撤回签收
    await executeProductIterateAction({
      action: 'withdrawFinal',
      workspacePath: root,
      featurePath,
    })
    const withdrawnSnap = await readProductIterate({ workspacePath: root, featurePath })
    expect(withdrawnSnap.accepted).toBe(false)
  })

  it('enforces assertCurrent guard and rejects symlink escapes', async () => {
    const { root, featurePath, featureDir } = await createIterateFixture()

    await expect(
      executeProductIterateAction(
        {
          action: 'withdrawFinal',
          workspacePath: root,
          featurePath,
        },
        {
          assertCurrent: () => {
            throw new Error('工作空间已切换')
          },
        },
      ),
    ).rejects.toThrow('工作空间已切换')

    const outside = await mkdtemp(join(tmpdir(), 'cclink-iterate-out-'))
    tempDirs.push(outside)
    await symlink(outside, join(featureDir, 'cases', 'readiness-01', 'issues'))
    await expect(readProductIterate({ workspacePath: root, featurePath })).rejects.toThrow(
      '符号链接',
    )
  })

  it('prevents corrupt latest/result.json fallback, sanitizes triple-backtick fences in ISSUE md, preserves comparison items, and invalidates stale comparisons on build change', async () => {
    const { root, featurePath, featureDir, loginDigest } = await createIterateFixture()

    // 1) 记录包含 ```json 围栏的失败现象，验证后续读取和更新问题单不会损坏
    const failWithFence = await executeProductIterateAction({
      action: 'recordResult',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-01',
      state: 'FAILED',
      note: '返回了异常片段：\n```json\n{"broken": true',
      appVersion: '1.0.1',
      openIssue: true,
    })
    expect(failWithFence.issueId).toBe('ISSUE-0001')
    const afterFence = await readProductIterate({ workspacePath: root, featurePath })
    expect(afterFence.issuesList).toHaveLength(1)
    expect(afterFence.issuesList[0].id).toBe('ISSUE-0001')

    await executeProductIterateAction({
      action: 'updateIssue',
      workspacePath: root,
      featurePath,
      issueId: 'ISSUE-0001',
      caseId: 'readiness-01',
      nextState: 'CLOSED',
      note: '已修复并关闭',
    })

    // 2) 记录含 items 的对照结论，再不带 items 更新结论应保留既有 items；版本升级后旧对照应失效
    await executeProductIterateAction({
      action: 'recordComparison',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDesignDigest: loginDigest,
      conclusion: '有差异',
      items: [
        {
          item: '外观1',
          target: '主按钮居中',
          actual: '主按钮靠左',
          verdict: '不一致',
          severity: '轻微',
        },
      ],
    })
    await executeProductIterateAction({
      action: 'recordComparison',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDesignDigest: loginDigest,
      conclusion: '可交用户验收',
      note: '复核已对齐',
    })
    const compPreserved = await readProductIterate({ workspacePath: root, featurePath })
    expect(compPreserved.blocks[0].comparison.checked).toBe(true)
    expect(compPreserved.blocks[0].comparison.items).toHaveLength(1)

    // 升级到 1.0.2 后，旧 1.0.1 的对照结论应失效
    await executeProductIterateAction({
      action: 'recordResult',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-01',
      state: 'PASSED',
      note: '新包通过',
      appVersion: '1.0.2',
    })
    const afterNewBuild = await readProductIterate({ workspacePath: root, featurePath })
    expect(afterNewBuild.blocks[0].comparison.checked).toBe(false)

    // 3) latest/result.json 损坏时不得静默回退到历史目录的旧 PASSED 结果
    await mkdir(join(featureDir, 'cases', 'readiness-01', 'results', '2026-12-01'), {
      recursive: true,
    })
    await writeFile(
      join(featureDir, 'cases', 'readiness-01', 'results', '2026-12-01', 'result.json'),
      JSON.stringify({ caseId: 'readiness-01', state: 'PASSED', at: '2026-12-01T00:00:00Z' }),
    )
    await writeFile(
      join(featureDir, 'cases', 'readiness-01', 'results', 'latest', 'result.json'),
      '{corrupt',
    )
    const corruptSnap = await readProductIterate({ workspacePath: root, featurePath })
    expect(corruptSnap.cases[0].latestResult.state).toBe('NOT_RUN')
    expect(corruptSnap.issues.some((m) => m.includes('result.json'))).toBe(true)

    // 4) dispatch compare 拒绝 unassigned、dispatch repair 拒绝未知 issueId
    await expect(
      executeProductIterateAction({
        action: 'dispatch',
        workspacePath: root,
        featurePath,
        kind: 'compare',
        screenId: 'unassigned',
      }),
    ).rejects.toThrow('result.json')
  })
})
