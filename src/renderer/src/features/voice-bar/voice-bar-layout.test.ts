// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { measureVoiceBar } from './voice-bar-layout'
import { intersectsSurface } from '@shared/surface-rect'

function element(className: string, box: DOMRect, parent: HTMLElement = document.body) {
  const el = parent.appendChild(document.createElement('div'))
  el.className = className
  el.getBoundingClientRect = vi.fn(() => box)
  return el
}
afterEach(() => document.body.replaceChildren())
it('follows visible pane widths and the actual composer instead of a fixed inset', () => {
  element('app-topbar', new DOMRect(0, 0, 900, 47))
  const main = element('main-area', new DOMRect(0, 47, 900, 600))
  const pane = element('workbench', new DOMRect(200, 47, 380, 600), main)
  expect(measureVoiceBar()).toMatchObject({
    topbarBottom: 47,
    center: { x: 200, width: 380 },
    composerTop: null,
  })
  pane.getBoundingClientRect = () => new DOMRect(0, 47, 900, 600)
  expect(measureVoiceBar()?.center).toEqual({ x: 0, y: 47, width: 900, height: 600 })
  const center = element('agent-panel-center-shell', new DOMRect(200, 47, 700, 600), main)
  const composer = element('agent-composer-wrap', new DOMRect(208, 510, 680, 128), center)
  expect(measureVoiceBar()?.composerTop).toBe(510)
  composer.getBoundingClientRect = () => new DOMRect(208, 419, 680, 219)
  expect(measureVoiceBar()?.composerTop).toBe(419)
})
it.each([
  ['settings', 'settings-content'],
  ['memory', 'pm-page'],
  ['wechat', 'wx-room'],
])('uses the visible %s content even if workbench is retained', (page, name) => {
  element('app-topbar', new DOMRect(0, 0, 900, 47))
  element('main-area', new DOMRect(0, 47, 900, 600))
  const panel = element('', new DOMRect(0, 47, 900, 600))
  panel.id = 'studio-' + page + '-page'
  element(name, new DOMRect(260, 47, 320, 600), panel)
  expect(measureVoiceBar()?.center).toEqual({ x: 260, y: 47, width: 320, height: 600 })
})
it('reports visible menus, dialogs and surfaces and requires actual overlap', () => {
  element('app-topbar', new DOMRect(0, 0, 900, 47))
  element('main-area', new DOMRect(0, 47, 900, 600))
  element('floating-surface', new DOMRect(10, 90, 3, 10))
  element('unified-context-menu', new DOMRect(100, 50, 10, 20))
  element('', new DOMRect(80, 60, 20, 20)).role = 'dialog'
  element('floating-surface', new DOMRect())
  const boxes = measureVoiceBar()!.occluders
  expect(
    boxes.map((box) => intersectsSurface({ x: 100, y: 60, width: 320, height: 44 }, box)),
  ).toEqual([false, true, false])
})
