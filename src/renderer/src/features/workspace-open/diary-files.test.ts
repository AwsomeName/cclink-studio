import { describe, expect, it } from 'vitest'
import { useFsStore } from '../../stores/fs-store'
import { isRecognizedDiary, revealInFileTree } from './diary-files'

it('keeps a newer explicit selection when diary expansion finishes', async () => {
  const before = useFsStore.getState()
  try {
    useFsStore.setState({
      workspacePath: '/a',
      tree: [{ type: 'directory', name: '个人计划', path: '/a/个人计划' }],
      selectedPath: null,
      toggleDir: async () => {
        useFsStore.setState({ selectedPath: '/a/录屏' })
      },
    })
    await revealInFileTree('/a/个人计划', () => !useFsStore.getState().selectedPath)
    expect(useFsStore.getState().selectedPath).toBe('/a/录屏')
  } finally {
    useFsStore.setState(before)
  }
})

describe('diary file recognition for rename/move warnings', () => {
  it('accepts dated diaries in month folders, including merged months and dash names', () => {
    expect(isRecognizedDiary('2026/11/1121_周六.md')).toBe(true)
    expect(isRecognizedDiary('2026/07-08/0715_周三.md')).toBe(true)
    expect(isRecognizedDiary('2026/11/1118-周三.md')).toBe(true)
  })
  it('rejects names or places that history and drafting would not find', () => {
    expect(isRecognizedDiary('2026/11/杂记.md')).toBe(false)
    expect(isRecognizedDiary('2026/1121_周六.md')).toBe(false)
    expect(isRecognizedDiary('项目记录/1121_周六.md')).toBe(false)
    expect(isRecognizedDiary('2026/11/1121_周六.txt')).toBe(false)
  })
})
