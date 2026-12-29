// @vitest-environment jsdom
import React from 'react'
import { createRoot } from 'react-dom/client'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { parseWorkTaskFile, WORK_TASK_STATUS_LABEL } from '@shared/work-task/work-task-file'
import { reviewReport } from '@shared/work-task/custom-review'
import { LegacyCustomWorkView } from './LegacyCustomWorkView'

it.each(['quote-draft', 'quote-done', 'review-draft', 'review-done'])(
  'reads and exports frozen %s without writing the source',
  async (key) => {
    const path = 'src/shared/work-task/fixtures/' + key + '.work.md'
    const hash = () => createHash('sha256').update(readFileSync(path)).digest('hex')
    const before = hash()
    const result = parseWorkTaskFile(readFileSync(path, 'utf8'))
    if (!result.ok) throw Error(result.error.message)
    const { properties } = result.document
    const report = reviewReport(properties.title, properties.custom!)
    const el = document.createElement('div')
    const root = createRoot(el)
    const openAsText = vi.fn()
    const saveTextDocument = vi.fn(async () => ({ status: 'saved' }))
    const showSaveDialog = vi
      .fn()
      .mockResolvedValueOnce({ filePath: path, saveAsId: 'old', markdownTargetHash: before })
      .mockResolvedValue({ filePath: 'new.md', saveAsId: 'new', markdownTargetHash: null })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('cclinkStudio', { dialog: { showSaveDialog }, fs: { saveTextDocument } })
    try {
      await React.act(async () =>
        root.render(
          <LegacyCustomWorkView properties={properties} path={path} openAsText={openAsText} />,
        ),
      )
      expect(el.textContent).toContain('旧版自定义工作，仅供查看')
      expect(el.textContent).toContain(
        properties.title + ' · ' + WORK_TASK_STATUS_LABEL[properties.status],
      )
      expect(el.querySelector('pre')?.textContent).toBe(report)
      const [open, save] = el.querySelectorAll('button')
      open.click()
      expect(openAsText).toHaveBeenCalledOnce()
      await React.act(async () => save.click())
      expect(saveTextDocument).not.toHaveBeenCalled()
      await React.act(async () => save.click())
      expect(saveTextDocument).toHaveBeenCalledExactlyOnceWith({
        filePath: 'new.md',
        saveAsId: 'new',
        content: report + '\n',
        expectedHash: null,
      })
      expect(hash()).toBe(before)
    } finally {
      React.act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  },
)
