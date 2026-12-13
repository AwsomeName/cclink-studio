import { expect, it } from 'vitest'
import { agentImageOutputGuidance } from './editor-write-guidance'

it('tells the agent to keep shown images in the workspace and cite them by absolute path', () => {
  const text = agentImageOutputGuidance('/Users/me/笔记')
  expect(text).toContain('保存到当前工作空间 /Users/me/笔记 内')
  expect(text).toContain('![标题](</Users/me/笔记/目录/文件名.png>)')
  expect(text).toContain('不要保存到 /tmp')
})
