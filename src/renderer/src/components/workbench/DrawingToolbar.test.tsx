import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileBarContext } from './FilePreviewBar'
import { DrawingStatusBar, DrawingToolbar, DrawingViewOptionsBody } from './DrawingToolbar'

beforeEach(() => {
  vi.stubGlobal('React', React)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DrawingToolbar & DrawingStatusBar (Plan A)', () => {
  it('renders single-line schematic toolbar with accessible names and conditional primary action', () => {
    const markup = renderToStaticMarkup(
      <DrawingToolbar
        docKind="schematic"
        fileName="power_audio.SchDoc"
        filePath="/workspace/01_原理图/power_audio.SchDoc"
        badgeTypeLabel="原理图"
        zoom={{
          scale: 4.8,
          onZoomIn: vi.fn(),
          onZoomOut: vi.fn(),
          onFit: vi.fn(),
        }}
        primaryAction={{
          label: '定位 U9 · 带我读图',
          variant: 'accent',
          icon: 'sparkle',
          onClick: vi.fn(),
        }}
        onReload={vi.fn()}
        onOpenExternal={vi.fn()}
        openExternalLabel="系统打开"
        hiddenTextOption={{
          checked: false,
          onChange: vi.fn(),
        }}
        sensitivityOption={{
          value: 0.3,
          hint: '原理图单独记住',
          onChange: vi.fn(),
        }}
      />,
    )

    expect(markup).toContain('role="toolbar"')
    expect(markup).toContain('aria-label="图纸工具栏"')
    expect(markup).toContain('title="/workspace/01_原理图/power_audio.SchDoc"')
    expect(markup).toContain('power_audio.SchDoc')
    expect(markup).toContain('原理图 · ')
    expect(markup).toContain('aria-label="缩小图纸"')
    expect(markup).toContain('aria-label="图纸缩放"')
    expect(markup).toContain('480%')
    expect(markup).toContain('aria-label="放大图纸"')
    expect(markup).toContain('aria-label="适合窗口"')
    expect(markup).toContain('定位 U9 · 带我读图')
    expect(markup).toContain('aria-label="重新加载"')
    expect(markup).toContain('aria-label="系统打开"')
    expect(markup).toContain('aria-label="视图选项"')
    expect(markup).not.toContain('has-active-option')
  })

  it('keeps layer reload and a single download when the file supplies its own actions', () => {
    const markup = renderToStaticMarkup(
      <FileBarContext.Provider
        value={{
          title: 'Host · /board.PcbDoc',
          heading: 'board.PcbDoc',
          left: '只读',
          reload: <button>重新读取</button>,
          actions: <button>下载到本机</button>,
        }}
      >
        <DrawingToolbar
          docKind="pcb"
          fileName="board.PcbDoc"
          filePath="/board.PcbDoc"
          badgeTypeLabel="PCB"
          onReload={vi.fn()}
          onOpenExternal={vi.fn()}
          openExternalLabel="下载到本机"
        />
      </FileBarContext.Provider>,
    )
    expect(markup.match(/role="toolbar"/g)).toHaveLength(1)
    expect(markup.match(/下载到本机/g)).toHaveLength(1)
    expect(markup).toContain('aria-label="重新加载"')
    expect(markup).not.toContain('重新读取')
  })

  it('renders PCB layer selector and lights up active indicator dot when hidden text or overlap marking is enabled', () => {
    const hiddenActive = renderToStaticMarkup(
      <DrawingToolbar
        docKind="pcb"
        fileName="LCD.PcbDoc"
        filePath="/workspace/LCD.PcbDoc"
        badgeTypeLabel="PCB"
        contextSelect={{
          prefixLabel: '层',
          ariaLabel: 'PCB 层',
          value: 'TOP',
          options: [
            { value: '', label: '全部层' },
            { value: 'TOP', label: 'TOP' },
          ],
          onChange: vi.fn(),
        }}
        zoom={{ scale: 1, onZoomIn: vi.fn(), onZoomOut: vi.fn(), onFit: vi.fn() }}
        onReload={vi.fn()}
        onOpenExternal={vi.fn()}
        openExternalLabel="系统打开"
        hiddenTextOption={{ checked: true, onChange: vi.fn() }}
      />,
    )

    expect(hiddenActive).toContain('aria-label="PCB 层"')
    expect(hiddenActive).toContain('has-active-option')

    const overlapActive = renderToStaticMarkup(
      <DrawingToolbar
        docKind="schematic"
        fileName="power_audio.SchDoc"
        filePath="/workspace/power_audio.SchDoc"
        badgeTypeLabel="原理图"
        onOpenExternal={vi.fn()}
        openExternalLabel="系统打开"
        hiddenTextOption={{ checked: false, onChange: vi.fn() }}
        overlapTextOption={{ count: 11, checked: true, onChange: vi.fn() }}
      />,
    )

    expect(overlapActive).toContain('has-active-option')
  })

  it('renders popover body with hidden text, overlap text, zoom sensitivity reset, full path, and narrow overflow actions', () => {
    const wideBody = renderToStaticMarkup(
      <DrawingViewOptionsBody
        filePath="/workspace/01_原理图/power_audio.SchDoc"
        isNarrow={false}
        onReload={vi.fn()}
        onOpenExternal={vi.fn()}
        openExternalLabel="系统打开"
        hiddenTextOption={{ checked: true, onChange: vi.fn() }}
        overlapTextOption={{ count: 11, checked: false, onChange: vi.fn() }}
        sensitivityOption={{ value: 0.3, hint: '原理图单独记住', onChange: vi.fn() }}
        metaSummary="元件 71 · 引脚 200 · 导线 174"
        onCopyPath={vi.fn()}
        onClosePopover={vi.fn()}
      />,
    )

    expect(wideBody).toContain('aria-label="显示隐藏文字"')
    expect(wideBody).toContain('aria-label="标出重叠文字（11 处）"')
    expect(wideBody).toContain('aria-label="缩放灵敏度"')
    expect(wideBody).toContain('30%')
    expect(wideBody).toContain('恢复 100%')
    expect(wideBody).toContain('/workspace/01_原理图/power_audio.SchDoc')
    expect(wideBody).toContain('复制路径')
    expect(wideBody).not.toContain('重新加载')

    const narrowBody = renderToStaticMarkup(
      <DrawingViewOptionsBody
        filePath="/workspace/amp.kicad_pcb"
        isNarrow={true}
        primaryAction={{
          label: '导出生产文件',
          variant: 'teal',
          icon: 'export',
          onClick: vi.fn(),
        }}
        onReload={vi.fn()}
        onOpenExternal={vi.fn()}
        openExternalLabel="用 KiCad 打开"
        sensitivityOption={{ value: 1, hint: '与 PCB 共享记住', onChange: vi.fn() }}
        metaSummary="由 KiCad 8.0.6 出图 · 板子总览"
        onCopyPath={vi.fn()}
        onClosePopover={vi.fn()}
      />,
    )

    expect(narrowBody).toContain('导出生产文件')
    expect(narrowBody).toContain('重新加载')
    expect(narrowBody).toContain('用 KiCad 打开')
    expect(narrowBody).toContain('由 KiCad 8.0.6 出图 · 板子总览')
    expect(narrowBody).toContain('只读预览，不执行电气规则或制造检查')
  })

  it('renders single 24px status bar with object counts and read-only disclaimer', () => {
    const statusMarkup = renderToStaticMarkup(
      <DrawingStatusBar
        leftText="元件 71 · 引脚 200 · 导线 174"
        statusPill="已显示隐藏文字"
        rightText="0 适合窗口 · 只读预览，不执行电气规则或制造检查"
      />,
    )

    expect(statusMarkup).toContain('元件 71 · 引脚 200 · 导线 174')
    expect(statusMarkup).toContain('已显示隐藏文字')
    expect(statusMarkup).toContain('只读预览，不执行电气规则或制造检查')
  })
})
