import { describe, it, expect } from 'vitest'
import { requestsBoardDesign } from './board-design'
import { boardEditSteps } from './board-edit-steps'
import type { BoardRouteOp } from '../../shared/eda/kicad-pcb-edit'

describe('PCB design intent and atomic geometry', () => {
  it.each([
    '根据原理图帮我画块板',
    '设计PCB',
    '复刻这块 PCB',
    '把厂商的 Gerber 还原成可编辑的 KiCad 工程',
    '导入厂商铜层',
    '请帮我抄板',
    '直接用脚本生成整个 PCB',
    '电路板上把芯片摆好',
    '帮忙画一块轨迹球板',
    '把板子的线布好，铺铜',
    '生成 KiCad 双层板并完成布线',
    'Design a PCB',
  ])('recognizes %s', (message) => {
    expect(requestsBoardDesign(message)).toBe(true)
  })
  it.each([
    'PCB 布线有什么注意事项？',
    'PCB 布线怎么做？',
    '请列出 R1 连接的网络',
    '帮我写一篇关于 PCB 布线的文章',
    '帮我检查元件布局有没有问题',
    '不用改板，列出 PCB 的元件',
    'What is PCB layout?',
  ])('keeps %s in ordinary chat', (question) => {
    expect(requestsBoardDesign(question, true)).toBe(false)
  })
  it('uses mounted boards without affecting other project work', () => {
    expect(requestsBoardDesign('把 R1 移动一点', true)).toBe(true)
    expect(requestsBoardDesign('调整元件布局', true)).toBe(true)
    expect(requestsBoardDesign('修改项目 README', true)).toBe(false)
    expect(requestsBoardDesign('请更新 PCB 编辑器工具栏')).toBe(false)
    expect(requestsBoardDesign('解释一下 PCB 是什么')).toBe(false)
    expect(requestsBoardDesign('修改项目 README')).toBe(false)
    expect(requestsBoardDesign('设计 PCB 录屏功能')).toBe(false)
    expect(requestsBoardDesign('请解释 PCB 布线规则')).toBe(false)
    expect(requestsBoardDesign('画 KiCad 原理图')).toBe(false)
    expect(requestsBoardDesign('查看厂商 Gerber')).toBe(false)
    expect(requestsBoardDesign('帮我实现 Gerber 铜层导入功能')).toBe(false)
    expect(requestsBoardDesign('评估一下复刻这块 PCB 的难度')).toBe(false)
    expect(requestsBoardDesign('设计一个看板')).toBe(false)
  })
  const a = { x: 1, y: 2 },
    b = { x: 2, y: 3 },
    c = { x: 3, y: 4 },
    d = { x: 5, y: 6 },
    e = { x: 6, y: 7 }
  const route: BoardRouteOp = {
    op: 'add_route',
    net: 'GND',
    width: 0.25,
    runs: [
      { layer: 'F.Cu', points: [a, b] },
      { layer: 'B.Cu', points: [b, c] },
      { layer: 'F.Cu', points: [d, e] },
    ],
    vias: [
      { at: b, size: 0.6, drill: 0.3 },
      { at: e, size: 0.6, drill: 0.3 },
    ],
  }
  it('splits disconnected branches but preserves layer changes with their via', () => {
    expect(boardEditSteps([route])).toEqual([
      [{ ...route, runs: route.runs.slice(0, 2), vias: [route.vias[0]] }],
      [{ ...route, runs: route.runs.slice(2), vias: [route.vias[1]] }],
    ])
  })
  it('rejects unrelated vias and oversized edits', () => {
    expect(() => boardEditSteps([{ ...route, runs: route.runs.slice(0, 1) }])).toThrow('过孔')
    expect(() => boardEditSteps([{ ...route, runs: Array(65).fill(route.runs[0]) }])).toThrow(
      '走线过长',
    )
  })
  it('separates runs that only overlap in projection across layers', () => {
    const step = { ...route, runs: route.runs.slice(0, 2), vias: [] }
    expect(boardEditSteps([step])).toHaveLength(2)
  })
})
