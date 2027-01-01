import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import afterPack from './after-pack.cjs'
import afterSign from './after-sign.cjs'
import { extname, join, resolve } from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { parse } from 'yaml'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const source = (file) => readFileSync(join(projectRoot, file), 'utf8')
const packageJson = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
const builderConfig = readFileSync(join(projectRoot, 'electron-builder.yml'), 'utf8')
const localPackageScript = readFileSync(join(projectRoot, 'scripts', 'package.sh'), 'utf8')
const releaseWorkflow = readFileSync(
  join(projectRoot, '.github', 'workflows', 'release-oss.yml'),
  'utf8',
)

const { rendererBuildOnlyDependencies } = afterPack

function collectSourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return collectSourceFiles(path)
    return ['.ts', '.tsx', '.js', '.mjs', '.cjs'].includes(extname(entry.name)) ? [path] : []
  })
}

test('tracked symlinks do not depend on machine-specific absolute paths', () => {
  const entries = execFileSync('git', ['ls-files', '--stage', '-z'], {
    cwd: projectRoot,
    encoding: 'utf8',
  }).split('\0')
  for (const entry of entries) {
    if (!entry.startsWith('120000 ')) continue
    const [metadata, path] = entry.split('\t')
    const blob = metadata.split(' ')[1]
    const target = execFileSync('git', ['cat-file', 'blob', blob], {
      cwd: projectRoot,
      encoding: 'utf8',
    })
    assert.ok(
      !target.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(target),
      `${path} has an absolute symlink target`,
    )
  }
})

test('packaged application uses an allowlist instead of copying the repository', () => {
  const filesBlock = builderConfig.match(/^files:\n([\s\S]*?)^asar:/m)?.[1]
  assert.ok(filesBlock, 'electron-builder files block must exist')
  assert.match(filesBlock, /^  - out\/\*\*$/m)
  assert.match(filesBlock, /^  - package\.json$/m)
  assert.deepEqual(
    parse(builderConfig).files.filter((pattern) => !pattern.startsWith('!')),
    ['out/**', 'package.json'],
  )
  assert.doesNotMatch(filesBlock, /^  - !/m)
})

test('packaging checks actual ASAR paths including unpacked modules before signing', () => {
  const frame = '/out/renderer/pptx-preview.html'
  assert.throws(() => afterPack.verifyArchive([]), /Missing offline PPTX/)
  afterPack.verifyArchive([frame, '/node_modules/highlight.js/lib/index.js', '/out/main/index.js'])
  for (const file of [
    '/out/tsconfig.node.tsbuildinfo',
    '/node_modules/replicad/dist/replicad.js.map',
    '/node_modules/test/types.d.mts',
    '\\node_modules\\echarts\\dist\\index.js',
    '/node_modules/nested/node_modules/zrender/index.js',
    '/node_modules/nested/node_modules/@codemirror/view/dist/index.js',
    '/node_modules/@aiden0z/pptx-renderer/package.json',
  ])
    assert.throws(() => afterPack.verifyArchive([frame, file]), /Unexpected build-only file/)
})

test(
  'Electron removes a complete update bundle without walking into app.asar',
  {
    skip: process.platform !== 'darwin',
  },
  async () => {
    const require = createRequire(import.meta.url)
    const asar = require('@electron/asar')
    const ts = require('typescript')
    const root = mkdtempSync(join(tmpdir(), 'studio-asar-cleanup-'))
    try {
      const candidate = join(root, 'candidate.app')
      const resources = join(candidate, 'Contents/Resources')
      const input = join(root, 'input')
      mkdirSync(resources, { recursive: true })
      mkdirSync(input)
      writeFileSync(join(input, 'index.js'), 'module.exports = 1')
      await asar.createPackage(input, join(resources, 'app.asar'))
      const script = join(root, 'cleanup.mjs')
      const body = ts.transpileModule(source('src/main/update/installation-fs.ts'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      writeFileSync(script, body + '\nawait installationFs.rm(process.argv[2], {recursive:true})')
      execFileSync(require('electron'), [script, candidate], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 15000,
      })
      assert.equal(existsSync(candidate), false)
      assert.equal(existsSync(input), true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

test('macOS packaging produces DMG only and forbids ZIP targets', () => {
  const macBlock = builderConfig.match(/^mac:\n([\s\S]*?)^  category:/m)?.[1]
  assert.ok(macBlock, 'electron-builder mac block must exist')
  assert.match(macBlock, /^    - dmg$/m)
  assert.doesNotMatch(macBlock, /^    - zip$/m)
  assert.match(localPackageScript, /--config\.mac\.target=dmg/)
  assert.doesNotMatch(localPackageScript, /for TARGET in dmg zip/)
})

test(
  'the pinned Dock plug-in is a separately signed universal bundle without Electron entitlements',
  {
    skip: process.platform !== 'darwin',
  },
  async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'studio-dock-sign-'))
    const contents = join(appOutDir, 'Studio.app/Contents')
    try {
      const name = builderConfig.match(/^    NSDockTilePlugIn: (\S+)$/m)?.[1]
      assert.equal(name, 'CCLinkStudioDockTile.plugin')
      assert.match(builderConfig, /^afterSign: scripts\/after-sign\.cjs$/m)
      const packager = {
        appInfo: { productFilename: 'Studio' },
        platformSpecificBuildOptions: { identity: '-' },
      }
      const context = { electronPlatformName: 'darwin', appOutDir, packager }
      await afterPack.packageDockTile(contents, packager)
      const appInfo = join(contents, 'Info.plist')
      execFileSync('/usr/bin/plutil', ['-create', 'xml1', appInfo])
      execFileSync('/usr/bin/plutil', ['-insert', 'NSDockTilePlugIn', '-string', name, appInfo])
      const plugin = join(contents, 'PlugIns', name)
      const plist = join(plugin, 'Contents/Info.plist')
      const read = (key) =>
        execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', plist], {
          encoding: 'utf8',
        }).trim()
      assert.equal(read('NSPrincipalClass'), 'CCLinkStudioDockTile')
      await afterSign(context)
      packager.platformSpecificBuildOptions.identity = 'Fixture (0123456789)'
      await assert.rejects(afterSign(context), /codesign/)
      packager.platformSpecificBuildOptions.identity = 'Fixture'
      await assert.rejects(afterSign(context), /Missing Developer ID team/)
    } finally {
      rmSync(appOutDir, { recursive: true, force: true })
    }
  },
)

test('desktop packages keep Claude Runtime out of the app bundle', () => {
  assert.doesNotMatch(builderConfig, /from: \.agent-runtime-staging/)
  assert.doesNotMatch(builderConfig, /to: agent-runtime/)
  assert.doesNotMatch(localPackageScript, /stage-claude-runtime\.mjs/)
  assert.match(localPackageScript, /瘦安装包不得携带 Claude Code Runtime/)
  assert.doesNotMatch(releaseWorkflow, /stage-claude-runtime\.mjs/)
  assert.match(releaseWorkflow, /test ! -e "\$app_path\/Contents\/Resources\/agent-runtime"/)
})

test('desktop packages and main/preload source never bundle or import @anthropic-ai/claude-agent-sdk (ADR 0093)', () => {
  assert.equal(packageJson.dependencies?.['@anthropic-ai/claude-agent-sdk'], undefined)
  assert.equal(packageJson.devDependencies?.['@anthropic-ai/claude-agent-sdk'], undefined)
  assert.equal(packageJson.optionalDependencies?.['@anthropic-ai/claude-agent-sdk'], undefined)
  assert.throws(
    () =>
      afterPack.verifyArchive([
        '/out/renderer/pptx-preview.html',
        '/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
      ]),
    /Forbidden proprietary SDK file/,
  )
  const runtimeSourceFiles = [
    ...collectSourceFiles(join(projectRoot, 'src', 'main')),
    ...collectSourceFiles(join(projectRoot, 'src', 'preload')),
  ].filter((file) => !file.endsWith('.test.ts') && !file.endsWith('.test.tsx'))
  const sdkImport =
    /(?:from\s+|import\s*\(|require\s*\()\s*['"]@anthropic-ai\/claude-agent-sdk(?:['"/])/
  for (const file of runtimeSourceFiles) {
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      sdkImport,
      `${file} must not import @anthropic-ai/claude-agent-sdk directly`,
    )
  }
})

test('local packaging rejects a malformed app archive before reporting success', () => {
  assert.match(localPackageScript, /app\.asar\/package\.json/)
  assert.match(localPackageScript, /JSON\.parse/)
  assert.match(localPackageScript, /打包期间可能有文件被并发改写/)
})

test('local packaging binds the packaged app to the exact current source tree', () => {
  assert.match(localPackageScript, /source-fingerprint\.mjs write "\$BUILD_PROVENANCE_PATH"/)
  assert.match(
    localPackageScript,
    /source-fingerprint\.mjs verify-file "\$BUILD_PROVENANCE_PATH" out\/build-provenance\.json/,
  )
  assert.match(localPackageScript, /app\.asar\/out\/build-provenance\.json/)
  assert.match(localPackageScript, /source-fingerprint\.mjs verify-json/)
})

test('renderer-bundled libraries are build-only dependencies', () => {
  for (const dependency of rendererBuildOnlyDependencies) {
    assert.equal(
      packageJson.dependencies?.[dependency],
      undefined,
      `${dependency} must not be copied as a production dependency`,
    )
    assert.ok(
      packageJson.devDependencies?.[dependency],
      `${dependency} must remain available to the renderer build`,
    )
  }
})

test('build-only renderer dependencies are not imported by main or preload', () => {
  const runtimeSource = [
    ...collectSourceFiles(join(projectRoot, 'src', 'main')),
    ...collectSourceFiles(join(projectRoot, 'src', 'preload')),
  ]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n')

  for (const dependency of rendererBuildOnlyDependencies) {
    const escaped = dependency.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const runtimeImport = new RegExp(
      `(?:from\\s+|import\\s*\\(|require\\s*\\()\\s*['\"]${escaped}(?:['\"/])`,
    )
    assert.doesNotMatch(
      runtimeSource,
      runtimeImport,
      `${dependency} is now used at runtime and must return to dependencies`,
    )
  }
})

test('tar extraction dependencies needed by the packaged main process stay explicit', () => {
  // electron-builder's pnpm production graph omitted these streamx children when they were only
  // transitive, causing the packaged main entry to fail before the first window was created.
  assert.equal(packageJson.dependencies?.['events-universal'], '1.0.1')
  assert.equal(packageJson.dependencies?.['text-decoder'], '1.2.7')
})

test('packaged main keeps the utility module used by pairing certificates', () => {
  // electron-builder missed this transitive dependency of selfsigned in the pnpm graph.
  // Loading the pairing service then failed before the first window or CDP port existed.
  assert.equal(packageJson.dependencies?.['@peculiar/utils'], '2.0.3')
})

test('workbench CI and original package checks need no debugging listener or discovery', () => {
  for (const name of [
    'local',
    'ui',
    'workflow',
    'restore',
    'update-recovery',
    'windows-packaged',
    'local-tts-packaged',
  ]) {
    const script = source('scripts/' + name + '-smoke.mjs')
    assert.doesNotMatch(
      script,
      /DevToolsActivePort|connectOverCDP|DevTools listening|waitForCdpPort|remote-debugging-(port|pipe)/,
      name,
    )
    assert.match(script, name.endsWith('packaged') ? /checkPackage\(/ : /createViewSmokeRuntime\(/)
  }
  const packaged =
    source('scripts/packaged-check.mjs') + source('src/main/runtime/packaged-self-check.ts')
  assert.doesNotMatch(
    packaged,
    /DevToolsActivePort|connectOverCDP|remote-debugging-(port|pipe)|smoke-view-host|startSmokeHost|process\.on\(['"]message|executeJavaScript\(/,
  )
  assert.match(source('.github/workflows/ci.yml'), /^ +- run: pnpm verify$/m)
  assert.match(packageJson.scripts['verify:mac'], /release\/verify-mac\.mjs$/)
  assert.match(packageJson.scripts.verify, /&& pnpm test:browser-on-demand$/)
  assert.match(
    packageJson.scripts['test:browser-on-demand'],
    /^vitest run --config scripts\/vite\/vitest-browser-on-demand\.config\.ts /,
  )
})

test('development checks use isolated view drivers without debugging endpoints', () => {
  const commands = [
    'smoke:local-tts',
    'smoke:cclink-agent',
    'smoke:managed-runtime-ui',
    'smoke:managed-runtime-packaged',
    'smoke:agent-reply-image',
    'smoke:cad-script-real',
    'smoke:part-tab-real',
    'smoke:scheduled-task-archive-real',
    'smoke:browser-host-slot',
    'smoke:video-project-folder',
    'smoke:altium-preview',
    'smoke:xlsx-preview',
    'smoke:media-production',
    'smoke:tab-recovery',
    'smoke:tab-conversation',
    'smoke:tab-two-rows',
    'smoke:scheduled-tasks',
    'smoke:scheduled-task-git-sharing',
    'smoke:detachable-tabs-m1',
  ]
  const portDriver =
    /DevToolsActivePort|DevTools listening|\bconnectOverCDP\b|\/json\/version|remote-debugging-(port|pipe)|waitForCdpPort|runRestart|scripts\/(?:dev|restart)\.sh/
  for (const name of [
    'file-capabilities',
    'board-capability',
    'design-capability',
    'project-affair-compat',
  ]) {
    const [, file] = assertNodeCommand(packageJson.scripts['smoke:' + name])
    const script = source(file)
    assert.doesNotMatch(script, portDriver, name)
    assert.match(script, /makeHome\(root,/, name)
    assert.match(script, /finally \{/, name)
    assert.match(script, /await s\.launch\(/, name)
  }
  for (const name of commands) {
    const [, file] = assertNodeCommand(packageJson.scripts[name])
    const script = source(file)
    assert.doesNotMatch(script, portDriver, name)
    assert.match(
      script,
      name === 'smoke:managed-runtime-packaged'
        ? /runCopy\(replacementSourceApp, 'app-b'\)/
        : /createDevelopmentSmoke\(import.meta.url/,
      name,
    )
    assert.match(
      script,
      name === 'smoke:managed-runtime-packaged' ? /finally \{/ : /\.launch\(/,
      name,
    )
  }
  for (const file of ['smoke-view-driver.mjs', 'managed-runtime-fixture.mjs']) {
    assert.doesNotMatch(source('scripts/' + file), portDriver)
  }
  const fixture = source('scripts/managed-runtime-fixture.mjs')
  assert.match(fixture, /new PlaywrightViewConnection/)
  assert.doesNotMatch(fixture, /process\.on\(['"]message|executeJavaScript|createServer/)
  assert.match(source('scripts/smoke-view-host.cjs'), /!app\.isPackaged/)
  assert.match(source('scripts/smoke-view-offline.cjs'), /Non-loopback socket denied/)
  function assertNodeCommand(command) {
    const match = /^node (scripts\/[a-z0-9-]+\.mjs)$/.exec(command)
    assert(match, command)
    return match
  }
})

test('standalone checks no longer require a Studio debugging endpoint', () => {
  const standalone = [
    'scripts/agent-compaction-recovery-smoke.mjs',
    'scripts/agent-follow-up-smoke.mjs',
    'scripts/agent-message-images-smoke.mjs',
    'scripts/agent-message-queue-smoke.mjs',
    'scripts/agent-prompt-suggestions-smoke.mjs',
    'scripts/browser-agent-background-smoke.mjs',
    'scripts/browser-login-entry-smoke.mjs',
    'scripts/browser-plain-text-link-smoke.mjs',
    'scripts/conversation-command-smoke.mjs',
    'scripts/image-save-copy-real-smoke.mjs',
    'scripts/kicad-board-editor-smoke.mjs',
    'scripts/kicad-board-perf-smoke.mjs',
    'scripts/kicad-board-routing-smoke.mjs',
    'scripts/kicad-p1-smoke.mjs',
    'scripts/kicad-p2-smoke.mjs',
    'scripts/kicad-p3-smoke.mjs',
    'scripts/kicad-p4-smoke.mjs',
    'scripts/kicad-p5-smoke.mjs',
    'scripts/kicad-p6-smoke.mjs',
    'scripts/kicad-schematic-design-smoke.mjs',
    'scripts/kicad-schematic-editor-smoke.mjs',
    'scripts/mcp-credential-security-smoke.mjs',
    'scripts/remote-message-queue-smoke.mjs',
    'scripts/remote-question-smoke.mjs',
    'scripts/runtime-resources-ui-smoke.mjs',
    'scripts/tab-persistence-pin-smoke.mjs',
    'scripts/update-helper-signed-smoke.mjs',
    'scripts/update-terminal-smoke.mjs',
    'scripts/voice-input-smoke.mjs',
    'scripts/workbench-personalization-smoke.mjs',
  ]
  const forbidden =
    /\bconnectOverCDP\b|DevToolsActivePort|DevTools listening|Debugger listening on|V8_INSPECTOR_PORT|\/json\/version|remote-debugging-(?:port|pipe)|--cdp-url|runRestart|scripts\/(?:restart|dev)\.sh|(?:_?electron|chromium)\.launch\(/
  assert.equal(new Set(standalone).size, 30)
  for (const file of standalone) {
    const script = source(file)
    assert.doesNotMatch(script, forbidden, file)
    if (file.endsWith('/update-helper-signed-smoke.mjs')) {
      assert.match(script, /signed-window\.swift/)
      assert.match(source('scripts/signed-window.swift'), /AXWebArea/)
    } else if (file.endsWith('/workbench-personalization-smoke.mjs')) {
      assert.match(script, /prepareFixtureCopy\(/)
      const fixed = source('scripts/personalization-fixture.mjs')
      assert.match(fixed, /new PlaywrightViewConnection/)
      assert.doesNotMatch(fixed, /process\.on\(['"]message|executeJavaScript|createServer/)
    } else {
      assert.match(script, /createDevelopmentSmoke\(import.meta.url/, file)
      assert.match(script, /\.launch\(/, file)
    }
  }
  for (const file of [
    'packaged-fixture-copy.mjs',
    'personalization-fixture.mjs',
    'signed-window.swift',
    'smoke-background-fixture.cjs',
    'smoke-remote-queue-fixture.cjs',
    'smoke-login-fixture.cjs',
  ]) {
    assert.doesNotMatch(source('scripts/' + file), forbidden, file)
  }
  const report = execFileSync(
    process.execPath,
    ['scripts/browser-on-demand-smoke.cjs', '--inventory'],
    { cwd: projectRoot, encoding: 'utf8' },
  )
  const { driverGroups, portCommands } = JSON.parse(report.slice(report.indexOf('{')))
  assert.deepEqual(driverGroups.externalPortDriver, [])
  assert.deepEqual(driverGroups.reviewPortReferences ?? [], [])
  assert.deepEqual(portCommands, [])
})

test('non-GPL Tencent IM SDK is excluded from package dependencies and source imports', () => {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    assert.equal(
      packageJson[field]?.['@tencentcloud/chat'],
      undefined,
      `@tencentcloud/chat must not be declared in package.json ${field}`,
    )
  }
  const importOrRequire =
    /(?:from\s+|import\s*\(|require(?:\.resolve)?\s*\()\s*['"]@tencentcloud\/chat['"]/u
  for (const file of collectSourceFiles(join(projectRoot, 'src'))) {
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      importOrRequire,
      `${file} must not directly import or require @tencentcloud/chat`,
    )
  }
})
