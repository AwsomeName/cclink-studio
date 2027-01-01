/* eslint-disable @typescript-eslint/no-require-imports -- Temporary Electron test app. */
const { app } = require('electron')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch(
  'host-resolver-rules',
  'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
)
app.on('session-created', (session) =>
  session.webRequest.onBeforeRequest(({ url }, done) => {
    const target = new URL(url)
    done({
      cancel:
        /^(https?|wss?):$/.test(target.protocol) &&
        !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname),
    })
  }),
)
require('electron').shell.openExternal = async () => {
  throw new Error('External launch disabled in smoke')
}
const net = require('node:net')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof options === 'object' ? options.host : args[1]
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    process.nextTick(() => this.destroy(new Error('Non-loopback socket denied in smoke')))
    return this
  }
  return connect.apply(this, args)
}
const cp = require('node:child_process')
// Advance the private generation on each file copy. Never invoke osascript or
// expose the user's Finder contents. Paste must present the matching generation.
let fileRevision = 1
function offlinePasteboard(argv) {
  if (
    process.env.CCLINK_SMOKE_FILE_CLIPBOARD !== '1' ||
    !Array.isArray(argv) ||
    argv[0] !== '-l' ||
    argv[1] !== 'JavaScript' ||
    argv[2] !== '-e'
  )
    return
  const script = argv[3]
  if (argv.length === 5) {
    const path = require('node:path')
    if (
      typeof script === 'string' &&
      script.includes('const board = $.NSPasteboard.generalPasteboard') &&
      script.includes('board.writeObjects($([$.NSURL.fileURLWithPath(argv[0])]))') &&
      script.includes('return Number(board.changeCount)') &&
      typeof argv[4] === 'string' &&
      path.resolve(argv[4]).startsWith(process.env.CCLINK_SMOKE_HOME + path.sep)
    )
      return String(++fileRevision) + '\n'
    return
  }
  if (argv.length !== 4) return
  if (script === "ObjC.import('AppKit'); Number($.NSPasteboard.generalPasteboard.changeCount)")
    return String(fileRevision) + '\n'
  if (
    typeof script === 'string' &&
    script.includes('const board = $.NSPasteboard.generalPasteboard') &&
    script.includes('const items = board.pasteboardItems') &&
    script.trimEnd().endsWith('JSON.stringify({revision,urls})')
  )
    return JSON.stringify({ revision: fileRevision, urls: [] })
}

for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = cp[key]
  function check(file, args) {
    const kicad =
      process.env.CCLINK_SMOKE_KICAD === '1' &&
      key === 'execFile' &&
      [
        '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
        require('node:path').join(
          process.env.HOME,
          'Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
        ),
        '/opt/homebrew/bin/kicad-cli',
        '/usr/local/bin/kicad-cli',
        '/usr/bin/kicad-cli',
      ].includes(file)
    const alias =
      process.env.CCLINK_SMOKE_ALIAS === '1' &&
      key === 'execFile' &&
      (file === '/usr/bin/xattr' ||
        (file === '/usr/bin/osascript' && args[0]?.[1] === 'JavaScript'))
    // Only the application's two fixed protected-folder probes, on this temporary Desktop.
    const folderProbe =
      process.env.CCLINK_SMOKE_ALIAS === '1' &&
      key === 'spawn' &&
      file === '/bin/sh' &&
      args[0]?.length === 4 &&
      args[0][0] === '-c' &&
      args[0][2] === 'sh' &&
      args[0][3] === require('node:path').join(process.env.HOME, 'Desktop') &&
      [
        '/bin/ls "$1" >/dev/null',
        '/bin/ls "$1" >/dev/null && { [ -w "$1" ] || { echo "Permission denied" >&2; exit 1; }; }',
      ].includes(args[0][1])
    // P6 has already pinned the archive and Studio verifies the extracted executable.
    // Keep the production network-denying sandbox and its exact local input/output pair.
    const routeDir = args[1]?.cwd
    const path = require('node:path')
    const engine = process.env.CCLINK_STUDIO_TEST_FREEROUTING
    const routing =
      process.env.CCLINK_SMOKE_KICAD === '1' &&
      engine &&
      key === 'spawn' &&
      file === '/usr/bin/sandbox-exec' &&
      typeof routeDir === 'string' &&
      path.dirname(routeDir) === process.env.HOME &&
      /^cclink-freerouting-[a-zA-Z0-9]{6}$/.test(path.basename(routeDir)) &&
      path.dirname(path.dirname(engine)) === process.env.HOME &&
      path.basename(engine) === 'freerouting-cli' &&
      JSON.stringify(args[0]) ===
        JSON.stringify([
          '-p',
          '(version 1)(allow default)(deny network*)',
          engine,
          '--user_data_path=' + routeDir,
          '--usage_and_diagnostic_data.disable_analytics=true',
          '--router.max_threads=1',
          '-de',
          path.join(routeDir, 'board.dsn'),
          '-do',
          path.join(routeDir, 'board.ses'),
        ])
    // The real macOS file opener checks SF_DATALESS before sampling a local document.
    const localFileFlags =
      key === 'execFile' &&
      file === '/usr/bin/stat' &&
      args[0]?.length === 3 &&
      args[0][0] === '-f' &&
      args[0][1] === '%f' &&
      typeof args[0][2] === 'string' &&
      path.resolve(args[0][2]).startsWith(process.env.HOME + path.sep)
    const terminal =
      process.env.CCLINK_SMOKE_TERMINAL === '1' &&
      key === 'execFile' &&
      file === '/bin/ps' &&
      args[0]?.length === 2 &&
      args[0][0] === '-axwwo' &&
      args[0][1] === 'pid=,ppid=,pgid=,tpgid=,command='
    if (
      !routing &&
      !folderProbe &&
      !localFileFlags &&
      !terminal &&
      !alias &&
      !kicad &&
      !/^(?:\/usr\/bin\/)?git$/.test(file)
    )
      throw new Error('CLI disabled in smoke')
  }
  cp[key] = function (file, ...args) {
    check(file, args)
    return original.call(this, file, ...args)
  }
  // Preserve execFile's {stdout, stderr} contract without bypassing the same allowlist.
  const custom = require('node:util').promisify.custom
  if (original[custom])
    cp[key][custom] = async function (file, ...args) {
      if (key === 'execFile' && file === '/usr/bin/osascript') {
        const stdout = offlinePasteboard(args[0])
        if (stdout !== undefined) return { stdout, stderr: '' }
      }
      check(file, args)
      return original[custom].call(this, file, ...args)
    }
}
require('node:module').syncBuiltinESMExports()
