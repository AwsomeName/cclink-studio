import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

if (process.platform === 'darwin') {
  mkdirSync('out/update-helper', { recursive: true })
  execFileSync(
    '/usr/bin/clang',
    [
      '-arch',
      'arm64',
      '-mmacosx-version-min=13.0',
      '-fobjc-arc',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-framework',
      'Foundation',
      '-framework',
      'Security',
      'src/main/update/native/install-helper.m',
      '-o',
      'out/update-helper/cclink-update-helper',
    ],
    { stdio: 'inherit' },
  )
  // File helper for the downloaded CCLink Agent: Studio never runs npm install scripts (ADR 0059).
  mkdirSync('out/agent-host', { recursive: true })
  execFileSync(
    '/usr/bin/clang',
    [
      ...['-arch', 'arm64', '-mmacosx-version-min=13.0', '-std=c11', '-O2'],
      ...['-Wall', '-Wextra', '-Werror'],
      'src/main/agent-host/native/chatcc-file-atomic.c',
      '-o',
      'out/agent-host/chatcc-file-atomic',
    ],
    { stdio: 'inherit' },
  )
}
