import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fingerprint, mockupDigest, sha256Text } from './product-digest'
import { executeProductCasesAction, readProductCases } from './product-cases-service'

const tempDirs: string[] = []

async function createCasesFixture(options?: {
  withDevDone?: boolean
  withUnassigned?: boolean
}): Promise<{ root: string; featurePath: string; featureDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'cclink-product-cases-'))
  tempDirs.push(root)
  const featurePath = 'product/1-基础界面/readiness'
  const featureDir = join(root, ...featurePath.split('/'))
  await mkdir(join(featureDir, 'screens'), { recursive: true })
  await mkdir(join(featureDir, 'mockups'), { recursive: true })
  await mkdir(join(featureDir, 'cases', 'readiness-01'), { recursive: true })
  await mkdir(join(featureDir, 'runs', '1-define'), { recursive: true })

  await writeFile(
    join(featureDir, 'node.yaml'),
    'id: readiness\nkind: feature\ntitle: 登录与授权\nscreens:\n  - login\n  - consent\n',
  )
  const loginYaml = 'title: 登录页\nhappen:\n  - 输入手机号登录\n'
  const consentYaml = 'title: 隐私同意页\nhappen:\n  - 点击同意并继续\n'
  const loginHtml = '<!doctype html><html><body><main id="login">登录</main></body></html>'
  const consentHtml = '<!doctype html><html><body><main id="consent">同意</main></body></html>'

  await writeFile(join(featureDir, 'screens', 'login.yaml'), loginYaml)
  await writeFile(join(featureDir, 'screens', 'consent.yaml'), consentYaml)
  await writeFile(join(featureDir, 'mockups', 'login.html'), loginHtml)
  await writeFile(join(featureDir, 'mockups', 'consent.html'), consentHtml)

  const loginDigest = mockupDigest(loginHtml)
  const consentDigest = mockupDigest(consentHtml)

  await writeFile(
    join(featureDir, 'runs', '1-define', 'review.json'),
    JSON.stringify(
      {
        screens: {
          login: { digest: loginDigest, confirmation: 'conf-login' },
          consent: { digest: consentDigest, confirmation: 'conf-consent' },
        },
      },
      null,
      2,
    ),
  )

  if (options?.withDevDone) {
    await mkdir(join(featureDir, 'runs', '2-develop'), { recursive: true })
    const revision = fingerprint({
      login: [loginDigest, 'job-1', 'conf-login'],
      consent: [consentDigest, 'job-1', 'conf-consent'],
    })
    await writeFile(
      join(featureDir, 'runs', '2-develop', 'screens.json'),
      JSON.stringify(
        {
          verifiedRevision: revision,
          jobs: {
            'job-1': {
              order: 1,
              status: '已完成',
              screens: { login: loginDigest, consent: consentDigest },
              specs: {
                login: sha256Text(loginYaml),
                consent: sha256Text(consentYaml),
              },
              confirmations: { login: 'conf-login', consent: 'conf-consent' },
              outcomes: { login: '已完成', consent: '已完成' },
            },
          },
        },
        null,
        2,
      ),
    )
  }

  await writeFile(
    join(featureDir, 'cases', 'index.yaml'),
    [
      '# 顶部注释应被保留',
      'feature: readiness',
      'gaps:',
      '  - screen: login',
      '    type: 另一种走法',
      '    reason: 登录页只有验证码一种走法',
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
      'name: 正常手机号登录',
      'given: 未登录测试号',
      'when: 输入测试号和固定验证码点击登录',
      'then: 进入下一步页面',
      'script: null',
      '',
    ].join('\n'),
  )

  if (options?.withUnassigned) {
    await mkdir(join(featureDir, 'cases', 'readiness-02'), { recursive: true })
    await writeFile(
      join(featureDir, 'cases', 'readiness-02', 'case.yaml'),
      [
        'id: readiness-02',
        'screen: null',
        'type: 和别的功能撞上',
        'round: 1',
        'verify: 人工',
        'name: 登录中途收到外部入口唤醒',
        'given: 停在登录页',
        'when: 触发外部快捷方式入口',
        'then: 完成登录后继续原入口',
        'script: null',
        '',
      ].join('\n'),
    )
  }

  return { root, featurePath, featureDir }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('product-cases-service', () => {
  it('reads 6-column coverage matrix, N/A gaps, missing counts, and unassigned row', async () => {
    const { root, featurePath } = await createCasesFixture({ withUnassigned: true })
    const snap = await readProductCases({ workspacePath: root, featurePath })

    expect(snap.featureId).toBe('readiness')
    expect(snap.situations).toHaveLength(6)
    expect(snap.blocks.map((b) => b.screenId)).toEqual(['login', 'consent', 'unassigned'])
    expect(snap.totalCases).toBe(2)

    const login = snap.blocks[0]
    expect(login.cells[0]).toMatchObject({ situation: '正常进入', count: 1, state: 'covered' })
    expect(login.cells[1]).toMatchObject({
      situation: '另一种走法',
      count: 0,
      gap: '登录页只有验证码一种走法',
      state: 'na',
    })
    expect(login.missing).toBe(4)
    expect(login.naCount).toBe(1)
    expect(snap.stationPassed).toBe(true)

    const unassigned = snap.blocks[2]
    expect(unassigned.isUnassigned).toBe(true)
    expect(unassigned.cells[5]).toMatchObject({
      situation: '和别的功能撞上',
      count: 1,
      state: 'covered',
    })
  })

  it('sets and clears N/A gaps while preserving index.yaml comments and blocking covered cells', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture()
    const before = await readProductCases({ workspacePath: root, featurePath })
    const login = before.blocks[0]

    // 已有用例的格子不能直接标为不适用
    await expect(
      executeProductCasesAction({
        action: 'setGap',
        workspacePath: root,
        featurePath,
        screenId: 'login',
        situation: '正常进入',
        reason: '不应该成功',
        expectedDigest: login.digest,
      }),
    ).rejects.toThrow('已有用例')

    const setRes = await executeProductCasesAction({
      action: 'setGap',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      situation: '中途打断',
      reason: '登录中切后台不保留临时输入',
      expectedDigest: login.digest,
    })
    expect(setRes.ok).toBe(true)

    const rawIndex = await readFile(join(featureDir, 'cases', 'index.yaml'), 'utf8')
    expect(rawIndex).toContain('# 顶部注释应被保留')
    expect(rawIndex).toContain('登录中切后台不保留临时输入')

    const mid = await readProductCases({ workspacePath: root, featurePath })
    expect(mid.blocks[0].missing).toBe(3)
    expect(mid.blocks[0].digest).not.toBe(login.digest)

    // 取消不适用
    await executeProductCasesAction({
      action: 'clearGap',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      situation: '中途打断',
      expectedDigest: mid.blocks[0].digest,
    })
    const after = await readProductCases({ workspacePath: root, featurePath })
    expect(after.blocks[0].missing).toBe(4)
  })

  it('creates, edits, deletes & archives cases without reusing deleted IDs', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture()
    // 预先在 removed/ 放入 readiness-05，验证自动分配跳过到 readiness-06
    await mkdir(join(featureDir, 'runs', '3-cases', 'removed', 'readiness-05'), {
      recursive: true,
    })

    const before = await readProductCases({ workspacePath: root, featurePath })
    const login = before.blocks[0]

    // 在已有 N/A 的格子新建用例应自动移除该 N/A
    const created = await executeProductCasesAction({
      action: 'saveCase',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      situation: '另一种走法',
      round: 2,
      verify: '素材',
      name: '一键本机号码登录',
      given: '测试手机插卡且未登录',
      when: '点击一键登录',
      then: '校验通过进入隐私同意页',
      materials: ['测试 SIM 卡'],
      expectedDigest: login.digest,
    })
    expect(created.caseId).toBe('readiness-06')

    const afterCreate = await readProductCases({ workspacePath: root, featurePath })
    expect(afterCreate.blocks[0].cells[1]).toMatchObject({
      situation: '另一种走法',
      count: 1,
      gap: '',
      state: 'covered',
    })

    // 编辑用例保留 script: null
    await executeProductCasesAction({
      action: 'saveCase',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-06',
      screenId: 'login',
      situation: '另一种走法',
      round: 1,
      verify: '人工',
      name: '一键本机号码登录（更新）',
      given: '测试手机插卡且未登录',
      when: '点击一键登录',
      then: '校验通过进入隐私同意页',
      expectedDigest: afterCreate.blocks[0].digest,
    })
    const editedYaml = await readFile(
      join(featureDir, 'cases', 'readiness-06', 'case.yaml'),
      'utf8',
    )
    expect(editedYaml).toContain('一键本机号码登录（更新）')
    expect(editedYaml).toContain('script: null')

    // 删掉该格唯一用例且同时标为不适用 -> 归档到 runs/3-cases/removed/readiness-06
    const beforeDelete = await readProductCases({ workspacePath: root, featurePath })
    const deleted = await executeProductCasesAction({
      action: 'deleteCase',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-06',
      screenId: 'login',
      expectedDigest: beforeDelete.blocks[0].digest,
      emptyMode: 'gap',
      gapReason: '本版本暂不开放一键登录',
    })
    expect(deleted.archivedPath).toBe(`${featurePath}/runs/3-cases/removed/readiness-06`)

    const archivedYaml = await readFile(
      join(featureDir, 'runs', '3-cases', 'removed', 'readiness-06', 'case.yaml'),
      'utf8',
    )
    expect(archivedYaml).toContain('readiness-06')
    const afterDelete = await readProductCases({ workspacePath: root, featurePath })
    expect(afterDelete.cases.some((c) => c.id === 'readiness-06')).toBe(false)
    expect(afterDelete.blocks[0].cells[1]).toMatchObject({
      state: 'na',
      gap: '本版本暂不开放一键登录',
    })
  })

  it('后台服务缺失不回退为草稿，切项目和符号链接拒绝写入', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture()
    const snap = await readProductCases({ workspacePath: root, featurePath })
    await expect(
      executeProductCasesAction({
        action: 'author',
        workspacePath: root,
        featurePath,
        mode: 'write',
        requestId: 'test',
      }),
    ).rejects.toThrow('后台派发服务未就绪')
    // assertCurrent 拒绝
    await expect(
      executeProductCasesAction(
        {
          action: 'toggleSeen',
          workspacePath: root,
          featurePath,
          caseId: 'readiness-01',
          screenId: 'login',
          expectedDigest: snap.blocks[0].digest,
        },
        {
          assertCurrent: () => {
            throw new Error('工作空间已切换')
          },
        },
      ),
    ).rejects.toThrow('工作空间已切换')

    // 符号链接越界拒绝
    const outside = await mkdtemp(join(tmpdir(), 'cclink-outside-'))
    tempDirs.push(outside)
    await symlink(outside, join(featureDir, 'runs', '4-iterate'))
    await expect(readProductCases({ workspacePath: root, featurePath })).rejects.toThrow('符号链接')
  })

  it('rejects non-feature dirs, enforces design confirmation, matches existing-impl devDone, and rolls back index.yaml on delete failure', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture({ withDevDone: false })

    // 1) 非 feature 目录（如 group）拒绝读写
    await writeFile(
      join(root, 'product', '1-基础界面', 'node.yaml'),
      'id: group-1\nkind: group\ntitle: 基础界面\n',
    )
    await expect(
      readProductCases({ workspacePath: root, featurePath: 'product/1-基础界面' }),
    ).rejects.toThrow('不是功能节点')

    // 2) 定稿与清单就绪独立
    await writeFile(join(featureDir, 'runs', '1-define', 'review.json'), '{"screens":{}}')
    const unconfirmedDesign = await readProductCases({ workspacePath: root, featurePath })
    expect(unconfirmedDesign.blocks[0].designConfirmed).toBe(false)
    expect(unconfirmedDesign.stationPassed).toBe(true)
    // 3) 恢复设计定稿并模拟「已完成（原有实现）」验收 devDone 语义对齐
    const loginHtml = await readFile(join(featureDir, 'mockups', 'login.html'), 'utf8')
    const consentHtml = await readFile(join(featureDir, 'mockups', 'consent.html'), 'utf8')
    const loginDigest = mockupDigest(loginHtml)
    const consentDigest = mockupDigest(consentHtml)
    await writeFile(
      join(featureDir, 'runs', '1-define', 'review.json'),
      JSON.stringify({
        screens: {
          login: { digest: loginDigest, confirmation: 'c1' },
          consent: { digest: consentDigest, confirmation: 'c2' },
        },
      }),
    )
    await mkdir(join(featureDir, 'runs', '2-develop'), { recursive: true })
    const rev = fingerprint({
      login: [loginDigest, 'j1', 'c1'],
      consent: [consentDigest, 'j1', 'c2'],
    })
    await writeFile(
      join(featureDir, 'runs', '2-develop', 'screens.json'),
      JSON.stringify({
        verifiedRevision: rev,
        jobs: {
          j1: {
            order: 1,
            status: '已完成（原有实现）',
            screens: { login: loginDigest, consent: consentDigest },
            confirmations: { login: 'c1', consent: 'c2' },
            outcomes: { login: '已完成（原有实现）', consent: '已完成（原有实现）' },
          },
        },
      }),
    )
    const existingImplSnap = await readProductCases({ workspacePath: root, featurePath })
    expect(existingImplSnap.developmentDone).toBe(true)

    // 4) deleteCase 在写入 authoring.json 失败时同时回滚目录与 cases/index.yaml
    const indexBefore = await readFile(join(featureDir, 'cases', 'index.yaml'), 'utf8')
    let callCount = 0
    await expect(
      executeProductCasesAction(
        {
          action: 'deleteCase',
          workspacePath: root,
          featurePath,
          caseId: 'readiness-01',
          screenId: 'login',
          expectedDigest: existingImplSnap.blocks[0].digest,
          emptyMode: 'gap',
          gapReason: '不应残留的不适用理由',
        },
        {
          assertCurrent: () => {
            callCount += 1
            // 第 7 次 assertCurrent 对应写 authoring.json 前后，触发回滚
            if (callCount >= 7) throw new Error('模拟切工作空间中断')
          },
        },
      ),
    ).rejects.toThrow('模拟切工作空间中断')

    const restoredCase = await readFile(
      join(featureDir, 'cases', 'readiness-01', 'case.yaml'),
      'utf8',
    )
    expect(restoredCase).toContain('readiness-01')
    const indexAfter = await readFile(join(featureDir, 'cases', 'index.yaml'), 'utf8')
    expect(indexAfter).toBe(indexBefore)
  })

  it('clears stale iterate confirmation & final on case/gap mutations and supports creating unassigned case from scratch', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture({ withDevDone: true })
    await mkdir(join(featureDir, 'runs', '4-iterate'), { recursive: true })
    await writeFile(
      join(featureDir, 'runs', '4-iterate', 'screens.json'),
      JSON.stringify({
        confirmed: { login: { digest: 'old', confirmation: 'c' } },
        final: { signedAt: '2026-12-27' },
      }),
    )

    // 新建跨画面用例（初始无 unassigned 块）
    const created = await executeProductCasesAction({
      action: 'saveCase',
      workspacePath: root,
      featurePath,
      screenId: 'unassigned',
      situation: '和别的功能撞上',
      round: 1,
      verify: '人工',
      name: '跨画面中断恢复',
      given: '登录流程进行中',
      when: '来电打断后回到应用',
      then: '回到原页面继续',
      expectedDigest: 'new-unassigned-block',
    })
    expect(created.caseId).toBe('readiness-02')

    const iterateAfter = JSON.parse(
      await readFile(join(featureDir, 'runs', '4-iterate', 'screens.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(iterateAfter.final).toBeUndefined()

    // 修改 login 的 gap 应清理 iterate.confirmed.login
    const snap = await readProductCases({ workspacePath: root, featurePath })
    await executeProductCasesAction({
      action: 'setGap',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      situation: '中途打断',
      reason: '无需单独测试',
      expectedDigest: snap.blocks[0].digest,
    })
    const iterateAfterGap = JSON.parse(
      await readFile(join(featureDir, 'runs', '4-iterate', 'screens.json'), 'utf8'),
    ) as { confirmed?: Record<string, unknown> }
    expect(iterateAfterGap.confirmed?.login).toBeUndefined()
  })

  it('stale does not lock the checklist, preserves unrelated screen failures, removes empty unassigned row after deleting last unassigned case, and degrades gracefully on corrupted aux JSON when reading', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture({ withUnassigned: true })
    await mkdir(join(featureDir, 'runs', '3-cases'), { recursive: true })
    await writeFile(
      join(featureDir, 'runs', '3-cases', 'authoring.json'),
      JSON.stringify({
        status: '执行失败',
        message: 'consent 写作超时',
        targets: ['consent'],
        reviews: {
          login: { design: 'old-design-digest', digest: 'old-digest' },
        },
      }),
    )

    const afterAuthor = await readProductCases({ workspacePath: root, featurePath })
    expect(afterAuthor.blocks[0].changed).toBe(true)
    expect(afterAuthor.stationPassed).toBe(true)
    expect(afterAuthor.authoringStatus).toBe('执行失败')
    // 3) 删掉最后一条 unassigned 跨画面用例（later）后，空 unassigned 块不再残留阻塞
    const unassignedBlock = afterAuthor.blocks.find((b) => b.screenId === 'unassigned')!
    await executeProductCasesAction({
      action: 'deleteCase',
      workspacePath: root,
      featurePath,
      caseId: 'readiness-02',
      screenId: 'unassigned',
      expectedDigest: unassignedBlock.digest,
      emptyMode: 'later',
    })
    const afterDelUnassigned = await readProductCases({ workspacePath: root, featurePath })
    expect(afterDelUnassigned.blocks.some((b) => b.screenId === 'unassigned')).toBe(false)

    // 4) 只读模式下辅助 JSON 损坏降级到 issues，不阻塞读取 cases/*.yaml
    await writeFile(join(featureDir, 'runs', '3-cases', 'authoring.json'), '{broken')
    const degraded = await readProductCases({ workspacePath: root, featurePath })
    expect(degraded.totalCases).toBe(1)
    expect(degraded.issues.some((i) => i.includes('authoring.json'))).toBe(true)
  })
})

it('旧版定稿混合新增场景时保留已开发页，关联决策更新只使场景摘要失效', async () => {
  const { root, featureDir, featurePath } = await createCasesFixture({ withDevDone: true })
  const { executeProductDefineAction } = await import('./product-define-service')
  const target = { workspacePath: root, featurePath }
  const node = join(featureDir, 'node.yaml')
  await writeFile(node, (await readFile(node, 'utf8')) + 'asks: [同步时间]\naskLinks: {sync: [0]}')
  await mkdir(join(featureDir, 'scenes'))
  await writeFile(join(featureDir, 'scenes/sync.yaml'), 'id: sync\nname: 同步')
  await executeProductDefineAction({ ...target, action: 'answerAsk', askIndex: 0, choice: '立即' })
  const blocks = (await readProductCases(target)).blocks
  expect(blocks.map((b) => b.screenId)).toEqual(['login', 'consent', 'sync'])
  await executeProductDefineAction({
    ...target,
    action: 'confirm',
    screenId: 'sync',
    expectedDigest: blocks[2].designDigest,
  })
  const before = await readProductCases(target)
  expect(before.designDone).toBe(true)
  expect(before.developmentDone).toBe(false)
  expect(before.blocks[0]).toMatchObject({ digestVersion: 1, developmentDone: true })
  await executeProductDefineAction({ ...target, action: 'answerAsk', askIndex: 0, choice: '稍后' })
  const after = await readProductCases(target)
  expect(after.blocks[0].digest).toBe(before.blocks[0].digest)
  expect(after.blocks[2].designConfirmed).toBe(false)
  expect(after.blocks[2].digest).not.toBe(before.blocks[2].digest)
})

it('旧规则选择原子生成条目，保留其他问题与决定，拒绝伪造选择和重复拍板', async () => {
  const { root, featurePath, featureDir } = await createCasesFixture()
  const target = { workspacePath: root, featurePath }
  const file = join(featureDir, 'runs/3-cases/authoring.json')
  await mkdir(join(featureDir, 'runs/3-cases'))
  await writeFile(
    file,
    JSON.stringify({
      status: '需你定',
      questions: [
        {
          id: 'q1',
          screen: 'login',
          targetScreen: 'consent',
          type: '输错或拒绝',
          text: '拒绝授权后',
          options: ['回首页', '留在原页'],
        },
        { id: 'q2', screen: 'login', text: '弱网怎么办' },
      ],
    }),
  )
  const before = await readProductCases(target)
  expect(before.stationPassed).toBe(false)
  const answer = {
    ...target,
    action: 'answerQuestion' as const,
    questionId: 'q1',
    expectedQuestion: before.questions[0].revision,
    choice: '回首页',
  }
  await expect(executeProductCasesAction({ ...answer, choice: '忽略' })).rejects.toThrow('选项')
  const first = await executeProductCasesAction(answer)
  await expect(executeProductCasesAction(answer)).rejects.toThrow('变化')
  const mid = await readProductCases(target)
  expect(mid.questions).toHaveLength(1)
  expect(mid.cases.find((c) => c.id === first.caseId)).toMatchObject({
    screen: 'consent',
    type: '输错或拒绝',
    then: '回首页',
  })
  await executeProductCasesAction({
    ...answer,
    questionId: 'q2',
    expectedQuestion: mid.questions[0].revision,
    choice: '允许重试',
  })
  expect(await readProductCases(target)).toMatchObject({
    stationPassed: true,
    totalCases: 3,
    questions: [],
  })
  expect(
    JSON.parse(await readFile(file, 'utf8')).decisions.map((d: { choice: string }) => d.choice),
  ).toEqual(['回首页', '允许重试'])
})
it('快捷新增、切换校验类型与直接删除均校验当前页摘要，0 项不放行', async () => {
  const { root, featurePath } = await createCasesFixture()
  const target = { workspacePath: root, featurePath }
  const read = () => readProductCases(target)
  const changes = async () => ({
    ...target,
    screenId: 'login',
    expectedDigest: (await read()).blocks[0].digest,
  })
  const before = await changes()
  await executeProductCasesAction({ ...before, action: 'deleteCase', caseId: 'readiness-01' })
  expect((await read()).stationPassed).toBe(false)
  await expect(
    executeProductCasesAction({ ...before, action: 'quickAdd', name: '拒绝后返回' }),
  ).rejects.toThrow('已变动')
  const { caseId } = await executeProductCasesAction({
    ...(await changes()),
    action: 'quickAdd',
    name: '拒绝后返回',
  })
  for (const verify of ['人工', '机器']) {
    await executeProductCasesAction({
      ...(await changes()),
      action: 'toggleVerify',
      caseId: caseId!,
    })
    expect((await read()).cases[0]).toMatchObject({ verify, name: '拒绝后返回' })
  }
  expect((await read()).stationPassed).toBe(true)
})

it('拍板跨文件写入中断时原问题和用例目录同时回退', async () => {
  const { root, featurePath, featureDir } = await createCasesFixture()
  const target = { workspacePath: root, featurePath }
  await mkdir(join(featureDir, 'runs/3-cases'))
  const file = join(featureDir, 'runs/3-cases/authoring.json')
  const original = JSON.stringify({
    questions: [{ id: 'q', screen: 'login', text: '是否重试', options: ['重试', '取消'] }],
  })
  await writeFile(file, original)
  const q = (await readProductCases(target)).questions[0]
  const created = join(featureDir, 'cases/readiness-02/case.yaml')
  let failed = false
  await expect(
    executeProductCasesAction(
      {
        ...target,
        action: 'answerQuestion',
        questionId: q.id,
        expectedQuestion: q.revision,
        choice: '重试',
      },
      {
        assertCurrent: () => {
          if (!failed && existsSync(created)) {
            failed = true
            throw Error('模拟写入中断')
          }
        },
      },
    ),
  ).rejects.toThrow('模拟写入中断')
  expect(await readFile(file, 'utf8')).toBe(original)
  expect(existsSync(created)).toBe(false)
  expect(existsSync(join(root, 'product/pending-change.yaml'))).toBe(false)
})
it('旧版定稿继续兼容，已记录的清单同步基线能识别中文和规格变化', async () => {
  const { root, featurePath, featureDir } = await createCasesFixture()
  const target = { workspacePath: root, featurePath }
  const initial = await readProductCases(target)
  await executeProductCasesAction({
    ...target,
    action: 'quickAdd',
    screenId: 'login',
    name: '检查登录按钮',
    expectedDigest: initial.blocks[0].digest,
  })
  const path = join(featureDir, 'mockups/login.html')
  const original = await readFile(path, 'utf8')
  await writeFile(path, original.replace('登录', '注册'))
  const after = await readProductCases(target)
  expect(after.blocks[0]).toMatchObject({ changed: true, reviewStatus: 'stale', digestVersion: 1 })
  expect(after.blocks[1].changed).toBe(false)
  await writeFile(path, original)
  await writeFile(join(featureDir, 'screens/login.yaml'), 'title: 登录页\nhappen: [手机登录]')
  expect((await readProductCases(target)).blocks[0].changed).toBe(true)
})
