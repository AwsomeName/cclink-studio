import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { designDigest } from './product-digest'
import { executeProductDefineAction } from './product-define-service'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createSampleWorkspace(): Promise<{
  ws: string
  featurePath: string
  htmlA: string
  digestA: string
}> {
  const ws = await realpath(await mkdtemp(join(tmpdir(), 'studio-define-svc-')))
  tempDirs.push(ws)
  const featurePath = 'product/1-基础界面/workbench'
  const featureDir = join(ws, featurePath)
  await mkdir(join(ws, 'product/_shared/mockup-kit'), { recursive: true })
  await mkdir(join(featureDir, 'screens'), { recursive: true })
  await mkdir(join(featureDir, 'mockups'), { recursive: true })

  const htmlA =
    '<!doctype html><html><head><link rel="stylesheet" href="../../../_shared/mockup-kit/frame.css"></head><body><section data-state="首次进入"><h1>方案A</h1></section></body></html>'
  await writeFile(
    join(featureDir, 'node.yaml'),
    'id: workbench\nkind: feature\ntitle: 横屏工作台\nscreens: [workbench]\n',
  )
  await writeFile(
    join(featureDir, 'screens/workbench.yaml'),
    'name: 横屏工作台\nstates:\n  - {name: 首次进入, desc: 说明A}\n',
  )
  await writeFile(join(featureDir, 'mockups/workbench.html'), htmlA)
  return {
    ws,
    featurePath,
    htmlA,
    digestA: designDigest(
      htmlA,
      parse(await readFile(join(featureDir, 'screens/workbench.yaml'), 'utf8')),
      'workbench',
    ),
  }
}

describe('executeProductDefineAction', () => {
  it('支持确认设计与撤回确认，且拒绝过期 digest 防误签', async () => {
    const { ws, featurePath, htmlA, digestA } = await createSampleWorkspace()

    // 过期摘要被拒绝
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        expectedDigest: 'stale-digest',
      }),
    ).rejects.toThrow('已发生变动')

    // 正常确认落盘 review.json
    const confirmed = await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    expect(confirmed).toMatchObject({ ok: true, action: 'confirm', digest: digestA })
    expect(confirmed.confirmation).toBeTruthy()

    const reviewPath = join(ws, featurePath, 'runs/1-define/review.json')
    const review = JSON.parse(await readFile(reviewPath, 'utf8'))
    expect(review.screens.workbench).toMatchObject({
      digest: digestA,
      confirmation: confirmed.confirmation,
    })

    // 重复确认幂等保留同一 confirmation
    const repeat = await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    expect(repeat.confirmation).toBe(confirmed.confirmation)

    // 撤回确认移除 digest，不误删原文件
    const withdrawn = await executeProductDefineAction({
      action: 'withdraw',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    expect(withdrawn.ok).toBe(true)
    const afterWithdraw = JSON.parse(await readFile(reviewPath, 'utf8'))
    expect(afterWithdraw.screens.workbench.digest).toBeUndefined()
    expect(await readFile(join(ws, featurePath, 'mockups/workbench.html'), 'utf8')).toBe(htmlA)
  })

  it('挑方案 B 时归档 A、提升 B 并修正 _shared 相对路径，且存在 B 时禁止直接确认', async () => {
    const { ws, featurePath, digestA } = await createSampleWorkspace()
    const featureDir = join(ws, featurePath)
    await mkdir(join(featureDir, 'mockups/b'), { recursive: true })

    const htmlB =
      '<!doctype html><html><head><link rel="stylesheet" href="../../../../_shared/mockup-kit/frame.css"></head><body><section data-state="首次进入"><div>方案B布局</div></section></body></html>'
    await writeFile(
      join(featureDir, 'screens/workbench.b.yaml'),
      'name: 横屏工作台（方案B）\nstates:\n  - {name: 首次进入, desc: 说明B}\n',
    )
    await writeFile(join(featureDir, 'mockups/b/workbench.html'), htmlB)

    // 存在 B 方案时禁止直接确认
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        expectedDigest: digestA,
      }),
    ).rejects.toThrow('先挑选方案 A 或方案 B')

    // 采用方案 B
    const picked = await executeProductDefineAction({
      action: 'pick',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      side: 'b',
    })
    expect(picked.ok).toBe(true)
    expect(picked.archivedPaths?.length).toBe(2)

    // A 已归档到 history/
    const archivedHtml = await readFile(
      join(featureDir, 'runs/1-define/history/a-workbench.html'),
      'utf8',
    )
    expect(archivedHtml).toContain('方案A')

    // B 已提升到正式 A 位，且 ../../../../_shared/ 已自动调整为 ../../../_shared/
    const promotedHtml = await readFile(join(featureDir, 'mockups/workbench.html'), 'utf8')
    expect(promotedHtml).toContain('方案B布局')
    expect(promotedHtml).toContain('href="../../../_shared/mockup-kit/frame.css"')
    expect(promotedHtml).not.toContain('../../../../_shared/')

    // 原 B 文件与空目录已清理
    await expect(stat(join(featureDir, 'screens/workbench.b.yaml'))).rejects.toThrow()
    await expect(stat(join(featureDir, 'mockups/b'))).rejects.toThrow()

    // review.json 记 pick=b 且无确认 digest
    const review = JSON.parse(await readFile(join(featureDir, 'runs/1-define/review.json'), 'utf8'))
    expect(review.screens.workbench.pick).toBe('b')
    expect(review.screens.workbench.digest).toBeUndefined()
  })

  it('重画写入 redraw.json 与 tasks/<turnId>.json 并生成包含文件与意见的指令', async () => {
    const { ws, featurePath } = await createSampleWorkspace()
    const res = await executeProductDefineAction({
      action: 'redraw',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      note: '把底部按钮高度增加到 48px',
    })
    expect(res.ok).toBe(true)
    expect(res.turnId).toBeTruthy()
    expect(res.prompt).toContain('product/1-基础界面/workbench/screens/workbench.yaml')
    expect(res.prompt).toContain('product/1-基础界面/workbench/mockups/workbench.html')
    expect(res.prompt).toContain('把底部按钮高度增加到 48px')

    const redrawJson = JSON.parse(
      await readFile(join(ws, featurePath, 'runs/1-define/redraw.json'), 'utf8'),
    )
    expect(redrawJson.workbench).toMatchObject({
      turnId: res.turnId,
      state: 'queued',
      note: '把底部按钮高度增加到 48px',
    })
    const taskJson = JSON.parse(
      await readFile(join(ws, featurePath, `runs/1-define/tasks/${res.turnId}.json`), 'utf8'),
    )
    expect(taskJson.screen).toBe('workbench')
  })

  it('拒绝开发中画面、非本功能画面和符号链接逃逸写入', async () => {
    const { ws, featurePath, digestA } = await createSampleWorkspace()
    const featureDir = join(ws, featurePath)

    // 非本功能画面被拒
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'other-screen',
        expectedDigest: digestA,
      }),
    ).rejects.toThrow('只能操作本功能自己的画面')

    // 开发中画面被拒
    await mkdir(join(featureDir, 'runs/2-develop'), { recursive: true })
    await writeFile(
      join(featureDir, 'runs/2-develop/screens.json'),
      JSON.stringify({
        jobs: { j1: { order: 1, status: '开发中', screens: { workbench: digestA } } },
      }),
    )
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        expectedDigest: digestA,
      }),
    ).rejects.toThrow('先停下本画面的开发任务')

    // 符号链接 product/ 逃逸被拒
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'studio-define-out-')))
    const linkWs = await realpath(await mkdtemp(join(tmpdir(), 'studio-define-link-')))
    tempDirs.push(outside, linkWs)
    await symlink(outside, join(linkWs, 'product'))
    await expect(
      executeProductDefineAction({
        action: 'redraw',
        workspacePath: linkWs,
        featurePath: 'product/f1',
        screenId: 's1',
      }),
    ).rejects.toThrow('符号链接')
  })

  it('拦截内部二级子目录符号链接、.b 绕过、损坏状态文件和工作空间切换中断', async () => {
    const { ws, featurePath, digestA } = await createSampleWorkspace()
    const featureDir = join(ws, featurePath)

    // .b 后缀绕过被拒
    await expect(
      executeProductDefineAction({
        action: 'redraw',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench.b',
      }),
    ).rejects.toThrow('画面标识格式无效')

    // assertCurrent 失效时直接中止，零写入
    await expect(
      executeProductDefineAction(
        {
          action: 'confirm',
          workspacePath: ws,
          featurePath,
          screenId: 'workbench',
          expectedDigest: digestA,
        },
        {
          assertCurrent: () => {
            throw new Error('工作空间已切换')
          },
        },
      ),
    ).rejects.toThrow('工作空间已切换')
    await expect(stat(join(featureDir, 'runs/1-define/review.json'))).rejects.toThrow()

    // 损坏的 runs/2-develop/screens.json fail-closed 拒绝写盘
    await mkdir(join(featureDir, 'runs/2-develop'), { recursive: true })
    await writeFile(join(featureDir, 'runs/2-develop/screens.json'), '{broken')
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        expectedDigest: digestA,
      }),
    ).rejects.toThrow('格式损坏')
    await rm(join(featureDir, 'runs'), { recursive: true, force: true })

    // 内部子目录 runs 为符号链接时禁止逃逸写盘
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'studio-define-sub-')))
    tempDirs.push(outside)
    await symlink(outside, join(featureDir, 'runs'))
    await expect(
      executeProductDefineAction({
        action: 'confirm',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        expectedDigest: digestA,
      }),
    ).rejects.toThrow('符号链接')
    await rm(join(featureDir, 'runs'), { force: true })

    // review.json 损坏时挑 B 前置失败，不产生孤立归档也不删 B
    await mkdir(join(featureDir, 'runs/1-define'), { recursive: true })
    await writeFile(join(featureDir, 'runs/1-define/review.json'), '[]')
    await mkdir(join(featureDir, 'mockups/b'), { recursive: true })
    await writeFile(join(featureDir, 'screens/workbench.b.yaml'), 'name: B\n')
    await expect(
      executeProductDefineAction({
        action: 'pick',
        workspacePath: ws,
        featurePath,
        screenId: 'workbench',
        side: 'b',
      }),
    ).rejects.toThrow('不是有效对象')
    await expect(stat(join(featureDir, 'screens/workbench.b.yaml'))).resolves.toBeTruthy()
    await expect(stat(join(featureDir, 'runs/1-define/history'))).rejects.toThrow()
  })

  it('支持待你定决策写入与撤回，并在撤回设计定稿时联动清理 runs/4-iterate/screens.json', async () => {
    const { ws, featurePath, htmlA } = await createSampleWorkspace()
    const featureDir = join(ws, featurePath)
    await writeFile(
      join(featureDir, 'node.yaml'),
      [
        'id: workbench',
        'kind: feature',
        'title: 横屏工作台',
        'screens: [workbench]',
        'asks:',
        '  - q: 离线模式是否允许继续录音',
        '    suggest: 允许本地缓存并提示稍后同步',
        '    other:',
        '      - 禁止录音并提示联网',
        '',
      ].join('\n'),
    )

    // 拒绝非法选项
    await expect(
      executeProductDefineAction({
        action: 'answerAsk',
        workspacePath: ws,
        featurePath,
        askIndex: 0,
        choice: '不在备选中的方案',
      }),
    ).rejects.toThrow('请选择已有的待你定方案')

    // 写入合法决策
    const answered = await executeProductDefineAction({
      action: 'answerAsk',
      workspacePath: ws,
      featurePath,
      askIndex: 0,
      choice: '按推荐',
    })
    expect(answered).toMatchObject({ ok: true, action: 'answerAsk' })
    const reviewAfterAsk = JSON.parse(
      await readFile(join(featureDir, 'runs/1-define/review.json'), 'utf8'),
    )
    expect(reviewAfterAsk.asks['0']).toBe('按推荐')

    const digestA = designDigest(
      htmlA,
      parse(await readFile(join(featureDir, 'screens/workbench.yaml'), 'utf8')),
      'workbench',
      parse(await readFile(join(featureDir, 'node.yaml'), 'utf8')),
      reviewAfterAsk.asks,
    )
    // 确认设计后写入 runs/4-iterate/screens.json，再撤回设计定稿应清理过期确认与 final
    await executeProductDefineAction({
      action: 'confirm',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    await mkdir(join(featureDir, 'runs/4-iterate'), { recursive: true })
    await writeFile(
      join(featureDir, 'runs/4-iterate/screens.json'),
      JSON.stringify({
        confirmed: { workbench: { digest: 'd1', confirmation: 'c1' } },
        final: { signedAt: '2026-12-27' },
      }),
    )
    await executeProductDefineAction({
      action: 'withdraw',
      workspacePath: ws,
      featurePath,
      screenId: 'workbench',
      expectedDigest: digestA,
    })
    const iterateAfterWithdraw = JSON.parse(
      await readFile(join(featureDir, 'runs/4-iterate/screens.json'), 'utf8'),
    )
    expect(iterateAfterWithdraw.confirmed?.workbench).toBeUndefined()
    expect(iterateAfterWithdraw.final).toBeUndefined()
  })
})

it('场景无需 HTML 即可定稿、撤回，旧的中文文案摘要不能重签', async () => {
  const { ws, featurePath, htmlA, digestA } = await createSampleWorkspace()
  const target = { workspacePath: ws, featurePath }
  await mkdir(join(ws, featurePath, 'scenes'))
  await writeFile(join(ws, featurePath, 'scenes/sync.yaml'), 'id: sync\nresult: 已同步')
  const expectedDigest = designDigest(null, { id: 'sync', result: '已同步' }, 'sync')
  const scene = { ...target, screenId: 'sync', expectedDigest }
  expect(await executeProductDefineAction({ ...scene, action: 'confirm' })).toMatchObject({
    digestVersion: 2,
    digest: expectedDigest,
  })
  const path = join(ws, featurePath, 'runs/1-define/review.json')
  expect(JSON.parse(await readFile(path, 'utf8')).screens.sync.digestVersion).toBe(2)
  await executeProductDefineAction({ ...scene, action: 'withdraw' })
  expect(JSON.parse(await readFile(path, 'utf8')).screens.sync.digest).toBeUndefined()
  await writeFile(join(ws, featurePath, 'mockups/workbench.html'), htmlA.replace('方案A', '布局A'))
  await expect(
    executeProductDefineAction({
      ...target,
      action: 'confirm',
      screenId: 'workbench',
      expectedDigest: digestA,
    }),
  ).rejects.toThrow('变动')
})
