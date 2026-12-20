import { describe, expect, it } from 'vitest'
import {
  collectMarkdownDestinations,
  cclinkMarkdownMetadataLineOffset,
  parseCclinkMarkdownMetadata,
  rewriteMarkdownDestinations,
  stripCclinkMarkdownMetadata,
  withCclinkMarkdownMetadata,
} from '@shared/markdown-document'

describe('CCLink Markdown document metadata', () => {
  it('adds and removes a controlled invisible resource declaration', () => {
    const source = withCclinkMarkdownMetadata('# Plan\n', '/workspace/Plan.md')

    expect(source).toContain(
      '<!-- cclink-document: {"version":1,"resources":"Plan.assets/manifest.json"} -->',
    )
    expect(parseCclinkMarkdownMetadata(source)?.metadata.resources).toBe(
      'Plan.assets/manifest.json',
    )
    expect(stripCclinkMarkdownMetadata(source)).toBe('# Plan\n')
    expect(cclinkMarkdownMetadataLineOffset(source)).toBe(2)
  })

  it('does not accept unsafe or unknown metadata declarations', () => {
    expect(
      parseCclinkMarkdownMetadata(
        '<!-- cclink-document: {"version":1,"resources":"../outside/manifest.json"} -->\n',
      ),
    ).toBeNull()
    expect(
      parseCclinkMarkdownMetadata(
        '<!-- cclink-document: {"version":2,"resources":"a.assets/manifest.json"} -->\n',
      ),
    ).toBeNull()
  })
})

describe('Markdown resource destinations', () => {
  it('collects inline and reference destinations but ignores code', () => {
    const source = [
      '![diagram](Plan.assets/diagram.png)',
      '[brief][brief-ref]',
      '',
      '[brief-ref]: Plan.assets/brief.pdf',
      '',
      '`![code](Plan.assets/no.png)`',
      '',
      '```md',
      '![fenced](Plan.assets/no-2.png)',
      '```',
    ].join('\n')

    expect(collectMarkdownDestinations(source).map((item) => item.value)).toEqual([
      'Plan.assets/diagram.png',
      'Plan.assets/brief.pdf',
    ])
  })

  it('rewrites only the strict image src, preserving offsets, entities and code samples', () => {
    const tag = '<img title="![x](old/x)" width="208" alt="甲" src="old/a&amp;b.png?v=1&amp;k=2" />'
    const other = '<img src="old/raw.png" width="200" onload="x">'
    const body = [tag + '![乙](old/b.png)', other, '\x60' + tag + '\x60', '~~~', tag, '~~~'].join(
      '\n',
    )
    const source = withCclinkMarkdownMetadata(body, 'old.md')
    expect(collectMarkdownDestinations(source).map((item) => item.value)).toEqual([
      'old/a&b.png?v=1&k=2',
      'old/b.png',
    ])
    expect(rewriteMarkdownDestinations(source, (value) => value.replace('old/', 'new/'))).toBe(
      source.replace('old/a&amp;', 'new/a&amp;').replace('old/b.png', 'new/b.png'),
    )
  })

  it('rewrites only parsed Markdown destinations', () => {
    const source = '![diagram](Plan.assets/a.png)\n\n`Plan.assets/a.png`\n'
    expect(
      rewriteMarkdownDestinations(source, (destination) =>
        destination.replace('Plan.assets', 'Roadmap.assets'),
      ),
    ).toBe('![diagram](Roadmap.assets/a.png)\n\n`Plan.assets/a.png`\n')
  })
})
