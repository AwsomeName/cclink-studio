import { describe, expect, it } from 'vitest'
import {
  cadConvertRequestSchema,
  hardwarePackageEntrySchema,
  projectOpsPublicationSchema,
  workspaceStateConversationValueSchema,
  workspaceStateValueSchema,
  workspaceStateWorkspaceKeySchema,
} from './workbench-ipc-schema'

describe('workbench IPC schemas', () => {
  it('requires absolute CAD paths', () => {
    expect(() => cadConvertRequestSchema.parse({ inputPath: '../part.step' })).toThrow()
    expect(cadConvertRequestSchema.parse({ inputPath: '/tmp/part.step' })).toEqual({
      inputPath: '/tmp/part.step',
    })
  })

  it('rejects archive path traversal', () => {
    expect(() => hardwarePackageEntrySchema.parse('../../secret.txt')).toThrow('路径穿越')
    expect(hardwarePackageEntrySchema.parse('layers/top.gbr')).toBe('layers/top.gbr')
  })

  it('rejects publication URLs carrying credentials', () => {
    expect(() =>
      projectOpsPublicationSchema.parse({
        platformId: 'v2ex',
        status: 'draft',
        url: 'https://user:secret@example.com/draft',
      }),
    ).toThrow('明文凭证')
  })

  it('accepts only standard bounded JSON state', () => {
    expect(() => workspaceStateValueSchema.parse({ value: Number.NaN })).toThrow('非有限数字')
    expect(() => workspaceStateValueSchema.parse(new Date())).toThrow('普通 JSON 对象')
    expect(workspaceStateValueSchema.parse({ tabs: [] })).toEqual({ tabs: [] })
  })

  it('accepts bounded CCLink workspace keys without treating arbitrary URLs as local paths', () => {
    expect(workspaceStateWorkspaceKeySchema.parse('cclink://agent-1/workspace-1')).toBe(
      'cclink://agent-1/workspace-1',
    )
    expect(() => workspaceStateWorkspaceKeySchema.parse('https://example.com/workspace')).toThrow()
    expect(workspaceStateWorkspaceKeySchema.parse('codexhost://m-1/%2FUsers%2Fa%2Fproj')).toBe(
      'codexhost://m-1/%2FUsers%2Fa%2Fproj',
    )
    expect(() => workspaceStateWorkspaceKeySchema.parse('ftp://m-1/x')).toThrow()
    expect(() => workspaceStateWorkspaceKeySchema.parse('cclink://agent-1')).toThrow()
  })

  it('allows bounded long-running Agent history without relaxing other workspace sections', () => {
    const sixMegabytes = { content: 'x'.repeat(6 * 1024 * 1024) }

    expect(() => workspaceStateValueSchema.parse(sixMegabytes)).toThrow('超过大小限制')
    expect(workspaceStateConversationValueSchema.parse(sixMegabytes)).toEqual(sixMegabytes)
  })
})
