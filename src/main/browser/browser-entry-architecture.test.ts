import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('keeps browser allocation and native view creation behind single entry points', () => {
  const root = 'src/renderer/src'
  const owners = [
    [/\.webResources\s*\.beginDraft\s*\(/, 'features/web-resources/open-default-browser-tab.ts'],
    [/[{,]\s*browserProfile\s*:\s*null\b/, 'features/web-resources/open-default-browser-tab.ts'],
    [/\.browser\s*\.createView\s*\(/, 'components/workbench/use-browser-view-lifecycle.ts'],
  ] as const
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    .map((file) => [file.replaceAll('\\', '/'), readFileSync(join(root, file), 'utf8')] as const)
  for (const [pattern, owner] of owners) {
    expect(
      files.filter(([, code]) => pattern.test(code)).map(([file]) => file),
      String(pattern),
    ).toEqual([owner])
  }
  for (const file of [
    'src/shared/ipc/browser.ts',
    'src/main/browser/browser-manager.ts',
    'src/main/mcp/modules/browser/index.ts',
    join(root, 'bootstrap/use-browser-open-requests.ts'),
  ]) {
    expect(readFileSync(file, 'utf8'), file).not.toMatch(
      /\b(?:ordinaryOnly|openOrdinaryBrowserTab|isExcludedProfile|DRAFT_PROFILE_OBSERVATION_ACTIONS)\b/,
    )
  }
})
