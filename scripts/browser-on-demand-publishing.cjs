/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by the isolated CommonJS Electron fixture. */
// Only loopback HTML is opened. Platform metadata and the reporter are synthetic.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { writeFile } = require('node:fs/promises')

const { PROFILE, ORIGIN } = process.env
const workspaceId = randomUUID(),
  accountId = randomUUID(),
  websiteId = randomUUID(),
  principalId = randomUUID()
const workspaceRef = { kind: 'local', path: PROFILE }
const data = (result) => {
  assert(result.success, result.error?.message)
  return result.data
}
const now = new Date().toISOString()
const stamp = { createdAt: now, updatedAt: now }
const entryUrl = 'https://editor.csdn.net/md/'

module.exports = async ({ fixture, runtime, a, b, tabs, until }) => {
  const { browserManager: manager, browserTaskRuntime: tasks, playwrightBridge: bridge } = runtime
  const { profileId, tabId } = tabs[0]
  tabs[0].accountId = accountId
  manager.reconcileViews({ workspaceKey: PROFILE, views: tabs, activeTabId: tabId })
  const original = await a.wc.executeJavaScript('window.stamp')
  const resources = () => ({
    schemaVersion: 3,
    revision: 1,
    websites: [
      { id: websiteId, name: 'Offline', origin: 'https://www.csdn.net', entryUrl, ...stamp },
    ],
    principals: [{ id: principalId, kind: 'personal', name: 'Offline', ...stamp }],
    accounts: [
      {
        id: accountId,
        websiteId,
        principalId,
        label: 'Offline',
        browserProfileId: profileId,
        ...stamp,
      },
    ],
    accountGroups: [],
  })
  // Unprotected native control must reproduce the original duplicate on the pinned runtime.
  assert(!a.wc.debugger.isAttached())
  const lost = await a.wc.executeJavaScript(`(async()=>{
      await (await fetch('/publication/native/warm')).text()
      try { await fetch('/publication/native/submit',{method:'POST',headers:{'X-Local-Click':crypto.randomUUID()},body:'Article'});return false }
      catch {return true}
    })()`)
  assert(lost)
  assert(!a.wc.debugger.isAttached())
  for (const scenario of [
    'success',
    'reject',
    'lost',
    'reset',
    'concurrent',
    'busy',
    'delayed',
    'disconnect',
  ]) {
    const file = join(PROFILE, scenario + '.md')
    await writeFile(file, '# Article')
    const service = new fixture.WebAffairService(
      resources,
      new fixture.WebAffairStore(file + '.json'),
      undefined,
      undefined,
      () => ({
        success: true,
        data: {
          webResourceRef: { accountId },
          title: 'Offline',
          entryUrl,
          browserProfileId: profileId,
        },
      }),
    )
    await service.load()
    const created = data(
      await service.createArticlePublishingAffair(
        {
          workspaceRef,
          accountId,
          fields: { title: 'Article', summary: '', tags: [], category: '' },
          preview: {
            source: { markdownPath: file, modifiedAt: Date.now(), size: 9 },
            title: 'Article',
            summary: '',
            assets: [],
            blockers: [],
            warnings: [],
          },
        },
        workspaceId,
      ),
    )
    const affairId = created.id
    const affair = data(await service.acquireArticlePublishingAttempt(affairId, workspaceId))
    const attempt = affair.attempts[0],
      attemptId = attempt.id
    const { executionGeneration, launchOperationId } = attempt
    const args = [affairId, attemptId, executionGeneration]
    const conversationId = 'article-publishing-' + affairId,
      agentRunId = 'run-' + launchOperationId
    const policy = {
      origin: 'article-publishing',
      workspaceId,
      affairId,
      attemptId,
      executionGeneration,
      launchOperationId,
    }
    const access = new fixture.PublishingPageAccess(
      bridge,
      manager,
      tasks,
      service,
      workspaceId,
      PROFILE,
      affair,
      attempt,
      'launch',
      [ORIGIN],
    )
    const first = await access.acquire(tabId, 'local')
    const initial = access.binding(tabId)
    const beforeReconnect = access.evidenceGuard(tabId)
    assert(beforeReconnect())
    assert.equal(bridge.getPageById(tabId), null)
    assert.equal(bridge.getGrantedViewBinding(tabId, new AbortController().signal), null)
    assert(!b.wc.debugger.isAttached())
    const { browserViewRuntimeGeneration, webContentsId } = manager.getViewRuntimeIdentity(tabId)
    const view = { tabId, browserViewRuntimeGeneration, webContentsId }
    const owner = { conversationId, agentRunId, workspaceKey: PROFILE }
    const task = tasks.startTask({
      tabId,
      goal: 'offline',
      correlation: {
        ...owner,
        profileId,
        browserViewRuntimeGeneration,
        webContentsId,
        agentSessionRef: null,
      },
    })
    const generations = (binding) => ({
      playwrightConnectionGeneration: binding.connectionGeneration,
      playwrightPageBindingGeneration: binding.generation,
    })
    tasks.transferAccountRecoveryLeaseToTask(access.lease.id, task.id, {
      accountId,
      affairId,
      affairAttemptId: attemptId,
      affairExecutionGeneration: executionGeneration,
      affairLaunchOperationId: launchOperationId,
      allowedOrigins: [ORIGIN],
      ...generations(initial),
    })
    access.release()
    assert.equal(access.page(tabId), first)
    const common = {
      attemptId,
      executionGeneration,
      launchOperationId,
      status: 'active',
      boundAt: now,
      lastObservedAt: now,
    }
    data(
      await service.bindArticlePublishingRuntime(
        ...args,
        launchOperationId,
        [
          {
            ...common,
            id: randomUUID(),
            kind: 'agent-run',
            agentRunId,
            conversationId,
            agentRuntimeEpoch: 1,
            agentRuntimeBindingKey: 'offline',
          },
          { ...common, id: randomUUID(), kind: 'browser-tab', ...view },
          {
            ...common,
            id: randomUUID(),
            kind: 'browser-task',
            ...view,
            browserTaskRunId: task.id,
            ...generations(initial),
          },
        ],
        workspaceId,
      ),
    )
    const session = new AbortController()
    const ctx = {
      ...owner,
      trustedWorkspace: { kind: 'local', rootPath: PROFILE, workspaceKey: PROFILE },
      articlePublishingPolicy: policy,
      sessionEndSignal: session.signal,
    }
    const guard = new fixture.ArticlePublishingBrowserPolicy(
      service,
      async () => workspaceId,
      bridge,
      tasks,
      async () => {
        const signal = tasks.getTaskAutomationSignal(task.id)
        const binding = bridge.getGrantedViewBinding(tabId, signal)
        const previous = tasks.getTask(task.id).correlation
        if (
          binding.generation === previous.playwrightPageBindingGeneration &&
          binding.connectionGeneration === previous.playwrightConnectionGeneration
        )
          return
        const next = { ...view, ...generations(binding) }
        tasks.advanceAutomationBinding(task.id, signal, next)
        data(
          await service.rebindArticlePublishingBrowserRuntime(
            {
              ...policy,
              browserTaskRunId: task.id,
              ...next,
              previousBrowserViewRuntimeGeneration: browserViewRuntimeGeneration,
              previousWebContentsId: webContentsId,
              previousPlaywrightConnectionGeneration: previous.playwrightConnectionGeneration,
              previousPlaywrightPageBindingGeneration: previous.playwrightPageBindingGeneration,
            },
            () => access.page(tabId) === binding.page,
          ),
        )
      },
      manager,
    )
    await guard.ensureTaskPage(tasks.getTask(task.id), ctx)
    const state = () => data(service.getProjectSnapshot(workspaceId)).affairs[0].articlePublishing
    const dispatch = async (kind, target) => {
      const reserved = data(
        await service.reserveArticlePublishingSideEffect(
          ...args,
          kind,
          target,
          task.id,
          workspaceId,
        ),
      )
      const key = reserved.articlePublishing.sideEffects.at(-1).key
      data(await service.consumeArticlePublishingSideEffect(...args, key, task.id, workspaceId))
      if (kind === 'publish') {
        const dispatch = await guard.assertSideEffectDispatchAllowed(
          tasks.getTask(task.id),
          key,
          ctx,
          access.page(tabId),
        )
        dispatch()
      } else
        data(await service.dispatchArticlePublishingSideEffect(...args, key, task.id, workspaceId))
      return key
    }
    const report = async (stepId, status, page) => {
      const evidence = {
        adapterId: 'csdn',
        adapterVersion: 1,
        observedAt: new Date().toISOString(),
        url: 'https://mp.csdn.net/mp_blog/creation/editor/10001',
        kind: 'checkpoint',
        platformAccountId: 'csdn:offline',
        draftId: '10001',
        normalizedTitle: 'Article',
        saveState: 'saved',
        isCurrent: () => access.page(tabId) === page,
      }
      data(
        await service.reportArticlePublishingCheckpoint(
          { workspaceRef, affairId, attemptId, stepId, status, evidence: 'offline ' + stepId },
          workspaceId,
          {
            ...policy,
            conversationId,
            agentRunId,
            ...(status === 'completed' && { trustedPageEvidence: evidence }),
          },
        ),
      )
    }
    for (const step of [
      'open-editor',
      'verify-account',
      'upload-assets',
      'fill-body',
      'fill-fields',
      'save-draft',
      'publish',
    ]) {
      if (state().checkpoints.find((c) => c.stepId === step).status === 'pending')
        await report(step, 'running', first)
      if (step === 'publish') break
      if (step.startsWith('fill-')) {
        await dispatch('save-draft', 'autosave:' + step + ':offline')
        const selector = step === 'fill-body' ? '#draft' : '#edit'
        await first.fill(selector, 'Article')
        assert.equal(await first.inputValue(selector), 'Article')
      }
      await report(step, 'verifying', first)
      await report(step, 'completed', first)
    }
    assert.equal(state().execution.currentStepId, 'publish')
    a.wc.debugger.detach()
    await until(() => first.isClosed(), 'old page alive')
    const browser = new fixture.BrowserToolModule(bridge, tasks, manager, null, guard)
    await browser.execute('browser_title', {}, ctx)
    const page = access.page(tabId)
    assert.notEqual(page, first)
    assert(!beforeReconnect())
    assert(access.evidenceGuard(tabId)())
    assert.equal(await page.inputValue('#draft'), 'Article')
    assert.equal(await page.evaluate(() => window.stamp), original)
    assert.equal(state().execution.currentStepId, 'publish')
    await page.evaluate((name) => {
      window.clicks = 0
      document.querySelector('output').textContent = ''
      document.querySelector('#publish').onclick = async () => {
        window.clicks++
        const click = crypto.randomUUID()
        window.attempts = 0
        const submit = async () => {
          window.attempts++
          const response = await fetch('/publication/' + name + '/submit', {
            method: 'POST',
            headers: { 'X-Local-Click': click },
            body: document.querySelector('#draft').value,
          })
          return response.text()
        }
        let text
        try {
          text = await submit()
        } catch {
          text = name === 'concurrent' ? await submit().catch(() => 'lost') : 'lost'
        }
        document.querySelector('output').textContent = text
      }
    }, scenario)
    data(await guard.inspectCurrentPage(ctx))
    const key = await dispatch('publish', 'offline')
    const peer = ['concurrent', 'busy'].includes(scenario)
      ? new (require('electron').WebContentsView)({
          webPreferences: {
            session: a.wc.session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        }).webContents
      : null
    try {
      if (peer) {
        await peer.loadURL(ORIGIN + '/other')
        await peer.executeJavaScript(`(async()=>{
          const response=await fetch('/publication/${scenario}/stream')
          window.transfer=response.text().catch(()=>'interrupted')
        })()`)
      }
      if (scenario === 'reset' || peer)
        assert.equal(
          await page.evaluate(
            async (name) => (await fetch('/publication/' + name + '/warm')).text(),
            scenario,
          ),
          'ready',
        )
      await page.click('#publish')
      if (peer) {
        if (scenario === 'busy') {
          await until(
            () => state().sideEffects.at(-1).status === 'result-unknown',
            'busy session was not stopped',
          )
        }
        assert.equal(
          await page.evaluate(
            async (name) => (await fetch('/publication/' + name + '/finish')).text(),
            scenario,
          ),
          'done',
        )
        assert.equal(await peer.executeJavaScript('window.transfer'), 'in-flight')
      }
    } finally {
      peer?.close()
    }
    if (scenario === 'disconnect') {
      // The server holds the response until the original controller has detached.
      await page.waitForFunction(
        async () => (await (await fetch('/publication/disconnect/accepted')).text()) === 'yes',
      )
      assert.equal(await page.evaluate(() => window.clicks), 1)
      a.wc.debugger.detach()
      await until(() => page.isClosed(), 'detached page still live')
      assert.equal(
        await a.wc.executeJavaScript("fetch('/publication/disconnect/release').then(r=>r.text())"),
        'released',
      )
    } else {
      await page.waitForFunction(() => document.querySelector('output').textContent.length > 0)
      assert.equal(await page.evaluate(() => window.clicks), 1)
      assert.equal(await page.evaluate(() => window.attempts), scenario === 'concurrent' ? 2 : 1)
      const result = await page.textContent('output')
      assert.equal(
        result,
        {
          success: 'accepted',
          reject: 'rejected',
          lost: 'lost',
          reset: 'lost',
          concurrent: 'lost',
          busy: 'lost',
          delayed: 'pending',
        }[scenario],
      )
      if (['lost', 'reset', 'concurrent', 'busy'].includes(scenario))
        await until(
          () => state().sideEffects.at(-1).status === 'result-unknown',
          'network failure was not recorded by the publication policy: ' + scenario,
        )
      if (scenario === 'lost') {
        a.wc.debugger.detach()
        await until(() => page.isClosed(), 'receipt page still live')
      }
    }
    const status =
      scenario === 'reject' ? 'rejected' : scenario === 'success' ? 'verified' : 'result-unknown'
    if (status === 'verified')
      data(await service.observeArticlePublishingSideEffect(...args, key, status, workspaceId))
    else if (['reject', 'delayed', 'disconnect'].includes(scenario))
      await guard.observeSideEffect(tasks.getTask(task.id), key, status, ctx)
    assert.equal(state().sideEffects.at(-1).status, status)
    assert.equal(
      (
        await service.reserveArticlePublishingSideEffect(
          ...args,
          'publish',
          'retry',
          task.id,
          workspaceId,
        )
      ).success,
      false,
    )
    session.abort()
    tasks.finishTask(task.id)
    await until(() => !a.wc.debugger.isAttached(), 'task debugger leaked')
    const current = data(service.getProjectSnapshot(workspaceId)).affairs[0]
    const review = new fixture.PublishingPageAccess(
      bridge,
      manager,
      tasks,
      service,
      workspaceId,
      PROFILE,
      current,
      current.attempts[0],
      'review',
      [ORIGIN],
    )
    try {
      const reader = await review.acquire(tabId, 'read-only')
      const read = () =>
        reader.evaluate(
          async (name) => (await fetch('/publication/' + name + '/read')).text(),
          scenario,
        )
      if (scenario === 'delayed') assert.equal(await read(), 'pending')
      assert.equal(await read(), ['reject', 'busy'].includes(scenario) ? 'absent' : 'found')
      assert.equal(await reader.evaluate(() => window.stamp), original)
    } finally {
      review.release()
    }
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 0)
    assert(!a.wc.debugger.isAttached() && !b.wc.debugger.isAttached())
    await service.flush()
    if (scenario === 'reset') {
      await a.wc.session.cookies.flushStore()
      await writeFile(
        join(PROFILE, 'recovery.json'),
        JSON.stringify({
          workspaceId,
          resources: resources(),
          profileId,
          args,
          taskId: task.id,
          key,
        }),
      )
    }
    console.log('PASS transaction', scenario, status)
  }
}
