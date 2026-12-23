// Only accept complete, known Node launchers. An isolated exec line says nothing
// about how the script sets its base directory or whether it reaches that line.
export function shimTargets(script: string, windows: boolean) {
  const lines = script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  let index = 0
  const targets: string[] = []
  let localNode: 'node' | 'node.exe' | null = windows ? 'node.exe' : null
  function take(...patterns: (string | RegExp)[]) {
    for (const pattern of patterns) {
      const line = lines[index++]
      if (line === undefined) throw Error('Incomplete Wrangler launcher')
      if (typeof pattern === 'string') {
        if (line !== pattern) throw Error('Unexpected Wrangler launcher instruction')
      } else {
        const match = pattern.exec(line)
        if (!match) throw Error('Unexpected Wrangler launcher syntax')
        if (match[1]) targets.push(match[1])
      }
    }
  }

  if (!windows) {
    if (!script.startsWith('#!/bin/sh\n') || script.includes('\r')) throw Error()
    take('#!/bin/sh')
    if (lines[index] === 'basedir=$(dirname "$0")') take('basedir=$(dirname "$0")')
    else take('basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")')
    if (lines[index] === 'case `uname` in') {
      take(
        'case `uname` in',
        '*CYGWIN*|*MINGW*|*MSYS*)',
        'if command -v cygpath > /dev/null 2>&1; then',
        'basedir=`cygpath -w "$basedir"`',
        'fi',
        ';;',
        'esac',
      )
    }
    if (lines[index] === 'if [ -z "$NODE_PATH" ]; then') {
      take(
        'if [ -z "$NODE_PATH" ]; then',
        /^export NODE_PATH="[^"$\x60\\]+"$/,
        'else',
        /^export NODE_PATH="[^"$\x60\\]+:\$NODE_PATH"$/,
        'fi',
      )
    }
    const node = /^exec[ \t]+node[ \t]+"\$basedir\/([^"$\x60\\]+)"[ \t]+"\$@"$/
    if (lines[index] === 'if [ -x "$basedir/node" ]; then') {
      localNode = 'node'
      take(
        'if [ -x "$basedir/node" ]; then',
        /^exec[ \t]+"\$basedir\/node"[ \t]+"\$basedir\/([^"$\x60\\]+)"[ \t]+"\$@"$/,
        'else',
        node,
        'fi',
      )
    } else take(node)
    if (lines[index]?.startsWith('# cmd-shim-target=')) index++
  } else if (lines[index] === '@SETLOCAL') {
    take('@SETLOCAL')
    if (lines[index] === '@IF NOT DEFINED NODE_PATH (') {
      take(
        '@IF NOT DEFINED NODE_PATH (',
        /^@SET "NODE_PATH=[^"%]+"$/,
        ') ELSE (',
        /^@SET "NODE_PATH=[^"%]+;%NODE_PATH%"$/,
        ')',
      )
    }
    take(
      '@IF EXIST "%~dp0\\node.exe" (',
      /^"%~dp0\\node\.exe"\s+"%~dp0\\([^"%]+)"\s+%\*$/,
      ') ELSE (',
      '@SET PATHEXT=%PATHEXT:;.JS;=;%',
      /^node\s+"%~dp0\\([^"%]+)"\s+%\*$/,
      ')',
    )
  } else {
    take(
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      'SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      'SET "_prog=node"',
      'SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%"\s+"%dp0%\\([^"%]+)"\s+%\*$/,
    )
  }
  if (index !== lines.length || !targets.length) throw Error('Unexpected Wrangler launcher')
  return { targets, localNode }
}
