#!/usr/bin/env node
// Unified isolated Electron DOM/network offline smoke for article-publishing (Zhihu, Toutiao, Bilibili).
// Uses unified esbuild bundling (not file-by-file transpileModule) and never touches real platforms or user profiles.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads bundled CJS fixtures. */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)

function loadEsbuild() {
  const viteEntry = require.resolve('vite')
  return createRequire(viteEntry)('esbuild')
}

async function bundleEntry(esbuild, entryPoint, outfile) {
  await esbuild.build({
    entryPoints: [path.resolve(entryPoint)],
    outfile,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: true,
    keepNames: false,
    external: ['playwright-core', 'electron'],
  })
  return require(outfile)
}

function parseBundleDirArg() {
  const index = process.argv.indexOf('--bundle-dir')
  return index >= 0 && process.argv[index + 1] ? path.resolve(process.argv[index + 1]) : null
}

async function loadModules(temporary) {
  const externalDir = parseBundleDirArg()
  if (externalDir) {
    return {
      zhihu: require(path.join(externalDir, 'zhihu-publishing-adapter.cjs')),
      playwrightActions: require(path.join(externalDir, 'playwright-actions.cjs')),
      toutiaoDraftInput: require(path.join(externalDir, 'toutiao-draft-input.cjs')),
      toutiaoSubmission: require(path.join(externalDir, 'toutiao-submission.cjs')),
      bilibiliPublication: require(path.join(externalDir, 'bilibili-publication.cjs')),
      bilibiliAdapter: require(path.join(externalDir, 'bilibili-publishing-adapter.cjs')),
      bilibiliBodyInput: require(path.join(externalDir, 'bilibili-body-input.cjs')),
    }
  }
  const esbuild = loadEsbuild()
  const [
    zhihu,
    playwrightActions,
    toutiaoDraftInput,
    toutiaoSubmission,
    bilibiliPublication,
    bilibiliAdapter,
    bilibiliBodyInput,
  ] = await Promise.all([
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/zhihu/zhihu-publishing-adapter.ts',
      path.join(temporary, 'zhihu-publishing-adapter.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/playwright/playwright-actions.ts',
      path.join(temporary, 'playwright-actions.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/toutiao/toutiao-draft-input.ts',
      path.join(temporary, 'toutiao-draft-input.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/toutiao/toutiao-submission.ts',
      path.join(temporary, 'toutiao-submission.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/bilibili/bilibili-publication.ts',
      path.join(temporary, 'bilibili-publication.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/bilibili/bilibili-publishing-adapter.ts',
      path.join(temporary, 'bilibili-publishing-adapter.cjs'),
    ),
    bundleEntry(
      esbuild,
      'src/main/article-publishing/platforms/bilibili/bilibili-body-input.ts',
      path.join(temporary, 'bilibili-body-input.cjs'),
    ),
  ])
  return {
    zhihu,
    playwrightActions,
    toutiaoDraftInput,
    toutiaoSubmission,
    bilibiliPublication,
    bilibiliAdapter,
    bilibiliBodyInput,
  }
}

async function runZhihuFixtures(context, page, modules) {
  const { ZhihuPublishingAdapter, findVerifiedZhihuImage } = modules.zhihu
  const { executePlaywrightAction } = modules.playwrightActions
  const imgHash = '0123456789abcdef0123456789abcdef'
  const privateImg = `https://pic-private.zhihu.com/v2-${imgHash}_720w.png`
  const cdnImg = `https://picx.zhimg.com/80/v2-${imgHash}~resize:720:q80.png`
  let savedDraftHtml = '<p>旧内容</p>'

  const handler = async (route) => {
    const url = route.request().url()
    if (url === 'https://www.zhihu.com/api/v4/me') {
      return route.fulfill({
        contentType: 'application/json',
        headers: {
          'Access-Control-Allow-Origin': 'https://zhuanlan.zhihu.com',
          'Access-Control-Allow-Credentials': 'true',
        },
        body: JSON.stringify({ url_token: 'alice-fixture' }),
      })
    }
    if (url === 'https://zhuanlan.zhihu.com/api/articles/990011/draft') {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          id: 990011,
          title: '知乎离线测试标题',
          content: savedDraftHtml,
          author: { url_token: 'alice-fixture' },
        }),
      })
    }
    if (url === privateImg || url === cdnImg) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url === 'https://zhuanlan.zhihu.com/p/990011/edit') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <textarea placeholder="请输入标题（最多 100 个字）">知乎离线测试标题</textarea>
        <div class="public-DraftEditor-content" contenteditable="true"><p>旧内容</p></div>
        <button>发布</button>
        <input type="file" accept="image/webp,image/jpg">
        <script>
          const ed = document.querySelector('.public-DraftEditor-content');
          ed.addEventListener('paste', (e) => {
            e.preventDefault();
            const html = e.clipboardData.getData('text/html');
            ed.innerHTML = html;
          });
        </script>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  try {
    await page.goto('https://zhuanlan.zhihu.com/p/990011/edit')
    const expectedHtml = `<p>知乎冻结正文第一段</p><p><img src="${privateImg}" alt="图一"></p><p>第二段</p>`
    savedDraftHtml = `<p>知乎冻结正文第一段</p><p><img src="${cdnImg}" alt=""></p><p>第二段</p>`

    let guardCalls = 0
    await executePlaywrightAction(
      page,
      {
        type: 'fill',
        selector: '.public-DraftEditor-content[contenteditable="true"]',
        value: 'ignored',
      },
      undefined,
      () => {
        guardCalls += 1
      },
      expectedHtml,
    )
    assert(guardCalls >= 3, 'Zhihu paste must invoke dispatch guard multiple times')

    const adapter = new ZhihuPublishingAdapter()
    const probe = await adapter.probe(page)
    assert.equal(probe.adapterId, 'zhihu')
    assert.equal(probe.platformAccountId, 'alice-fixture')
    assert.equal(probe.saveState, 'saved', 'CDN rotation between private and picx must match')
    assert.equal(probe.editor.images.length, 1)
    assert.equal(probe.editor.images[0].loaded, true)

    const bodyCheck = await adapter.verifyBody(page, expectedHtml)
    assert.equal(bodyCheck.matches, true, `Zhihu verifyBody failed: ${JSON.stringify(bodyCheck)}`)

    // Verify CDN image identity rotation helper
    assert.equal(findVerifiedZhihuImage([cdnImg], privateImg), cdnImg)
    assert.equal(findVerifiedZhihuImage([cdnImg, privateImg], privateImg), undefined)
    return [{ fixture: 'zhihu-paste-probe-and-cdn-rotation', passed: true }]
  } finally {
    await context.unroute('**/*', handler)
  }
}

async function runToutiaoFixtures(context, page, modules, temporary) {
  const { fillToutiaoDraft, uploadToutiaoDraftImage } = modules.toutiaoDraftInput
  const { observeToutiaoSubmission } = modules.toutiaoSubmission
  const imgHash = 'fedcba9876543210fedcba9876543210'
  const imgUrl = `https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/${imgHash}~tplv-tt-origin.image`
  const sampleImagePath = path.join(temporary, 'toutiao-fixture.png')
  await fs.writeFile(sampleImagePath, TINY_PNG)

  let submitMode = 'accepted'
  let savedCount = 0
  let submitRequests = 0
  const draftUrl = 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=778899'

  const handler = async (route) => {
    const url = route.request().url()
    if (url === imgUrl) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url.startsWith('https://mp.toutiao.com/mp/agw/draft/get_ugc_draft')) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          code: 0,
          draft: {
            gid: '778899',
            origin_draft: JSON.stringify({ content: '头条冻结正文', images: [imgUrl] }),
          },
        }),
      })
    }
    if (url === 'https://mp.toutiao.com/mp/agw/article/wtt') {
      submitRequests += 1
      if (submitMode === 'missing-response') {
        return route.abort('failed')
      }
      if (submitMode === 'rejected') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ code: 4001, message: 'rejected-by-fixture' }),
        })
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 0, data: { id: '749900112233' } }),
      })
    }
    if (url === 'https://mp.toutiao.com/profile_v4/weitoutiao') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <header><a href="https://www.toutiao.com/c/user/88990011/">头条测试号</a></header>
        <main>
          <div class="wtt-card">
            <a href="https://www.toutiao.com/w/749900112233/?enter_from=mp_group_management">头条离线验证标题</a>
            <span>审核中</span>
            <img src="${imgUrl}" width="64" height="64">
          </div>
          <div class="wtt-card-other">
            <span>其他历史微头条</span>
            <span>已发布</span>
          </div>
        </main>`,
      })
    }
    if (url === draftUrl) {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <header><a href="https://www.toutiao.com/c/user/88990011/">头条测试号</a></header>
        <main>
          <div class="composer">
            <div class="ProseMirror" contenteditable="true"></div>
            <div id="gallery-wrap">
              <div id="gallery-counter"></div>
              <div id="gallery-items"></div>
            </div>
            <button class="syl-toolbar-button">图片</button>
            <button class="save-draft">存草稿</button>
            <button class="publish-content">发布</button>
          </div>
          <output id="save-count">0</output>
        </main>
        <div class="byte-drawer">
          <button class="upload-btn"><input type="file" accept="image/*"></button>
          <div id="drawer-status"></div>
          <div id="drawer-preview"></div>
          <button id="drawer-confirm" disabled>确定</button>
        </div>
        <script>
          fetch('/mp/agw/draft/get_ugc_draft?draft_id=778899');
          document.querySelector('button.save-draft').addEventListener('click', () => {
            const out = document.querySelector('#save-count');
            out.textContent = String(Number(out.textContent) + 1);
          });
          document.querySelector('input[type="file"]').addEventListener('change', () => {
            document.querySelector('#drawer-status').textContent = '已上传 1 张图片';
            document.querySelector('#drawer-preview').innerHTML = '<img src="${imgUrl}" width="64" height="64">';
            document.querySelector('#drawer-confirm').disabled = false;
          });
          document.querySelector('#drawer-confirm').addEventListener('click', () => {
            document.querySelector('#gallery-counter').textContent = '共 1 张，还能上传 17 张';
            const span = document.createElement('span');
            span.className = 'item';
            span.style.cssText = 'display:inline-block;width:64px;height:64px;background-image:url("${imgUrl}")';
            document.querySelector('#gallery-items').appendChild(span);
          });
          document.querySelector('button.publish-content').addEventListener('click', async () => {
            const mode = window.__submitMode || 'accepted';
            const sendOne = () =>
              fetch('/mp/agw/article/wtt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: '头条冻结正文' }),
              }).catch(() => null);
            if (mode === 'duplicate-requests') {
              await Promise.all([sendOne(), sendOne()]);
              return;
            }
            const res = await sendOne();
            if (res && mode === 'accepted') {
              await res.text().catch(() => '');
              setTimeout(() => {
                location.href = 'https://mp.toutiao.com/profile_v4/weitoutiao';
              }, 100);
            }
          });
        </script>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  const results = []
  try {
    // 1. Draft body fill + image upload + auto-save
    process.stderr.write('[offline-smoke] Toutiao: fillToutiaoDraft...\n')
    await page.goto(draftUrl)
    await fillToutiaoDraft(page, 'div.ProseMirror[contenteditable="true"]', '头条冻结正文', () => {})
    savedCount = Number(await page.locator('#save-count').textContent())
    assert.equal(savedCount, 1, 'fillToutiaoDraft must trigger save-draft once')

    process.stderr.write('[offline-smoke] Toutiao: uploadToutiaoDraftImage...\n')
    await uploadToutiaoDraftImage(
      page,
      '.byte-drawer button.upload-btn input[type="file"][accept="image/*"]',
      [sampleImagePath],
      () => {},
    )
    savedCount = Number(await page.locator('#save-count').textContent())
    assert(savedCount >= 2, 'uploadToutiaoDraftImage must insert and save draft')
    results.push({ fixture: 'toutiao-draft-fill-and-image-upload', passed: true })

    // 2. Submission outcomes: accepted, rejected, missing-response, duplicate-requests
    for (const mode of ['accepted', 'rejected', 'missing-response', 'duplicate-requests']) {
      process.stderr.write(`[offline-smoke] Toutiao submission: ${mode}...\n`)
      submitMode = mode
      submitRequests = 0
      await page.goto(draftUrl)
      await page.evaluate((m) => {
        window.__submitMode = m
      }, mode)
      const observer = observeToutiaoSubmission(page, {
        uid: '88990011',
        title: '头条离线验证标题',
        images: [imgUrl],
      })
      observer.arm()
      await page.locator('button.publish-content').click()
      try {
        if (mode === 'accepted') {
          const outcome = await observer.finish()
          assert.equal(submitRequests, 1)
          assert.equal(outcome.status, '审核中')
        } else {
          await assert.rejects(observer.finish(), /头条提交回执不能唯一核验/u)
          if (mode === 'duplicate-requests') assert.equal(submitRequests, 2)
        }
        results.push({ fixture: `toutiao-submission-${mode}`, passed: true })
      } finally {
        observer.dispose()
      }
    }
    return results
  } finally {
    await context.unroute('**/*', handler)
  }
}

async function runBilibiliFixtures(context, page, modules) {
  const { observeBilibiliSubmission, finishBilibiliSubmission } = modules.bilibiliPublication
  const { readBilibiliComposer } = modules.bilibiliAdapter
  const { pasteBilibiliBody } = modules.bilibiliBodyInput

  let sends = 0
  let currentMode = ''
  const image = 'https://i0.hdslb.com/bfs/new_dyn/fixture.png'

  const handler = async (route) => {
    const url = route.request().url()
    if (url === 'https://t.bilibili.com/h5/dynamic/specification') {
      if (currentMode === 'delayed-document')
        await new Promise((resolve) => setTimeout(resolve, 800))
      if (['slow-document', 'cancel-during-document'].includes(currentMode))
        await new Promise((resolve) => setTimeout(resolve, 6500))
      return route.fulfill({
        contentType: 'text/html',
        body: '<h1>哔哩哔哩动态使用规范（2019年6月）</h1>',
      })
    }
    if (url === 'https://api.bilibili.com/x/dynamic/feed/create/dyn') {
      sends += 1
      return route.fulfill({
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ code: 0, data: { dyn_id_str: '1246694229973925912' } }),
      })
    }
    if (url === image) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url === 'https://t.bilibili.com/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <h2>LOCAL FIXTURE — no public submission</h2>
        <a class="header-entry-mini" href="https://space.bilibili.com/3546384070347419">Account</a>
        <main><section>
        <input placeholder="好的标题更容易获得支持，选填20字" value="测试">
        <div contenteditable="true" placeholder="有什么想和大家分享的？">冻结正文</div>
        <div class="bili-pics-uploader"><img width="100" height="100" src="${image}"></div>
        <div class="bili-cascader-options__item is-active"><span class="bili-cascader-options__item-label">所有用户可见</span></div>
        <div class="bili-cascader-options__item"><span class="bili-cascader-options__item-label">仅自己可见</span></div>
        <button id="publish">发布</button></section></main>
        <section id="dialog" hidden><div class="bili-dyn-specification-popup__content"><iframe></iframe></div>
        <button id="confirm">确认并发送</button>${currentMode === 'missing-cancel' ? '' : '<button>取消</button>'}</section>
        <script>
        document.querySelector('#publish').onclick=()=>{
          document.querySelector('#publish').disabled=true;
          document.querySelector('#dialog').hidden=false;
          document.querySelector('iframe').src='https://t.bilibili.com/h5/dynamic/specification';
        };
        document.querySelector('#confirm').onclick=async()=>{
          await fetch('https://api.bilibili.com/x/dynamic/feed/create/dyn',{method:'POST',body:JSON.stringify({dyn_req:{content:{contents:[{raw_text:'冻结正文'}]},pics:[{img_src:${JSON.stringify(image)}}]}})});
          document.querySelector('#dialog').hidden=true;
        };
        </script>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  const results = []
  try {
    for (const mode of [
      'accepted',
      'delayed-document',
      'slow-document',
      'cancel-during-document',
      'missing-cancel',
      'changed-body',
      'cancelled',
      'disposed',
    ]) {
      currentMode = mode
      await page.goto('https://t.bilibili.com/')
      const initial = await readBilibiliComposer(page)
      assert(initial.publishSelector, 'Initial publish must be enabled')
      const observations = []
      const observer = await observeBilibiliSubmission(
        page,
        { uid: '3546384070347419', text: '冻结正文', images: [image] },
        async (facts) => {
          observations.push(facts)
        },
      )
      const progress = []
      let current = mode !== 'cancelled'
      const before = sends
      observer.arm()
      await page.getByRole('button', { name: '发布', exact: true }).click()
      try {
        const result = finishBilibiliSubmission(page, observer, {
          isCurrent: () => current,
          revalidate: async () => {
            const currentComposer = await readBilibiliComposer(page)
            assert.equal(currentComposer.publishSelector, undefined)
            assert.equal(currentComposer.immediatePublishPresent, true)
            assert.equal(currentComposer.visibility, 'public')
            assert.equal(currentComposer.uid, initial.uid)
            assert.equal(currentComposer.title, initial.title)
            assert.equal(currentComposer.text, initial.text)
            assert.deepEqual(currentComposer.images, initial.images)
            if (mode === 'changed-body') throw new Error('body mismatch')
            if (mode === 'disposed') observer.dispose()
          },
          record: async (event) => {
            progress.push(event)
            if (mode === 'cancel-during-document' && event.status === 'waiting') current = false
          },
        })
        if (['accepted', 'delayed-document', 'slow-document'].includes(mode)) {
          assert.equal((await result).id, '1246694229973925912')
          assert.equal(sends - before, 1)
          assert(
            progress.some(
              (event) => event.id === 'bilibili.submission.receipt' && event.status === 'completed',
            ),
          )
          if (mode === 'slow-document') {
            assert(
              progress.some(
                (event) => event.id === 'bilibili.agreement.inspect' && event.status === 'waiting',
              ),
            )
          }
        } else {
          if (mode === 'missing-cancel') await assert.rejects(result, /弹窗缺少可见取消按钮/u)
          else await assert.rejects(result)
          assert.equal(sends - before, 0)
        }
        results.push({ fixture: `bilibili-confirmation-${mode}`, passed: true })
      } finally {
        await observer.dispose()
        assert.equal(observations.at(-1).observationEnded, true)
        assert.equal(observations.at(-1).requestObserved, sends > before)
        assert.equal(observations.at(-1).confirmationAttempted, sends > before)
      }
    }

    const multiline = '第一段冻结正文\n\n第二段冻结正文'
    const bodyFixture = `<main><section>
      <input placeholder="好的标题更容易获得支持，选填20字">
      <div contenteditable="true" placeholder="有什么想和大家分享的？" style="white-space:pre-wrap">&#8203;</div>
      </section></main><output id="serialized"></output><output id="error"></output>
      <script>
      (()=>{
      const body=document.querySelector('[contenteditable]');
      body.oninput=()=>{try {
        document.querySelector('#serialized').textContent=[...body.childNodes].map(n=>n.nodeType===3?n.textContent:JSON.parse(n.dataset.data).text).join('');
      } catch { document.querySelector('#error').textContent='native-node-parse-failed'; }};
      body.onpaste=e=>{e.preventDefault();const value=e.clipboardData.getData('Text').trim();body.textContent=value;document.querySelector('#serialized').textContent=value;};
      })();
      </script>`
    for (const mode of [
      'body-fill-regression',
      'body-native-paste',
      'body-existing',
      'body-cancelled',
    ]) {
      await page.setContent(bodyFixture)
      const body = page.locator('[contenteditable]')
      if (mode === 'body-fill-regression') {
        await body.fill(multiline)
        assert.equal(await page.locator('#error').textContent(), 'native-node-parse-failed')
        assert.equal((await readBilibiliComposer(page)).bodyStructureValid, false)
      } else if (mode === 'body-existing') {
        await body.fill('原有正文')
        await assert.rejects(
          pasteBilibiliBody(body, multiline, () => {}),
          /不是空白/u,
        )
        assert.equal(await body.innerText(), '原有正文')
      } else if (mode === 'body-cancelled') {
        await assert.rejects(
          pasteBilibiliBody(body, multiline, () => {
            throw new Error('cancelled')
          }),
        )
        assert.equal(await page.locator('#serialized').textContent(), '')
      } else {
        await pasteBilibiliBody(body, multiline, () => {})
        assert.equal(await page.locator('#serialized').textContent(), multiline)
        assert.equal(await body.innerText(), multiline)
        assert.equal(await page.locator('#error').textContent(), '')
        assert.equal((await readBilibiliComposer(page)).bodyStructureValid, true)
      }
      results.push({ fixture: `bilibili-${mode}`, passed: true })
    }
    return results
  } finally {
    await context.unroute('**/*', handler)
  }
}

async function main() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'article-publishing-offline-smoke-'))
  let electron
  try {
    const modules = await loadModules(temporary)
    const entry = path.join(temporary, 'main.cjs')
    await fs.writeFile(
      entry,
      `
      const {app, BrowserWindow, WebContentsView}=require('electron');
      app.setPath('userData', ${JSON.stringify(path.join(temporary, 'profile'))});
      app.whenReady().then(()=>{
        global.window=new BrowserWindow({show:false,width:1000,height:800});
        global.view=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        window.loadURL('about:blank');
        window.contentView.addChildView(view);
        view.setBounds({x:0,y:0,width:1000,height:800});
        view.webContents.loadURL('about:blank#offline-smoke-fixture');
      });
    `,
    )
    electron = await _electron.launch({
      executablePath: require('electron'),
      args: [entry],
      timeout: 15000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    })
    const context = electron.context()
    const page = await context
      .waitForEvent('page', {
        predicate: (p) => p.url().includes('offline-smoke-fixture'),
        timeout: 2000,
      })
      .catch(() => context.pages().find((p) => p.url().includes('offline-smoke-fixture')))
    assert(page, 'Isolated WebContentsView must be available')
    page.setDefaultTimeout(5000)
    // Keep production route.continue() from bypassing offline context.route() fixtures.
    const rawPageRoute = page.route.bind(page)
    page.route = (pattern, handler) =>
      rawPageRoute(pattern, (route, req) =>
        handler(
          new Proxy(route, {
            get(target, prop) {
              if (prop === 'continue') return () => target.fallback()
              const value = target[prop]
              return typeof value === 'function' ? value.bind(target) : value
            },
          }),
          req,
        ),
      )

    process.stderr.write('[offline-smoke] Running Zhihu fixtures...\n')
    const zhihuResults = await runZhihuFixtures(context, page, modules)
    process.stderr.write('[offline-smoke] Running Toutiao fixtures...\n')
    const toutiaoResults = await runToutiaoFixtures(context, page, modules, temporary)
    process.stderr.write('[offline-smoke] Running Bilibili fixtures...\n')
    const bilibiliResults = await runBilibiliFixtures(context, page, modules)
    const results = [...zhihuResults, ...toutiaoResults, ...bilibiliResults]

    process.stdout.write(
      JSON.stringify(
        {
          fixtureOnly: true,
          realPlatformAcceptance: false,
          totalPassed: results.length,
          results,
        },
        null,
        2,
      ) + '\n',
    )
  } finally {
    if (electron) await electron.close()
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
