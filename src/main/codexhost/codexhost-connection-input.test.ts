import { describe, expect, it } from 'vitest'
import { maskCodexHostToken, parseCodexHostConnection } from './codexhost-connection-input'

const TOKEN = 'Ab3_' + 'x'.repeat(36) + 'a1b2'
const paste = (text: string) => parseCodexHostConnection({ kind: 'paste', text })

describe('parseCodexHostConnection', () => {
  it('识别“复制登录链接”给出的局域网、中转和 Tailscale 链接', () => {
    expect(paste(`http://192.168.1.20:4400/#token=${TOKEN}`)).toEqual({
      ok: true,
      origin: 'http://192.168.1.20:4400',
      originKind: 'lan',
      token: TOKEN,
      fromPairJson: false,
      sourceFormat: 'hash-link',
    })
    expect(paste(`  https://study.r.chost.dev/#token=${TOKEN}\n`)).toMatchObject({
      ok: true,
      origin: 'https://study.r.chost.dev',
      originKind: 'https',
    })
    expect(paste(`http://100.101.1.2:4400#token=${TOKEN}`)).toMatchObject({
      ok: true,
      originKind: 'tailscale',
    })
  })

  it('识别 web pair --json 的整行输出', () => {
    expect(paste(JSON.stringify({ url: 'http://192.168.1.20:4400/', token: TOKEN }))).toMatchObject(
      { ok: true, origin: 'http://192.168.1.20:4400', token: TOKEN, fromPairJson: true },
    )
    expect(
      paste(
        JSON.stringify({ url: `http://192.168.1.20:4400/#token=${'y'.repeat(40)}`, token: TOKEN }),
      ),
    ).toMatchObject({ ok: false, issue: 'pair-json-mismatch' })
  })

  it('本机链接（?token= 或回环地址）直接拦下，不当作跨机链接', () => {
    expect(paste(`http://127.0.0.1:4400/?token=${TOKEN}`)).toMatchObject({
      ok: false,
      issue: 'local-link',
      host: '127.0.0.1:4400',
    })
    expect(paste(`http://localhost:4400/#token=${TOKEN}`)).toMatchObject({ issue: 'local-link' })
    expect(paste(`http://192.168.1.20:4400/?token=${TOKEN}`)).toMatchObject({
      issue: 'local-link',
    })
  })

  it('只有地址时给出可预填的地址；令牌截断或打码时说明原因', () => {
    expect(paste('http://192.168.1.20:4400/')).toMatchObject({
      ok: false,
      issue: 'missing-token',
      prefillOrigin: 'http://192.168.1.20:4400',
    })
    expect(paste('http://192.168.1.20:4400/#token=abc')).toMatchObject({
      issue: 'token-incomplete',
    })
    expect(paste('http://192.168.1.20:4400/#token=••••a1b2xxxxxxxxxxxxxx')).toMatchObject({
      issue: 'token-incomplete',
    })
  })

  it('公网明文、chc_ 令牌、裸令牌、普通文字都有各自的提示', () => {
    expect(paste(`http://example.com:4400/#token=${TOKEN}`)).toMatchObject({
      issue: 'public-http',
    })
    expect(paste(`chc_${TOKEN}`)).toMatchObject({ issue: 'client-token' })
    expect(paste(TOKEN)).toMatchObject({ issue: 'bare-token' })
    expect(paste('今天天气不错')).toMatchObject({ issue: 'not-a-link' })
    expect(paste('')).toMatchObject({ issue: 'empty' })
    expect(paste(`http://192.168.1.20:4400/app#token=${TOKEN}`)).toMatchObject({
      issue: 'invalid-address',
    })
  })

  it('终端折行的链接（每行无空格）会被拼回来', () => {
    const link = `http://192.168.1.20:4400/#token=${TOKEN}`
    expect(paste(`${link.slice(0, 30)}\n${link.slice(30)}`)).toMatchObject({ ok: true })
  })

  it('手动填写走同一套规则，本机地址引导到一键接入', () => {
    expect(
      parseCodexHostConnection({
        kind: 'manual',
        origin: 'http://192.168.1.20:4400',
        token: TOKEN,
      }),
    ).toMatchObject({ ok: true, originKind: 'lan' })
    expect(
      parseCodexHostConnection({ kind: 'manual', origin: 'http://127.0.0.1:4400', token: TOKEN }),
    ).toMatchObject({ issue: 'local-link' })
  })

  it('问题结果和脱敏摘要里都没有令牌', () => {
    expect(JSON.stringify(paste(`http://127.0.0.1:4400/?token=${TOKEN}`))).not.toContain(TOKEN)
    expect(JSON.stringify(paste(`http://example.com/#token=${TOKEN}`))).not.toContain(TOKEN)
    expect(maskCodexHostToken(TOKEN)).toBe('••••a1b2')
  })
})

it('recognizes terminal blocks, ignores loopback startup logs and refuses conflicting credentials', () => {
  const origin = 'http://192.168.1.20:4400'
  const lines = `URL: ${origin}\nToken: ${TOKEN}`
  expect(paste(`Started http://localhost/?token=local\n${lines}`)).toMatchObject({
    ok: true,
    sourceFormat: 'url-token-lines',
    token: TOKEN,
  })
  for (const extra of [
    'URL: https://other.example',
    'Token: different',
    `${origin}/#token=other`,
  ]) {
    const result = paste(lines + '\n' + extra)
    expect(result).toMatchObject({ issue: 'ambiguous-input' })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  }
  for (const [text, issue] of [
    ['{"name":"demo"}', 'unrelated-json'],
    ['{"token":"short"}', 'pair-json-incomplete'],
    ['codexhost web pair --lan', 'command-text'],
    ['zsh: command not found: codexhost', 'terminal-error'],
  ]) {
    expect(paste(text)).toMatchObject({
      issue,
      detectedLabel: expect.any(String),
      maskedEcho: expect.any(String),
    })
  }
})

it('only returns recognized fields when the clipboard does not contain pairing information', () => {
  for (const text of [
    '{"authorization":"private.word","notes":"private phrase"}',
    'private phrase copied from a different app',
    'URL: http://192.168.1.20:4400\nToken: private.word\nToken: something-else',
  ]) {
    const result = paste(text)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.maskedEcho).toBe(result.detectedLabel)
      expect(JSON.stringify(result)).not.toContain('private')
    }
  }
})
