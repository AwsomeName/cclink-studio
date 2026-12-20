#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkPackage } from './packaged-check.mjs'

assert.equal(process.platform, 'darwin')
const app = resolve(
  process.argv.slice(2).find((arg) => arg !== '--offline') ??
    'dist/mac-arm64/CCLink Studio 开源版.app',
)
const evidence = await mkdtemp(join(tmpdir(), 'cclink-tts-packaged-'))
console.log('Packaged TTS evidence:', evidence)
await checkPackage(
  join(app, 'Contents/MacOS/CCLink Studio 开源版'),
  evidence,
  process.env.CCLINK_TTS_MODEL_INSTALL,
)
console.log('PASS packaged document → native synthesis → real audio playing → ended')
