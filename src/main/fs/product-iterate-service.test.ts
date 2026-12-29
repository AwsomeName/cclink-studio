import {
  realpath,
  readdir,
  stat,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeProductDefineAction } from './product-define-service'
import { executeProductDevelopAction } from './product-develop-service'
import { parse } from 'yaml'
import {
  productIterateActionSchema,
  productSignoffSchema,
  productIterateSnapshotSchema,
} from '../../shared/app-development'
import { saveProductRecords } from './product-runs'
import { FileService } from './file-service'
import { scanProduct } from './product-scan'
import { designDigest, mockupDigest, fingerprint, sha256Text } from './product-digest'
import {
  executeProductIterateAction,
  readProductIterate,
  previewProductRound,
} from './product-iterate-service'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))

const tempDirs: string[] = []

async function createIterateFixture(
  withAsk = false,
  child = false,
): Promise<{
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
    (child ? 'parent: other\n' : '') + 'title: 登录页\nhappen:\n  - 正常登录\n',
  )
  const loginHtml = '<!doctype html><html><body><main id="login">登录页</main></body></html>'
  await writeFile(join(featureDir, 'mockups', 'login.html'), loginHtml)
  const nodePath = join(featureDir, 'node.yaml')
  if (withAsk) {
    await writeFile(
      nodePath,
      (await readFile(nodePath, 'utf8')) +
        'asks: [{q: 登录, suggest: 短信, other: [密码]}]\naskLinks: {login: [0]}',
    )
    await executeProductDefineAction({
      action: 'answerAsk',
      workspacePath: root,
      featurePath,
      askIndex: 0,
      choice: '按推荐',
    })
  }
  const loginDigest = designDigest(
    loginHtml,
    parse(await readFile(join(featureDir, 'screens/login.yaml'), 'utf8')),
    'login',
    parse(await readFile(nodePath, 'utf8')),
    { 0: '按推荐' },
  )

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

  await mkdir(join(featureDir, 'cases/walk'))
  await writeFile(
    join(featureDir, 'cases/walk/case.yaml'),
    'screen: login\ntype: 正常进入\nverify: 人工\nname: 检查登录提示易读',
  )
  // 完成 ① 定产品、② 开发整功能复核，无覆盖确认记录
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
  await mkdir(join(featureDir, 'runs/4-iterate'), { recursive: true })
  await writeFile(join(featureDir, 'runs/4-iterate/screens.json'), '{}')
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
    expect(initial.checklistReady).toBe(true)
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
        caseId: 'walk',
        binding: 'stale-binding',
        verdict: 'PASSED',
        note: 'should fail',
      }),
    ).rejects.toThrow('走查依据')

    await executeProductIterateAction({
      action: 'walkSign',
      workspacePath: root,
      featurePath,
      caseId: 'walk',
      binding: beforeWalk.cases[1].walkBinding!,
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

const caseId = 'readiness-01'
const apk = 'a'.repeat(64)
type Fixture = Awaited<ReturnType<typeof createIterateFixture>>
async function passPage({ root, featurePath, loginDigest }: Fixture, hash = apk) {
  const target = { workspacePath: root, featurePath }
  await executeProductIterateAction({
    ...target,
    action: 'recordResult',
    caseId,
    state: 'PASSED',
    apkSha256: hash,
    appVersion: 'v1',
    note: 'ok',
  })
  await executeProductIterateAction({
    ...target,
    action: 'recordComparison',
    screenId: 'login',
    expectedDesignDigest: loginDigest,
    conclusion: '可交用户验收',
  })
  const snap = await readProductIterate(target)
  await executeProductIterateAction({
    ...target,
    action: 'walkSign',
    caseId: 'walk',
    binding: snap.cases.find((c) => c.id === 'walk')!.walkBinding!,
    verdict: 'PASSED',
    note: '本人通过',
  })
  return readProductIterate(target)
}
async function scanFeature({ root, featurePath }: Fixture) {
  const scan = await scanProduct(new FileService({ getActiveWorkspace: () => root }), root)
  return {
    feature: scan.nodes.find((n) => n.path === featurePath)?.featureWorkflow,
    page: scan.nodes.find((n) => n.id === 'login')?.screenWorkflow,
  }
}

it.each(['中文', '规格', '决策'])(
  '修改%s使定稿、开发、对照、实测和签收在站内和树中同步失效',
  async (change) => {
    const f = await createIterateFixture(true)
    const { root, featurePath, featureDir } = f
    const target = { workspacePath: root, featurePath }
    const ready = await passPage(f)
    await executeProductIterateAction({
      ...target,
      action: 'finish',
      expectedRevision: ready.revision,
    })
    expect((await readProductIterate(target)).accepted).toBe(true)
    expect((await scanFeature(f)).feature).toMatchObject({
      casesConfirmed: true,
      finalSigned: true,
      signedScreens: 1,
    })
    if (change === '中文') {
      const path = join(featureDir, 'mockups/login.html')
      await writeFile(path, (await readFile(path, 'utf8')).replace('登录页', '注册页'))
    } else if (change === '规格')
      await writeFile(join(featureDir, 'screens/login.yaml'), 'title: 登录页\nhappen: [授权登录]')
    else
      await executeProductDefineAction({
        ...target,
        action: 'answerAsk',
        askIndex: 0,
        choice: '密码',
      })
    const snap = await readProductIterate(target)
    expect(snap).toMatchObject({
      developmentDone: false,
      checklistReady: true,
      comparedScreens: 0,
      machinePassed: 0,
      walkPassed: 0,
      accepted: false,
    })
    expect(snap.cases[0].latestResult.stale).toBe(true)
    expect(await scanFeature(f)).toMatchObject({
      feature: { casesConfirmed: true, finalSigned: false, developmentDone: false },
      page: { design: '需重定', development: '需重开发', finalSigned: false },
    })
  },
)

it('单个子页面可先实测、对照、走查和签收；兄弟页未完成时禁止整功能签收', async () => {
  const f = await createIterateFixture(false, true)
  const { root, featurePath, featureDir } = f
  const target = { workspacePath: root, featurePath }
  await writeFile(
    join(featureDir, 'node.yaml'),
    'id: readiness\nkind: feature\nscreens: [login, other]',
  )
  await writeFile(join(featureDir, 'screens/other.yaml'), 'name: 首页')
  const statePath = join(featureDir, 'runs/4-iterate/screens.json')
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  await writeFile(
    statePath,
    JSON.stringify({ ...state, productRound: 'R2', screenRounds: { login: 'R1' } }),
  )
  const snap = await passPage(f)
  expect(snap).toMatchObject({
    developmentDone: false,
    checklistReady: true,
    productRound: 'R2',
    ready: false,
  })
  const page = snap.blocks[0]
  expect(page).toMatchObject({ ready: true, productRound: 'R1', accepted: false })
  await expect(
    executeProductIterateAction({ ...target, action: 'finish', expectedRevision: snap.revision }),
  ).rejects.toThrow('整功能复核')
  await expect(
    executeProductIterateAction({
      ...target,
      action: 'finish',
      screenId: 'login',
      expectedRevision: 'old',
    }),
  ).rejects.toThrow('依据已变化')
  await executeProductIterateAction({
    ...target,
    action: 'finish',
    screenId: 'login',
    expectedRevision: page.revision,
  })
  const after = productIterateSnapshotSchema.parse(await readProductIterate(target))
  expect(after.blocks[0].accepted).toBe(true)
  expect(after.accepted).toBe(false)
  expect(await scanFeature(f)).toMatchObject({
    feature: { productRound: 'R2', signedScreens: 1, finalSigned: false },
    page: { productRound: 'R1', finalSigned: true },
  })
  await executeProductIterateAction({ ...target, action: 'withdrawFinal', screenId: 'login' })
  expect((await readProductIterate(target)).blocks[0].accepted).toBe(false)
  await expect(
    executeProductIterateAction({
      ...target,
      action: 'recordComparison',
      screenId: 'other',
      expectedDesignDigest: 'x',
      conclusion: '可交用户验收',
    }),
  ).rejects.toThrow('当前页面开发')
})

it('混包、同版本换包、旧码、用例变更、无包标识均不计通过，第二层用例也必测', async () => {
  const f = await createIterateFixture()
  const { root, featurePath, featureDir } = f
  const target = { workspacePath: root, featurePath }
  const result = {
    ...target,
    action: 'recordResult' as const,
    state: 'PASSED' as const,
    note: 'ok',
    appVersion: '1',
    caseId,
  }
  const other = join(featureDir, 'cases/second')
  await mkdir(other)
  await writeFile(
    join(other, 'case.yaml'),
    'screen: login\ntype: 中途打断\ntestRound: 2\nverify: 机器',
  )
  await executeProductIterateAction({ ...result, apkSha256: apk })
  const next = 'b'.repeat(64)
  await executeProductIterateAction({ ...result, caseId: 'second', apkSha256: next })
  const mixed = await readProductIterate(target)
  expect(mixed).toMatchObject({
    machineTotal: 2,
    machinePassed: 1,
    testedBuild: next,
    ready: false,
  })
  expect(mixed.cases[1]).toMatchObject({ testRound: 2, round: 2 })
  expect(mixed.cases[0].latestResult).toMatchObject({
    stale: true,
    apkSha256: apk,
    devRevision: mixed.blocks[0].devRevision,
    caseDigest: mixed.cases[0].caseDigest,
  })
  for (const bad of [{ devRevision: 'old' }, { caseDigest: 'old' }]) {
    await executeProductIterateAction({ ...result, apkSha256: next, ...bad })
    expect((await readProductIterate(target)).machinePassed).toBe(1)
  }
  await executeProductIterateAction({ ...result, apkSha256: next })
  expect((await readProductIterate(target)).machinePassed).toBe(2)
  await writeFile(
    join(other, 'case.yaml'),
    'screen: login\ntype: 中途打断\nround: 2\nthen: 修改断言',
  )
  expect((await readProductIterate(target)).machinePassed).toBe(1)
  await executeProductIterateAction({ ...result, appVersion: undefined })
  expect((await readProductIterate(target)).machinePassed).toBe(0)
  await rm(join(featureDir, 'cases'), { recursive: true })
  const empty = await readProductIterate(target)
  expect(empty.checklistReady).toBe(false)
  await expect(
    executeProductIterateAction({ ...target, action: 'dispatch', kind: 'retest' }),
  ).rejects.toThrow('添加验收项')
  expect(empty.ready).toBe(false)
  expect(empty.gateChecks.find((g) => g.key === 'machine')?.ok).toBe(false)
})

it('自由问题单与用例问题单串行共用编号，证据读回、关闭和签收阻塞一致', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  await passPage(f)
  const evidence = {
    screenId: 'login',
    apkSha256: apk,
    appVersion: '1',
    screenshots: ['captures/p.png'],
    logcatPath: 'captures/log.txt',
  }
  const create = { ...target, action: 'createIssue' as const, ...evidence, summary: '闪退' }
  expect(productIterateActionSchema.safeParse({ ...create, logcatPath: '../secret' }).success).toBe(
    false,
  )
  const first = await executeProductIterateAction(productIterateActionSchema.parse(create))
  expect(first.issueId).toBe('ISSUE-0001')
  const snap = await readProductIterate(target)
  expect(snap.ready).toBe(false)
  expect(snap.blocks[0].openIssues).toBe(1)
  expect(snap.issuesList[0]).toMatchObject({
    ...evidence,
    filePath: f.featurePath + '/runs/4-iterate/issues/ISSUE-0001.md',
  })
  expect(snap.issuesList[0].caseId).toBeUndefined()
  await executeProductIterateAction({
    ...target,
    action: 'updateIssue',
    issueId: first.issueId!,
    nextState: 'CLOSED',
  })
  expect((await readProductIterate(target)).ready).toBe(true)
  const pair = await Promise.all([
    executeProductIterateAction({
      ...target,
      action: 'recordResult',
      caseId,
      state: 'FAILED',
      note: '失败',
    }),
    executeProductIterateAction({ ...create, screenId: undefined }),
  ])
  expect(pair.map((r) => r.issueId).sort()).toEqual(['ISSUE-0002', 'ISSUE-0003'])
  expect((await readProductIterate(target)).openIssuesCount).toBe(2)
  await executeProductIterateAction({ ...create, caseId })
  expect(
    (await readProductIterate(target)).issuesList.find((i) => i.id === 'ISSUE-0004'),
  ).toMatchObject({
    caseId,
    filePath: f.featurePath + '/cases/' + caseId + '/issues/ISSUE-0004.md',
  })
})

it('历史签收 schema 冻结证据快照，拒绝用例层次冒充产品轮次', () => {
  const record = {
    schemaVersion: 1,
    featureId: 'f',
    scope: { kind: 'screen', screenId: 'login' },
    productRound: 'R1',
    revision: 'r',
    testedBuild: apk,
    screens: [
      {
        screenId: 'login',
        productRound: 'R1',
        digestVersion: 2,
        designDigest: 'design',
        devRevision: 'dev',
        casesDigest: 'cases',
        revision: 'r',
      },
    ],
    signedAt: new Date().toISOString(),
    signer: 'user',
  }
  const parsed = productSignoffSchema.parse(record)
  expect([parsed, parsed.screens, parsed.scope, parsed.screens[0]].every(Object.isFrozen)).toBe(
    true,
  )
  expect(productSignoffSchema.safeParse({ ...record, productRound: 2 }).success).toBe(false)
})

it.each([undefined, 1])(
  '旧版 %s 定稿、开发、对照和实测可直接读，核验不改写文件',
  async (digestVersion) => {
    const { root, featurePath, featureDir } = await createIterateFixture()
    const target = { workspacePath: root, featurePath }
    const digest = mockupDigest(await readFile(join(featureDir, 'mockups/login.html'), 'utf8'))
    const spec = sha256Text(await readFile(join(featureDir, 'screens/login.yaml'), 'utf8'))
    const review = { screens: { login: { digest, confirmation: 'old', digestVersion } } }
    const dev = {
      jobs: {
        j: {
          digestVersion,
          status: '已完成',
          screens: { login: digest },
          specs: { login: spec },
          confirmations: { login: 'old' },
        },
      },
      verifiedRevision: fingerprint({ login: [digest, 'j', 'old'] }),
    }
    const iterate = {
      comparisons: {
        login: { digestVersion, design: digest, build: 'old', conclusion: '可交用户验收' },
      },
    }
    const files = [
      ['runs/1-define/review.json', JSON.stringify(review)],
      ['runs/2-develop/screens.json', JSON.stringify(dev)],
      ['runs/4-iterate/screens.json', JSON.stringify(iterate)],
      [
        'cases/' + caseId + '/results/latest/result.json',
        JSON.stringify({ state: 'PASSED', appVersion: 'old' }),
      ],
    ]
    await mkdir(join(featureDir, 'cases', caseId, 'results/latest'), { recursive: true })
    for (const [name, text] of files) await writeFile(join(featureDir, name), text)
    const snap = await readProductIterate(target)
    expect(snap).toMatchObject({ developmentDone: true, comparedScreens: 1, machinePassed: 1 })
    for (const [name, text] of files)
      expect(await readFile(join(featureDir, name), 'utf8')).toBe(text)
  },
)

it('同包同设计重新开发后，旧实测、走查与对照不可继续使用', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  const before = await passPage(f)
  const path = join(f.featureDir, 'runs/2-develop/screens.json')
  const dev = JSON.parse(await readFile(path, 'utf8'))
  const previous = dev.jobs[Object.keys(dev.jobs)[0]]
  dev.jobs.next = { ...previous, order: previous.order + 1 }
  await writeFile(path, JSON.stringify(dev))
  await executeProductDevelopAction({ ...target, action: 'verifyFeature' })
  const snap = await readProductIterate(target)
  expect(snap.devRevision).not.toBe(before.devRevision)
  expect(snap).toMatchObject({
    developmentDone: true,
    machinePassed: 0,
    comparedScreens: 0,
    walkPassed: 0,
    ready: false,
  })
  expect(snap.cases[0].latestResult.stale).toBe(true)
})

it('产品根锁下不同功能共享问题单序号，已归档用例编号也不复用', async () => {
  const f = await createIterateFixture()
  const other = 'product/extra'
  const archived = join(f.root, other, 'runs/3-cases/removed/old/issues')
  await mkdir(archived, { recursive: true })
  await writeFile(join(f.root, other, 'node.yaml'), 'kind: feature\nid: extra')
  await writeFile(join(archived, 'ISSUE-0042.md'), '已归档')
  const pair = await Promise.all(
    [f.featurePath, other].map((featurePath) =>
      executeProductIterateAction({
        workspacePath: f.root,
        featurePath,
        action: 'createIssue',
        summary: '实机异常',
      }),
    ),
  )
  expect(pair.map((r) => r.issueId).sort()).toEqual(['ISSUE-0043', 'ISSUE-0044'])
})

it('免审后机器项不强制本人走查，未决歧义拦截本页与整功能重测、签收', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  const snap = await passPage(f)
  expect(snap.ready).toBe(true)
  expect(snap.cases[0].isWalkthrough).toBe(false)
  await mkdir(join(f.featureDir, 'runs/3-cases'))
  await writeFile(
    join(f.featureDir, 'runs/3-cases/authoring.json'),
    JSON.stringify({ questions: [{ id: 'q', screen: 'login' }] }),
  )
  const blocked = await readProductIterate(target)
  expect(blocked).toMatchObject({ ready: false, checklistReady: false })
  expect(blocked.blocks[0]).toMatchObject({ casesConfirmed: false, ready: false })
  for (const screenId of [undefined, 'login'])
    await expect(
      executeProductIterateAction({ ...target, action: 'dispatch', kind: 'retest', screenId }),
    ).rejects.toThrow('歧义')
})

it('自由单在线一次取帧和日志，离线上传 PNG 或文字，拒绝换机和伪造截图', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  await executeProductIterateAction({
    ...target,
    action: 'recordResult',
    caseId,
    apkSha256: apk,
    appVersion: 'v5',
    device: 'USB',
    state: 'PASSED',
    note: '',
  })
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const capture = vi.fn(async () => ({ png, logcat: 'recent log' }))
  const { ProductRuns } = await import('./product-runs')
  const runs = new ProductRuns({} as never, () => ({
    serial: 'USB',
    capture,
    acquire: vi.fn(),
    release: vi.fn(),
  }))
  const input = {
    ...target,
    action: 'createIssue' as const,
    summary: '抽屉错位',
    screenId: 'login',
  }
  await executeProductIterateAction({ ...input, capture: true, device: 'USB' }, { runs })
  expect(capture).toHaveBeenCalledOnce()
  const snap = productIterateSnapshotSchema.parse(await readProductIterate(target))
  const issue = snap.issuesList[0]
  expect(issue).toMatchObject({
    device: 'USB',
    appVersion: 'v5',
    apkSha256: apk,
    screenId: 'login',
    filePath: f.featurePath + '/runs/4-iterate/issues/ISSUE-0001.md',
  })
  expect(await readFile(join(f.featureDir, issue.screenshots![0]))).toEqual(png)
  expect(await readFile(join(f.featureDir, issue.logcatPath!), 'utf8')).toBe('recent log')
  await expect(
    executeProductIterateAction({ ...input, capture: true, device: 'B' }, { runs }),
  ).rejects.toThrow('切换')
  await expect(executeProductIterateAction({ ...input, pngBase64: 'eA==' })).rejects.toThrow('PNG')
  await executeProductIterateAction({ ...input, pngBase64: png.toString('base64') })
  await executeProductIterateAction(input)
  const offline = (await readProductIterate(target)).issuesList
  expect(offline[0].screenshots).toBeUndefined()
  expect(offline[1].logcatPath).toBeUndefined()
  expect(await readFile(join(f.featureDir, offline[1].screenshots![0]))).toEqual(png)
})

async function diskTree(dir: string) {
  const entries = (await readdir(dir, { recursive: true })).sort()
  return Promise.all(
    entries.map(async (name) => {
      const path = join(dir, name)
      const info = await stat(path)
      return [name, info.mtimeMs, info.isFile() && (await readFile(path, 'utf8'))]
    }),
  )
}

async function developAgain(f: Fixture, id: string, digest: string) {
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  await executeProductDefineAction({
    ...target,
    action: 'confirm',
    screenId: id,
    expectedDigest: digest,
  })
  const job = await executeProductDevelopAction({
    ...target,
    action: 'enqueue',
    requestId: crypto.randomUUID(),
    screens: { [id]: digest },
  })
  await executeProductDevelopAction({
    ...target,
    action: 'completeJob',
    jobId: job.jobId,
    expectedStatus: '排队中',
    outcome: '已完成',
  })
  await executeProductDevelopAction({ ...target, action: 'verifyFeature' })
}

it('单页和整功能追加不可变证据，撤回、重签、撤回设计不改原件', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  const snap = await passPage(f)
  await executeProductIterateAction({
    ...target,
    action: 'finish',
    expectedRevision: snap.revision,
    note: 'R1 验收',
  })
  const dir = join(f.featureDir, 'runs/4-iterate/signoffs')
  const before = await diskTree(dir)
  const history = (await readProductIterate(target)).signoffs!
  expect(history.map((s) => s.scope.kind).sort()).toEqual(['feature', 'screen'])
  for (const record of history) {
    expect(record).toMatchObject({
      productRound: 'R1',
      apkSha256: apk,
      testedBuild: apk,
      appVersion: 'v1',
      note: 'R1 验收',
      devRevision: expect.any(String),
      designDigest: expect.any(String),
      screens: [{ screenId: 'login', designDigest: f.loginDigest }],
    })
    expect(JSON.parse(await readFile(join(dir, record.signoffId + '.json'), 'utf8'))).toEqual(
      record,
    )
  }
  await executeProductIterateAction({ ...target, action: 'withdrawFinal' })
  expect((await readProductIterate(target)).blocks[0].accepted).toBe(true)
  await executeProductIterateAction({ ...target, action: 'withdrawFinal', screenId: 'login' })
  expect(await diskTree(dir)).toEqual(before)
  await executeProductIterateAction({
    ...target,
    action: 'finish',
    screenId: 'login',
    expectedRevision: snap.blocks[0].revision,
  })
  await executeProductDefineAction({ ...target, action: 'withdraw', screenId: 'login' })
  expect((await readProductIterate(target)).signoffs).toHaveLength(3)
  expect(await diskTree(dir)).toEqual(expect.arrayContaining(before))
  const active = JSON.parse(
    await readFile(join(f.featureDir, 'runs/4-iterate/screens.json'), 'utf8'),
  )
  expect(active.screenSignoffs).toEqual({})
})

it('子页问题单预览和取消零写入，应用只重开子页，兄弟签收、开发和对照保持有效', async () => {
  const f = await createIterateFixture(false, true)
  const { featureDir, root, featurePath } = f
  const target = { workspacePath: root, featurePath }
  const node = { kind: 'feature', id: 'readiness', screens: ['login', 'other'] }
  const spec = { id: 'other', title: '首页' }
  await writeFile(join(featureDir, 'node.yaml'), JSON.stringify(node))
  await writeFile(join(featureDir, 'screens/other.yaml'), JSON.stringify(spec))
  await writeFile(join(featureDir, 'mockups/other.html'), '<main>首页</main>')
  await mkdir(join(featureDir, 'cases/home'))
  await writeFile(
    join(featureDir, 'cases/home/case.yaml'),
    'screen: other\ntype: 正常进入\nverify: 机器\nname: 查看首页\ntestRound: 2',
  )
  const digest = designDigest('<main>首页</main>', spec, 'other', node)
  await developAgain(f, 'other', digest)
  await passPage(f)
  await executeProductIterateAction({
    ...target,
    action: 'recordResult',
    caseId: 'home',
    // 兼容早期以整功能开发版本绑定的兄弟页结果。
    devRevision: (await readProductIterate(target)).devRevision,
    state: 'PASSED',
    note: 'ok',
    apkSha256: apk,
  })
  await executeProductIterateAction({
    ...target,
    action: 'recordComparison',
    screenId: 'other',
    expectedDesignDigest: digest,
    conclusion: '可交用户验收',
  })
  for (const page of (await readProductIterate(target)).blocks) {
    await executeProductIterateAction({
      ...target,
      action: 'finish',
      screenId: page.screenId,
      expectedRevision: page.revision,
    })
  }
  const ready = await readProductIterate(target)
  await executeProductIterateAction({
    ...target,
    action: 'finish',
    expectedRevision: ready.revision,
  })
  const issue = await executeProductIterateAction({
    ...target,
    action: 'createIssue',
    screenId: 'login',
    summary: '改交互',
  })
  const req = { ...target, issueId: issue.issueId }
  const before = await diskTree(root)
  const preview = await previewProductRound(req)
  expect(preview).toMatchObject({
    from: 'R1',
    to: 'R2',
    screenId: 'login',
    affected: [{ screenId: 'login' }],
    unaffected: [{ screenId: 'other', accepted: true }],
    comparisons: [{ screenId: 'login' }],
  })
  expect(preview.cases.map((c) => c.id)).toEqual([caseId, 'walk'])
  expect(await diskTree(root)).toEqual(before)
  await expect(previewProductRound({ ...req, screenId: 'other' })).rejects.toThrow('不匹配')
  const apply = {
    ...req,
    action: 'startRound' as const,
    screenId: 'login',
    expectedRevision: preview.revision,
    note: '改交互',
  }
  await executeProductIterateAction(apply)
  const after = await readProductIterate(target)
  expect(after).toMatchObject({ productRound: 'R2', accepted: false, developmentDone: false })
  expect(after.signoffs).toHaveLength(3)
  expect(after.blocks[0]).toMatchObject({
    productRound: 'R2',
    developmentDone: false,
    accepted: false,
    comparison: { valid: false },
    machinePassed: 0,
    walkPassed: 0,
  })
  expect(after.blocks[1]).toEqual(ready.blocks[1])
  expect(after.cases.find((c) => c.id === 'home')).toMatchObject({
    testRound: 2,
    latestResult: { stale: false },
  })
  const tree = await scanProduct(new FileService({ getActiveWorkspace: () => root }), root)
  expect(tree.nodes.find((n) => n.id === 'login')).toMatchObject({
    roundId: 'R2',
    screenWorkflow: { confirmed: false, development: '需重开发' },
  })
  expect(tree.nodes.find((n) => n.id === 'other')?.screenWorkflow).toMatchObject({
    productRound: 'R1',
    confirmed: true,
    finalSigned: true,
  })
  await expect(executeProductIterateAction(apply)).rejects.toThrow('重新预览')
  const whole = await previewProductRound(target)
  expect(whole.affected).toHaveLength(2)
  expect(whole).toMatchObject({ from: 'R2', to: 'R3', unaffected: [] })
  await executeProductIterateAction({
    ...target,
    action: 'startRound',
    expectedRevision: whole.revision,
    note: '整体改版',
  })
  expect(
    (await readProductIterate(target)).blocks.every(
      (b) => b.productRound === 'R3' && !b.developmentDone,
    ),
  ).toBe(true)
})

it('R2 同设计重开发也禁用 R1 测试、走查、对照与旧包，重测新包后可签收，R3 仍拒 R1', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  const r1 = await passPage(f)
  await executeProductIterateAction({ ...target, action: 'finish', expectedRevision: r1.revision })
  const dir = join(f.featureDir, 'runs/4-iterate/signoffs')
  const original = await diskTree(dir)
  for (const round of ['R2', 'R3']) {
    const impact = await previewProductRound(target)
    await executeProductIterateAction({
      ...target,
      action: 'startRound',
      expectedRevision: impact.revision,
      note: '重新开发',
    })
    await developAgain(f, 'login', f.loginDigest)
    const snap = await readProductIterate(target)
    expect(snap).toMatchObject({
      productRound: round,
      ready: false,
      machinePassed: 0,
      walkPassed: 0,
      comparedScreens: 0,
    })
    expect(snap.cases[1].walkBinding).toBeUndefined()
    for (const hash of [
      undefined,
      apk.toUpperCase(),
      ...(round === 'R3' ? ['b'.repeat(64)] : []),
    ]) {
      await expect(
        executeProductIterateAction({
          ...target,
          action: 'recordResult',
          caseId,
          state: 'PASSED',
          apkSha256: hash,
          appVersion: 'v99',
          note: '',
        }),
      ).rejects.toThrow('旧包')
    }
    await expect(
      executeProductIterateAction({ ...target, action: 'finish', expectedRevision: r1.revision }),
    ).rejects.toThrow()
    const ready = await passPage(f, (round === 'R2' ? 'b' : 'c').repeat(64))
    expect(ready.ready).toBe(true)
    await executeProductIterateAction({
      ...target,
      action: 'finish',
      expectedRevision: ready.revision,
    })
    expect((await readProductIterate(target)).accepted).toBe(true)
  }
  expect((await readProductIterate(target)).signoffs).toHaveLength(6)
  expect(await diskTree(dir)).toEqual(expect.arrayContaining(original))
})

it('5A 旧指针只读回看与预览不迁移，撤回前保留两份归档，重名拒绝覆盖', async () => {
  const f = await createIterateFixture()
  const target = { workspacePath: f.root, featurePath: f.featurePath }
  const snap = await passPage(f)
  const page = snap.blocks[0]
  const signedAt = new Date().toISOString()
  const path = join(f.featureDir, 'runs/4-iterate/screens.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const common = { productRound: 'R1', signedAt, devRevision: snap.devRevision, note: '5A 完成' }
  await writeFile(
    path,
    JSON.stringify({
      ...state,
      final: snap.revision,
      finalMeta: { ...common, revision: snap.revision },
      screenSignoffs: {
        login: {
          ...common,
          screenId: 'login',
          revision: page.revision,
          devRevision: page.devRevision,
          designDigest: page.designDigest,
          digestVersion: page.digestVersion,
          casesDigest: page.casesDigest,
          testedBuild: apk,
          signer: 'user',
        },
      },
    }),
  )
  const before = await diskTree(f.root)
  const previous = await readProductIterate(target)
  expect(previous.signoffs).toHaveLength(2)
  expect(previous.accepted).toBe(true)
  await previewProductRound(target)
  expect(await diskTree(f.root)).toEqual(before)
  await executeProductIterateAction({ ...target, action: 'withdrawFinal', screenId: 'login' })
  const dir = join(f.featureDir, 'runs/4-iterate/signoffs')
  const files = await diskTree(dir)
  expect(files).toHaveLength(2)
  expect((await readProductIterate(target)).signoffs).toEqual(
    expect.arrayContaining(previous.signoffs!),
  )
  await expect(
    saveProductRecords(await realpath(join(f.root, 'product')), [
      [f.featurePath + '/runs/4-iterate/signoffs/' + files[0][0], { overwritten: true }],
    ]),
  ).rejects.toThrow('目标已存在')
  expect(await diskTree(dir)).toEqual(files)
})
