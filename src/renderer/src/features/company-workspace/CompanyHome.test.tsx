import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect, vi } from 'vitest'
import type { CompanyWorkspaceSnapshot } from '@shared/company-workspace/company-workspace-types'
import { CompanyHome, type CompanyHomeActions } from './CompanyHome'
vi.stubGlobal('React', React)
vi.mock('./CompanyDecisionCard', () => ({ CompanyDecisionCard: () => null }))
function render(state: CompanyWorkspaceSnapshot['finance']['state'], failed = false) {
  const month = '2026-01'
  const snapshot = {
    projects: [],
    cases: [],
    publications: [],
    sourceIssues: failed ? { publications: '发布数据不可用' } : {},
    finance: {
      state,
      month,
      projects: [],
      summary:
        state === 'ready'
          ? { netMinor: 0, incomeMinor: 0, expenseMinor: 0, projectSpending: [], pendingCount: 0 }
          : null,
    },
  } as unknown as CompanyWorkspaceSnapshot
  return renderToStaticMarkup(
    <CompanyHome
      snapshot={snapshot}
      month={month}
      chooseMonth={() => {}}
      money={(n) => '¥' + n}
      ledger={null}
      ledgerError={failed ? '流水读取失败' : null}
      accounts={[]}
      accountsError={failed ? '账号不可用' : null}
      actions={{} as CompanyHomeActions}
      now={0}
    />,
  )
}
it('区分未配置、真实零值和流水加载中', () => {
  const blank = render('not-initialized')
  expect(blank).toContain('未启用公司账目')
  expect(blank).not.toContain('¥0')
  expect(blank).not.toContain('本月没有待核对流水')
  const ready = render('ready')
  expect(ready).toContain('¥0')
  expect(ready).toContain('正在读取流水')
})
it('失败不冒充零收支、无待办或零发布', () => {
  const failed = render('unavailable', true)
  expect(failed).toContain('账目读取失败')
  expect(failed).toContain('发布数据不可用')
  expect(failed).not.toMatch(/¥0|今天没有|本月已发布并核验 0|本月没有待核对/)
  expect(render('ready', true)).toContain('流水读取失败')
})
