import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentSkillSummary } from '@shared/agent-skill'
import type { AgentMountedResource } from '../../types'
import {
  computeVisibleChipCount,
  isResourceClusterEscape,
  measuredChipLayout,
  MountedResourceBar,
} from './mounted-resource-bar'

beforeAll(() => {
  vi.stubGlobal('React', React)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const SAMPLE_SKILLS: AgentSkillSummary[] = [
  {
    skillId: 'grill-me',
    name: 'grill-me',
    version: 1,
    label: '方案拷问',
    description: '对设计与假设进行拷问',
    source: 'builtin',
    available: true,
    contentHash: 'hash-1',
  },
]

function makeFileResource(
  id: string,
  label: string,
  detail = `/repo/${label}`,
): AgentMountedResource {
  return {
    id,
    kind: 'file',
    label,
    detail,
    ref: { type: 'file', path: detail },
  }
}

describe('MountedResourceBar & computeVisibleChipCount', () => {
  it('reserves the measured overflow width, including when zero chips fit', () => {
    const count = (width: number, chips: number[], badgeWidths = [28, 36]) =>
      computeVisibleChipCount({
        clusterWidth: width,
        atWidth: 21,
        chipWidths: chips,
        gap: 4,
        overflowWidths: badgeWidths,
      })
    expect(count(90, [])).toBe(0)
    expect(count(90, [140])).toBe(0) // +1
    expect(count(165, [140])).toBe(1)
    expect(count(250, Array(5).fill(54))).toBe(3)
    expect(count(250, Array(5).fill(146))).toBe(1)
    expect(count(117, Array(12).fill(54))).toBe(0) // +12
    expect(count(119, Array(12).fill(54))).toBe(1) // +11
    expect(count(119, Array(12).fill(54), [28, 40])).toBe(0)
  })

  it('keeps overflow expanded after measuring new items until every chip fits', () => {
    const expanded = { visible: 2, expanded: true }
    expect(measuredChipLayout(expanded, 2, 7)).toBe(expanded)
    expect(measuredChipLayout(expanded, 0, 7)).toEqual({ visible: 0, expanded: true })
    expect(measuredChipLayout(expanded, 7, 7)).toEqual({ visible: 7, expanded: false })
  })

  it('only handles Escape from focused, visible resource controls', () => {
    const chip = {},
      titleEditor = {}
    const escape = (focused: object, hidden = false, prevented = false) =>
      isResourceClusterEscape({
        key: 'Escape',
        defaultPrevented: prevented,
        nativeEvent: { isComposing: false },
        currentTarget: {
          ownerDocument: { activeElement: focused },
          contains: (target: object) => target === chip,
          closest: () => (hidden ? {} : null),
        },
      } as unknown as React.KeyboardEvent<HTMLDivElement>)
    expect(escape(chip)).toBe(true)
    expect(escape(titleEditor)).toBe(false)
    expect(escape(chip, true)).toBe(false)
    expect(escape(chip, false, true)).toBe(false)
  })

  it('renders an accessible pin empty trigger in compact mode with 0 resources and 0 skills', () => {
    const html = renderToStaticMarkup(
      <MountedResourceBar resources={[]} onRemove={vi.fn()} onOpenResourceMenu={vi.fn()} />,
    )
    expect(html).toContain('class="agent-resource-empty-trigger"')
    expect(html).toContain('挂载文件、目录或标签（每条消息都带）')
    expect(html).not.toContain('agent-resource-bar-label')
    expect(html).not.toContain('>资源<')
  })

  it('merges resources and skills into one compact cluster without @ prefix and uses two <button>s per resource chip', () => {
    const rangeResource: AgentMountedResource = {
      id: 'range-1',
      kind: 'file-range',
      label: 'motor_ctrl.c:L42-L88',
      detail: 'src/motor_ctrl.c 第 42-88 行',
      ref: {
        type: 'file-range',
        path: 'src/motor_ctrl.c',
        startLine: 42,
        endLine: 88,
      },
    }
    const html = renderToStaticMarkup(
      <MountedResourceBar
        resources={[makeFileResource('r1', 'LCD.PcbDoc'), rangeResource]}
        skills={[{ skillId: 'grill-me', version: 1 }]}
        availableSkills={SAMPLE_SKILLS}
        onRemove={vi.fn()}
        onRemoveSkill={vi.fn()}
        onOpen={vi.fn()}
        onOpenResourceMenu={vi.fn()}
      />,
    )

    expect(html).not.toContain('agent-resource-bar-label')
    expect(html).not.toContain('@ LCD.PcbDoc')
    expect(html).toContain('aria-label="挂载资源到会话"')
    expect(html).toMatch(
      /class="agent-resource-chip-open"[^>]*>.*?class="agent-resource-chip-name">LCD\.PcbDoc</u,
    )
    expect(html).toContain('aria-label="移除 LCD.PcbDoc"')
    expect(html).toContain('>motor_ctrl.c<')
    expect(html).toContain('>L42–88<')
    expect(html).toContain('>选区<')
    expect(html).toContain('agent-skill-chip')
    expect(html).toContain('>方案拷问<')
    expect(html).toContain('aria-label="移除 方案拷问"')
    // Until the first positive measurement, only pin and +3 are visible.
    // Folded resource and skill buttons remain in the DOM for width measurement.
    expect(html.match(/<button\b/gu)).toHaveLength(7)
    expect(html.match(/data-folded="true"/gu)).toHaveLength(3)
    expect(html).toMatch(/<button[^>]*class="agent-resource-overflow-btn"[^>]*>\+3<\/button>/u)
  })

  it('uses the same resource controls when no skills are attached', () => {
    const html = renderToStaticMarkup(
      <MountedResourceBar resources={[makeFileResource('r1', 'LCD.PcbDoc')]} onRemove={vi.fn()} />,
    )
    expect(html).not.toContain('agent-resource-bar-label')
    expect(html).toContain('aria-label="移除 LCD.PcbDoc"')
    expect(html).toContain('aria-label="挂载资源到会话"')
  })
})
