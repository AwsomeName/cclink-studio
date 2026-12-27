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
    expect(login.confirmReason).toContain('缺用例')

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

  it('supports pre-confirmation, full confirmation into runs/4-iterate/screens.json, and withdrawal', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture({ withDevDone: false })

    // 先把剩余缺格补齐为不适用
    const fillMissing = async (screenId: string) => {
      const snap = await readProductCases({ workspacePath: root, featurePath })
      const block = snap.blocks.find((b) => b.screenId === screenId)!
      for (const cell of block.cells) {
        if (cell.state === 'missing') {
          const latest = await readProductCases({ workspacePath: root, featurePath })
          const latestBlock = latest.blocks.find((b) => b.screenId === screenId)!
          await executeProductCasesAction({
            action: 'setGap',
            workspacePath: root,
            featurePath,
            screenId,
            situation: cell.situation,
            reason: `不适用：${screenId}-${cell.situation}`,
            expectedDigest: latestBlock.digest,
          })
        }
      }
    }

    await fillMissing('login')
    await fillMissing('consent')

    // 预先写入旧 final，验证确认用例时会清除 stale final
    await mkdir(join(featureDir, 'runs', '4-iterate'), { recursive: true })
    await writeFile(
      join(featureDir, 'runs', '4-iterate', 'screens.json'),
      JSON.stringify({ final: { signedAt: '2026-01-01' } }),
    )

    const readySnap = await readProductCases({ workspacePath: root, featurePath })
    expect(readySnap.missingCells).toBe(0)
    expect(readySnap.canConfirmAll).toBe(true)

    // 单块确认（预确认）
    await executeProductCasesAction({
      action: 'confirmBlock',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDigest: readySnap.blocks[0].digest,
    })

    // 全部确认
    const midSnap = await readProductCases({ workspacePath: root, featurePath })
    expect(midSnap.blocks[0].confirmed).toBe(true)
    expect(midSnap.blocks[1].confirmed).toBe(false)

    await executeProductCasesAction({
      action: 'confirmAll',
      workspacePath: root,
      featurePath,
      screens: Object.fromEntries(midSnap.blocks.map((b) => [b.screenId, b.digest])),
    })

    const confirmedSnap = await readProductCases({ workspacePath: root, featurePath })
    expect(confirmedSnap.allCasesConfirmed).toBe(true)
    expect(confirmedSnap.developmentDone).toBe(false)
    expect(confirmedSnap.stationPassed).toBe(false)

    const iterateRaw = JSON.parse(
      await readFile(join(featureDir, 'runs', '4-iterate', 'screens.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(iterateRaw.final).toBeUndefined()
    expect(Object.keys(iterateRaw.confirmed as Record<string, unknown>).sort()).toEqual([
      'consent',
      'login',
    ])

    // 撤回 login 确认
    await executeProductCasesAction({
      action: 'withdrawConfirm',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDigest: confirmedSnap.blocks[0].digest,
    })
    const withdrawnSnap = await readProductCases({ workspacePath: root, featurePath })
    expect(withdrawnSnap.blocks[0].confirmed).toBe(false)
    expect(withdrawnSnap.allCasesConfirmed).toBe(false)
  })

  it('marks stationPassed=true when developmentDone and all blocks confirmed', async () => {
    const { root, featurePath } = await createCasesFixture({ withDevDone: true })
    for (const screenId of ['login', 'consent']) {
      for (const sit of [
        '正常进入',
        '另一种走法',
        '输错或拒绝',
        '中途打断',
        '打断后恢复',
        '和别的功能撞上',
      ] as const) {
        const snap = await readProductCases({ workspacePath: root, featurePath })
        const block = snap.blocks.find((b) => b.screenId === screenId)!
        const cell = block.cells.find((c) => c.situation === sit)!
        if (cell.state === 'missing') {
          await executeProductCasesAction({
            action: 'setGap',
            workspacePath: root,
            featurePath,
            screenId,
            situation: sit,
            reason: '已覆盖或无需测试',
            expectedDigest: block.digest,
          })
        }
      }
    }
    const ready = await readProductCases({ workspacePath: root, featurePath })
    await executeProductCasesAction({
      action: 'confirmAll',
      workspacePath: root,
      featurePath,
      screens: Object.fromEntries(ready.blocks.map((b) => [b.screenId, b.digest])),
    })
    const passed = await readProductCases({ workspacePath: root, featurePath })
    expect(passed.developmentDone).toBe(true)
    expect(passed.allCasesConfirmed).toBe(true)
    expect(passed.stationPassed).toBe(true)
  })

  it('records authoring request & opinion and generates prompt; rejects symlink escape and assertCurrent failure', async () => {
    const { root, featurePath, featureDir } = await createCasesFixture()
    const snap = await readProductCases({ workspacePath: root, featurePath })

    const authorRes = await executeProductCasesAction({
      action: 'author',
      workspacePath: root,
      featurePath,
      mode: 'missing',
      note: '重点补齐弱网和拒绝权限',
    })
    expect(authorRes.prompt).toContain('补齐覆盖表缺格')
    expect(authorRes.prompt).toContain('重点补齐弱网和拒绝权限')

    const opinionRes = await executeProductCasesAction({
      action: 'author',
      workspacePath: root,
      featurePath,
      mode: 'opinion',
      screenId: 'login',
      caseId: 'readiness-01',
      note: '补充失败后的错误提示断言',
      expectedDigest: snap.blocks[0].digest,
    })
    expect(opinionRes.prompt).toContain('readiness-01')
    const afterOpinion = await readProductCases({ workspacePath: root, featurePath })
    expect(afterOpinion.cases[0].opinion).toBe('补充失败后的错误提示断言')
    expect(afterOpinion.blocks[0].confirmReason).toBe('用户意见待修改')

    // assertCurrent 拒绝
    await expect(
      executeProductCasesAction(
        {
          action: 'toggleSeen',
          workspacePath: root,
          featurePath,
          caseId: 'readiness-01',
          screenId: 'login',
          expectedDigest: afterOpinion.blocks[0].digest,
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

    // 2) 未确认第 1 站设计时，拒绝确认用例块
    await writeFile(join(featureDir, 'runs', '1-define', 'review.json'), '{"screens":{}}')
    const unconfirmedDesign = await readProductCases({ workspacePath: root, featurePath })
    expect(unconfirmedDesign.blocks[0].designConfirmed).toBe(false)
    expect(unconfirmedDesign.blocks[0].confirmReason).toBe('需先确认第 1 站设计定稿')
    await expect(
      executeProductCasesAction({
        action: 'confirmBlock',
        workspacePath: root,
        featurePath,
        screenId: 'login',
        expectedDigest: unconfirmedDesign.blocks[0].digest,
      }),
    ).rejects.toThrow('需先确认第 1 站设计定稿')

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

  it('supports syncDesign, preserves unrelated screen failure status on author, removes empty unassigned row after deleting last unassigned case, and degrades gracefully on corrupted aux JSON when reading', async () => {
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

    // 1) login 显示设计已改·待同步，syncDesign 后解除 changed 阻塞
    const beforeSync = await readProductCases({ workspacePath: root, featurePath })
    expect(beforeSync.blocks[0].changed).toBe(true)
    expect(beforeSync.blocks[0].confirmReason).toBe('设计已改 · 待同步')
    await executeProductCasesAction({
      action: 'syncDesign',
      workspacePath: root,
      featurePath,
      screenId: 'login',
      expectedDigest: beforeSync.blocks[0].digest,
    })
    const afterSync = await readProductCases({ workspacePath: root, featurePath })
    expect(afterSync.blocks[0].changed).toBe(false)

    // 2) 对 login 发起 author 不应抹除 consent 的执行失败告警目标
    await executeProductCasesAction({
      action: 'author',
      workspacePath: root,
      featurePath,
      mode: 'screen',
      screenId: 'login',
      expectedDigest: afterSync.blocks[0].digest,
    })
    const afterAuthor = await readProductCases({ workspacePath: root, featurePath })
    expect(afterAuthor.blocks[1].confirmReason).toBe('用例任务执行失败')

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
