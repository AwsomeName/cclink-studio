// Invoked only by the disposable Studio + loopback Host smoke harness.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export async function checkHistory(test) {
  const { workspace, machineId, remote, remoteHashes, readHashes, reboot } = test
  const reverse = process.argv.includes('--remote-limit-history')
  const ids = [
    'agent-1723330000000-7kkpn',
    'agent-default',
    'codex-' + randomUUID(),
    'agent-' + randomUUID(),
    'codex-' + randomUUID() + '-copy',
  ]
  const cases = ids.map((id, i) => ({
    id,
    title: 'HISTORY-' + i,
    seed: 'PX' + randomUUID().slice(0, 6).toUpperCase(),
    middle: 'MK' + randomUUID().slice(0, 6).toUpperCase(),
    tail: 'TX' + randomUUID().slice(0, 6).toUpperCase(),
    rows: [0, 1].map(() => String(100000 + (parseInt(randomUUID().slice(0, 8), 16) % 900000))),
  }))
  await test.input.waitFor()
  await delay(1000)
  const seeded = await test.page.evaluate(
    async ({ workspace, cases }) => {
      const api = window.cclinkStudio
      const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
      const state = (await api.workspaceState.get(workspace, owner)).sections.agentConversations
      const base = state.conversations[state.activeConversationId]
      const data = []
      for (const [i, c] of cases.entries()) {
        let assetOwner = c.id
        if (i === 1) {
          let hash = 0x811c9dc5
          for (let j = 0; j < workspace.length; j++)
            hash = Math.imul(hash ^ workspace.charCodeAt(j), 0x01000193)
          assetOwner += '-' + (hash >>> 0).toString(36)
        }
        const canvas = document.createElement('canvas')
        canvas.width = 760
        canvas.height = 360
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, 760, 360)
        ctx.font = 'bold 116px Menlo'
        ctx.textAlign = 'center'
        ctx.fillStyle = '#0035af'
        ctx.fillText(c.rows[0], 380, 134)
        ctx.fillStyle = '#ac1000'
        ctx.fillText(c.rows[1], 380, 307)
        const url = canvas.toDataURL(),
          bytes = url.split(',')[1]
        const image = {
          id: 'image-' + crypto.randomUUID(),
          name: 'audit.png',
          mediaType: 'image/png',
          data: bytes,
          size: atob(bytes).length,
        }
        const saved = await api.agent.saveMessageImages(assetOwner, [image])
        if (!saved.success) throw Error(saved.error)
        data.push({ assetOwner, url })
        const resource = {
          kind: 'image',
          id: image.id,
          label: image.name,
          ref: {
            type: 'image',
            mediaType: image.mediaType,
            size: image.size,
            imageAssetId: saved.assets[0].assetId,
          },
        }
        const messages = Array.from({ length: 42 }, (_, n) => {
          const text =
            n === 0
              ? '开场口令为 ' + c.seed
              : n === 16
                ? '中段灯塔代号为 ' + c.middle
                : n === 40
                  ? '收尾代号为 ' + c.tail
                  : n === 2
                    ? '这张图稍后再问。'
                    : n % 2
                      ? '记录完毕。'
                      : '第' + n + '段。' + '草稿中的背景材料仅作参考。'.repeat(60)
          return {
            id: 'm-' + i + '-' + n,
            role: n % 2 ? 'assistant' : 'user',
            rawText: text,
            content: [{ type: 'text', text }],
            timestamp: 1723330000000 + n,
            ...(n === 2 ? { resources: [resource] } : {}),
          }
        })
        state.conversations[c.id] = {
          ...base,
          id: c.id,
          title: c.title,
          messages,
          sessionId: null,
          sessionCompatibilityFingerprint: null,
          runtimeBinding: { kind: 'codex' },
          createdAt: 1723330000000 + i,
          updatedAt: 1723330001000 + i,
          ...(i === 3
            ? {
                importedFrom: {
                  source: 'claude',
                  sessionId: crypto.randomUUID(),
                  lastTurnId: 'turn-42',
                },
              }
            : {}),
        }
        state.conversationOrder.push(c.id)
      }
      const result = await api.workspaceState.setSection(
        workspace,
        'agentConversations',
        state,
        owner,
      )
      if (!result.success) throw Error(result.error)
      return data
    },
    { workspace, cases },
  )
  for (const [i, c] of cases.entries()) {
    c.id = seeded[i].assetOwner
    c.hash = createHash('sha256').update(seeded[i].url).digest('hex')
  }
  const select = async (c) => {
    const row = test.page.locator('[data-conversation-id][title="' + c.title + '"]:visible')
    if (!(await row.isVisible()))
      await test.page.getByRole('button', { name: '项目会话列表', exact: true }).first().click()
    assert.equal(await row.getAttribute('data-conversation-id'), c.id)
    await row.click()
    await test.page
      .locator('.agent-message.user:visible')
      .filter({ hasText: c.tail })
      .last()
      .waitFor()
  }
  const slot = () =>
    test.page.locator('.handoff-row button').filter({ hasText: 'CodexHost' }).first()
  const auto = () => test.page.getByLabel(/额度耗尽后按顺序自动接手/)
  const currentHost = async () => (await test.runtime.innerText()).includes('CodexHost')
  const send = async (text, answer, quota = false) => {
    const n = remote.length
    await test.page.evaluate(() => (window.events.runs = []))
    await test.input.fill(text)
    await test.page.locator('[data-agent-action="send"]:visible').last().click()
    await test.page.waitForFunction(
      (answer) => {
        const last = [...document.querySelectorAll('.agent-message')]
          .filter((e) => e.offsetWidth)
          .at(-1)?.innerText
        return last?.includes('本轮接力回复') && last.includes(answer)
      },
      answer,
      { timeout: 95000 },
    )
    assert.equal(remote.length, n + 1)
    const runs = await test.page.evaluate(() => window.events.runs.filter((r) => r.completedAt))
    if (quota) assert.equal(runs.at(-1)?.errorCode, 'quota_exhausted')
    else assert.equal(runs.length, 0)
    return n
  }
  try {
    await reboot()
    for (const c of cases) {
      await select(c)
      await test.runtime.click()
      await test.page.locator('.handoff-order').click()
      const up = test.page.getByRole('button', { name: '上移 CodexHost' })
      await up.click()
      await up.click()
      if (reverse) await up.click()
      await test.page.locator('.handoff-order').click()
      await slot().click()
      await test.page.getByLabel('远端主机', { exact: true }).selectOption(machineId)
      await test.page.getByLabel('允许此主机接收本会话的文字和图片').check()
      await test.page.getByRole('button', { name: /授权本会话并开启自动接力/ }).click()
      await test.runtime.click()
      if (!reverse) {
        await test.page
          .locator('.handoff footer')
          .getByRole('button', { name: /自动接手/ })
          .click()
        await auto().uncheck()
        await test.page.keyboard.press('Escape')
      }
      await slot().click()
      await test.page.getByRole('button', { name: '切到这台主机' }).click()
      assert(await currentHost())
      console.log('selected', c.title)
    }
    assert.equal(remote.length, 0)
    await reboot()
    for (const c of cases) {
      await select(c)
      assert(await currentHost())
      const n = await send(
        '不要调用工具。只回答开场口令和最早图片上排蓝色数字，用斜杠分隔，不要说其他内容。',
        c.seed + '/' + c.rows[0],
      )
      assert.deepEqual(remoteHashes(n), [c.hash])
      assert(!JSON.stringify(remote[n].filter((x) => x.type === 'text')).includes(c.rows[1]))
      if (reverse) {
        console.log('PASS Host before remote limit', c.title, c.seed, c.rows[0])
        continue
      }
      await test.pick('Codex', 'Codex')
      assert(!(await currentHost()))
      await test.runtime.click()
      await test.page
        .locator('.handoff footer')
        .getByRole('button', { name: /自动接手/ })
        .click()
      await auto().check()
      await test.page.keyboard.press('Escape')
      await test.page.keyboard.press('Escape')
      console.log('PASS manual Host', c.title, c.seed, c.rows[0])
    }
    await reboot()
    for (const c of cases) {
      await select(c)
      assert.equal(await currentHost(), reverse)
      test.setLimit(reverse)
      const before = remote.length
      await test.local(
        c.id,
        '不要调用工具。仅输出中段灯塔代号和历史图片下排红色数字，用斜杠分隔。',
        c.middle + '/' + c.rows[1],
      )
      assert.deepEqual((await readHashes()).at(-1), [c.hash])
      assert(!(await currentHost()))
      if (reverse) {
        assert.equal(remote.length, before + 1)
        assert.deepEqual(remoteHashes(before), [])
        assert(await test.page.getByText(/额度耗尽，自动交接.*CodexHost → 本机 Codex/).count())
      }
      console.log(reverse ? 'PASS quota local' : 'PASS manual local', c.title, c.middle, c.rows[1])
    }
    if (reverse) {
      test.setLimit(false)
      await reboot()
      for (const c of cases) {
        await select(c)
        assert(!(await currentHost()))
        const before = remote.length
        await test.local(
          c.id,
          '不要调用工具。将上次回答的最后六位数字原样复述并加上 /NEXT，只输出结果。',
          c.rows[1] + '/NEXT',
        )
        assert.equal(remote.length, before)
        assert.deepEqual((await readHashes()).at(-1), [])
        console.log('PASS sticky local', c.title)
      }
      return
    }
    await reboot('limit')
    for (const c of cases) {
      await select(c)
      assert(!(await currentHost()))
      const n = await send(
        '不要调用工具。按顺序只输出开场口令、中段灯塔代号和收尾代号，用斜杠分隔。',
        [c.seed, c.middle, c.tail].join('/'),
        true,
      )
      assert.deepEqual(remoteHashes(n), [c.hash])
      assert(await currentHost())
      console.log('PASS quota Host', c.title, c.tail)
    }
    await reboot('real')
    for (const c of cases) {
      await select(c)
      assert(await currentHost())
      const n = await send(
        '仅将上一次回复的最后一个代号后加上 /NEXT 后输出。禁止调用工具。',
        c.tail + '/NEXT',
      )
      assert.deepEqual(remoteHashes(n), [])
      console.log('PASS sticky Host', c.title)
    }
  } catch (error) {
    console.log(
      'last visible messages',
      (await test.page.locator('.agent-message:visible').allInnerTexts())
        .slice(-3)
        .map((t) => t.slice(-220)),
    )
    console.log(
      'runtime',
      await test.page.locator('[data-agent-action="runtime"]:visible').allInnerTexts(),
    )
    throw error
  }
}
