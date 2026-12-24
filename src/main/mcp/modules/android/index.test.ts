import { describe, it, expect, vi } from 'vitest'
import { toolNameToActionType, AndroidToolModule } from './index'
import { ANDROID_ACTION_TYPES } from '../../../android/android-actions'

// ─── toolNameToActionType ────────────────────────────

describe('toolNameToActionType', () => {
  it('简单工具名：去掉 android_ 前缀', () => {
    expect(toolNameToActionType('android_screenshot')).toBe('screenshot')
  })

  it('多段 snake_case 转为 camelCase', () => {
    expect(toolNameToActionType('android_dump_ui')).toBe('dumpUi')
  })

  it('go_home 转为 goHome', () => {
    expect(toolNameToActionType('android_go_home')).toBe('goHome')
  })

  it('list_packages 转为 listPackages', () => {
    expect(toolNameToActionType('android_list_packages')).toBe('listPackages')
  })

  it('没有 android_ 前缀时不报错', () => {
    expect(toolNameToActionType('screenshot')).toBe('screenshot')
  })

  it('空字符串返回空字符串', () => {
    expect(toolNameToActionType('')).toBe('')
  })
})

// ─── AndroidToolModule 工具定义校验 ──────────────────

const mockBridge = { isConnected: () => false } as any
const module = new AndroidToolModule(mockBridge)
const TOOLS = module.tools

describe('AndroidToolModule 工具定义', () => {
  it('登记结构化操作与由统一授权控制的真机命令', () => {
    expect(TOOLS).toHaveLength(15)
    expect(TOOLS.find((tool) => tool.name === 'android_shell')?.annotations.destructiveHint).toBe(
      true,
    )
  })

  it('所有工具名以 android_ 开头', () => {
    for (const def of TOOLS) {
      expect(def.name).toMatch(/^android_/)
    }
  })

  it('工具名没有重复', () => {
    const names = TOOLS.map((d) => d.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('每个工具都有必需字段', () => {
    for (const def of TOOLS) {
      expect(def).toHaveProperty('name')
      expect(def).toHaveProperty('description')
      expect(def).toHaveProperty('inputSchema')
      expect(def).toHaveProperty('annotations')
      expect(def.inputSchema).toHaveProperty('type', 'object')
      expect(def.inputSchema).toHaveProperty('properties')
    }
  })

  it('annotations 的 readOnlyHint 和 destructiveHint 都是布尔值', () => {
    for (const def of TOOLS) {
      expect(typeof def.annotations.readOnlyHint).toBe('boolean')
      expect(typeof def.annotations.destructiveHint).toBe('boolean')
    }
  })

  it('每个工具名都能映射到有效的 action type', () => {
    for (const def of TOOLS) {
      const actionType = toolNameToActionType(def.name)
      expect(ANDROID_ACTION_TYPES).toContain(actionType)
    }
  })

  it('在 ADB 副作用前拒绝 Run 工作空间外的 APK', async () => {
    const assertReadableFile = vi.fn().mockRejectedValue(new Error('OUTSIDE_WORKSPACE'))
    const ownerDeskFiles = {
      workspace: '/workspace/a',
      readRoots: [],
      deniedRoots: ['/workspace/b'],
    }
    const fileService = {
      withAccess: vi.fn((_context: unknown, operation: () => unknown) => operation()),
      assertReadableFile,
    }
    const securedModule = new AndroidToolModule(
      { isConnected: () => true } as any,
      undefined,
      fileService as any,
    )

    await expect(
      securedModule.execute(
        'android_install_apk',
        { path: '/workspace/b/canary.apk' },
        {
          ownerDeskFiles,
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(fileService.withAccess).toHaveBeenCalledWith(
      expect.objectContaining({ ownerDeskFiles }),
      expect.any(Function),
    )
    expect(assertReadableFile).toHaveBeenCalledWith('/workspace/b/canary.apk')
  })

  describe('全局会话的本地文件', () => {
    const fullGlobal = {
      permissionMode: 'full',
      agentBackend: 'codex',
      trustedWorkspace: { kind: 'global', workspaceKey: null, fullLocalAccess: true },
    } as const
    const setup = () => {
      const fileService = {
        withAccess: vi.fn((_context: unknown, operation: () => unknown) => operation()),
        assertReadableFile: vi.fn().mockRejectedValue(new Error('FILE_SERVICE_CHECK')),
      }
      const securedModule = new AndroidToolModule(
        { isConnected: () => true } as any,
        undefined,
        fileService as any,
      )
      return { fileService, securedModule }
    }

    it.each([
      ['android_install_apk', { path: '/Users/me/app.apk' }, '/Users/me/app.apk'],
      [
        'android_push_file',
        { local: '/Users/me/a.txt', remote: '/sdcard/a.txt' },
        '/Users/me/a.txt',
      ],
    ])('%s 在完全访问下交由 FileService 校验绝对路径', async (tool, params, path) => {
      const { fileService, securedModule } = setup()
      const ownerDeskFiles = { workspace: '/workspace/a', readRoots: [], deniedRoots: [] }
      await expect(
        securedModule.execute(tool, params, { ...fullGlobal, ownerDeskFiles } as any),
      ).rejects.toThrow('FILE_SERVICE_CHECK')
      expect(fileService.withAccess).toHaveBeenCalledWith(
        { trustedWorkspace: fullGlobal.trustedWorkspace, ownerDeskFiles },
        expect.any(Function),
      )
      expect(fileService.assertReadableFile).toHaveBeenCalledWith(path)
    })

    it.each([
      ['相对路径', 'app.apk', {}],
      ['缺少宿主签发', '/a.apk', { trustedWorkspace: { kind: 'global', workspaceKey: null } }],
      ['自动档', '/a.apk', { permissionMode: 'auto' }],
      ['严格档', '/a.apk', { permissionMode: 'strict' }],
      ['受限运行', '/a.apk', { conversationId: 'internal-ai-review-1' }],
      ['远程工作空间', '/a.apk', { trustedWorkspace: { kind: 'remote', workspaceKey: 'r' } }],
    ] as const)('拒绝%s，且模型参数不能伪造授权', async (_label, path, override) => {
      const { fileService, securedModule } = setup()
      await expect(
        securedModule.execute(
          'android_install_apk',
          { path, fullLocalAccess: true },
          {
            ...fullGlobal,
            ...override,
          },
        ),
      ).rejects.toThrow('本次 Run 启动时固定的本地工作空间')
      expect(fileService.withAccess).not.toHaveBeenCalled()
    })
  })

  it('缺少本轮完全访问时拒绝直接调用', async () => {
    const securedModule = new AndroidToolModule({ isConnected: () => true } as any)

    await expect(securedModule.execute('android_shell', { command: 'id' })).rejects.toThrow(
      '完全访问授权',
    )
  })
})
