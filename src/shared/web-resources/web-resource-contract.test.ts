import { describe, expect, it } from 'vitest'
import { webResourcesIpcContracts } from './web-resource-contract'
import {
  parseAgentWebResourceLaunchAcknowledgement,
  parseAgentWebResourceLaunchRequest,
} from './web-resource-schema'

describe('web resources IPC contract', () => {
  it('accepts an arbitrary http website and trims user-entered metadata', () => {
    expect(
      webResourcesIpcContracts.createConnection.parseArgs([
        {
          workspaceRef: { kind: 'local', path: ' /Users/example/project ' },
          websiteName: '  国家知识产权局  ',
          entryUrl: 'https://cpservice.cnipa.gov.cn/',
          principalKind: 'company',
          principalName: '  示例科技有限公司 ',
          accountLabel: ' 经办账号 ',
          loginHint: '',
        },
      ]),
    ).toEqual([
      {
        workspaceRef: { kind: 'local', path: '/Users/example/project' },
        websiteName: '国家知识产权局',
        entryUrl: 'https://cpservice.cnipa.gov.cn/',
        principalKind: 'company',
        principalName: '示例科技有限公司',
        accountLabel: '经办账号',
        loginHint: undefined,
        websiteNotes: undefined,
        accountRole: undefined,
      },
    ])
  })

  it('rejects executable URLs and renderer-supplied session identifiers', async () => {
    const capture = (value: unknown): unknown => {
      try {
        webResourcesIpcContracts.createConnection.parseArgs([value])
      } catch (error) {
        return error
      }
      throw new Error('expected parse failure')
    }

    const executableUrlError = capture({
      workspaceRef: { kind: 'local', path: '/Users/example/project' },
      websiteName: 'Bad',
      entryUrl: 'javascript:alert(1)',
      principalKind: 'personal',
      principalName: 'User',
      accountLabel: 'Account',
    })
    await expect(
      webResourcesIpcContracts.createConnection.mapParseError?.(executableUrlError),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'INVALID_INPUT' },
    })

    expect(() =>
      webResourcesIpcContracts.createConnection.parseArgs([
        {
          workspaceRef: { kind: 'local', path: '/Users/example/project' },
          websiteName: 'Example',
          entryUrl: 'https://example.com',
          principalKind: 'personal',
          principalName: 'User',
          accountLabel: 'Account',
          browserProfileId: 'renderer-must-not-control-this',
        },
      ]),
    ).toThrow()
  })

  it('validates legacy import scope and principal', () => {
    expect(
      webResourcesIpcContracts.importProjectOpsConfig.parseArgs([
        {
          workspacePath: ' /Users/example/project ',
          principalKind: 'company',
          principalName: ' Example Ltd. ',
        },
      ]),
    ).toEqual([
      {
        workspacePath: '/Users/example/project',
        principalKind: 'company',
        principalName: 'Example Ltd.',
      },
    ])
    expect(() =>
      webResourcesIpcContracts.importProjectOpsConfig.parseArgs([
        { workspacePath: '', principalKind: 'company', principalName: 'Example Ltd.' },
      ]),
    ).toThrow()
  })

  it('accepts only the one-field draft save contract', () => {
    expect(
      webResourcesIpcContracts.saveDraft.parseArgs([
        {
          workspaceRef: { kind: 'local', path: ' /Users/example/project ' },
          draftId: '11111111-1111-4111-8111-111111111111',
          tabId: ' tab-draft ',
          displayName: ' 张三公司 ',
        },
      ]),
    ).toEqual([
      {
        workspaceRef: { kind: 'local', path: '/Users/example/project' },
        draftId: '11111111-1111-4111-8111-111111111111',
        tabId: 'tab-draft',
        displayName: '张三公司',
      },
    ])
    expect(() =>
      webResourcesIpcContracts.saveDraft.parseArgs([
        {
          workspaceRef: { kind: 'local', path: '/Users/example/project' },
          draftId: '11111111-1111-4111-8111-111111111111',
          tabId: 'tab-draft',
          displayName: '张三公司',
          accountRole: '不允许额外设计',
        },
      ]),
    ).toThrow()
  })

  it('accepts a bounded account label update and rejects extra fields', () => {
    const accountId = '11111111-1111-4111-8111-111111111111'
    expect(
      webResourcesIpcContracts.updateAccount.parseArgs([{ accountId, label: ' 13800138000 ' }]),
    ).toEqual([{ accountId, label: '13800138000' }])
    expect(() =>
      webResourcesIpcContracts.updateAccount.parseArgs([
        { accountId, label: '13800138000', browserProfileId: 'must-not-change' },
      ]),
    ).toThrow()
  })

  it('does not accept extra arguments on any channel', () => {
    expect(() => webResourcesIpcContracts.getSnapshot.parseArgs(['extra'])).toThrow()
    expect(() => webResourcesIpcContracts.createConnection.parseArgs([])).toThrow()
    expect(() => webResourcesIpcContracts.beginDraft.parseArgs([])).toThrow()
    expect(() => webResourcesIpcContracts.saveDraft.parseArgs([])).toThrow()
    expect(() => webResourcesIpcContracts.updateAccount.parseArgs([])).toThrow()
    expect(() => webResourcesIpcContracts.importProjectOpsConfig.parseArgs([])).toThrow()
  })

  it('keeps Agent launch requests local, explicit and strictly acknowledged', () => {
    const requestId = '11111111-1111-4111-8111-111111111111'
    expect(
      parseAgentWebResourceLaunchRequest({
        requestId,
        workspaceRef: { kind: 'local', path: '/workspace/a' },
        workspaceKey: '/workspace/a',
        descriptor: {
          webResourceRef: { accountId: '22222222-2222-4222-8222-222222222222' },
          title: '示例网站',
          entryUrl: 'https://example.com/account',
          browserProfileId: 'web-account-a',
        },
      }),
    ).toMatchObject({ requestId, workspaceRef: { kind: 'local' } })
    expect(() =>
      parseAgentWebResourceLaunchRequest({
        requestId,
        workspaceRef: { kind: 'global' },
        workspaceKey: '/workspace/a',
        descriptor: {},
      }),
    ).toThrow()
    expect(() => parseAgentWebResourceLaunchAcknowledgement({ requestId, success: true })).toThrow(
      '成功响应必须包含标签页',
    )
  })
})

it('accepts only an origin and bounded references for ordinary login selection', () => {
  const parse = (args: unknown) => webResourcesIpcContracts.resolveSiteLogin.parseArgs([args])
  const input = { workspaceRef: { kind: 'global' }, origin: 'https://account.aliyun.com' }
  expect(parse(input)).toEqual([input])
  for (const extra of [
    { origin: 'https://account.aliyun.com/login?token=secret' },
    { origin: 'file:///tmp/test' },
    { browserProfileId: 'other' },
    { selectedAccountId: 'bad' },
  ]) {
    expect(() => parse({ ...input, ...extra })).toThrow()
  }
})

it('does not mix a closed draft lookup with site selection or an arbitrary profile', () => {
  const input = {
    workspaceRef: { kind: 'local', path: '/ws' },
    restoreDraftId: '11111111-1111-4111-8111-111111111111',
  }
  const parse = (value: unknown) => webResourcesIpcContracts.resolveSiteLogin.parseArgs([value])
  expect(parse(input)).toEqual([input])
  for (const extra of [
    { origin: 'https://example.com' },
    { selectedAccountId: input.restoreDraftId },
    { browserProfileId: 'other' },
    { restoreDraftId: 'invalid' },
  ]) {
    expect(() => parse({ ...input, ...extra })).toThrow()
  }
})
