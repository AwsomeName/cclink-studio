import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('keeps the bar CSS independent so Rollup cannot hoist workbench styles', () => {
  const root = 'src/renderer/src/voice-bar'
  const imports = readdirSync(root)
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) =>
      [
        ...readFileSync(join(root, file), 'utf8').matchAll(/['"]([^'"]+\.css(?:\?[^'"]+)?)['"]/g),
      ].map((match) => match[1]),
    )
  expect(imports.filter((source) => !source.endsWith('?inline'))).toEqual(['./voice-bar.css'])
  expect(readFileSync(join(root, 'voice-bar.css'), 'utf8')).not.toMatch(/@import\b/)
  expect(readFileSync('src/renderer/voice-bar.html', 'utf8')).not.toMatch(/<link\b[^>]*stylesheet/i)
})
