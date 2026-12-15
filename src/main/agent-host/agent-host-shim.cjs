/* eslint-disable @typescript-eslint/no-require-imports */
'use strict'
/**
 * Preloaded (`--require`) into every process of the Studio-hosted chatcc-agent. The npm package
 * stays unmodified; only its boundary with the machine changes:
 *  - the Agent never installs or restarts itself, Studio does (npm and self-restart are answered here)
 *  - it stops when Studio goes away
 *  - Electron's "run as Node" switch reaches the Agent's own processes only, never the user's programs
 */
const childProcess = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { syncBuiltinESMExports } = require('node:module')

const UPDATE_REQUEST = 'cclink-studio:update-requested'
const RESTART_REQUEST = 'cclink-studio:restart-requested'
const STOP_TIMEOUT_MS = 20_000
const UPDATE_MESSAGE =
  '这台电脑的 Agent 由 CCLink Studio 管理。已通知 Studio 检查更新，会在空闲时自动安装。'

const isDaemon = process.argv.includes('--daemon')
const pidFile = path.join(os.homedir(), '.chatcc', 'agent.pid')
delete process.env.ELECTRON_RUN_AS_NODE

const isNpm = (file) => /^npm(\.cmd)?$/i.test(path.basename(String(file)))
const isSelf = (file) => file === process.execPath
const endsWith = (value, name) => path.basename(String(value ?? '')) === name

function tellStudio(type) {
  try {
    if (process.connected) process.send({ type })
  } catch {
    // Studio is already gone; the disconnect handler stops the Agent.
  }
}

/** Stands in for a process that Studio, not the Agent, is going to start. */
function studioOwnedChild() {
  const child = new EventEmitter()
  child.pid = process.pid
  child.unref = child.ref = () => child
  child.kill = () => false
  return child
}

function asNode(args, options) {
  return [
    args,
    { ...options, env: { ...(options?.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' } },
  ]
}

const realSpawn = childProcess.spawn
childProcess.spawn = function spawn(file, args, options) {
  const list = Array.isArray(args) ? args : []
  const settings = Array.isArray(args) ? options : args
  if (!isSelf(file)) return realSpawn.apply(this, arguments)
  if (endsWith(list[0], 'cli.js') && list[1] === 'restart') {
    tellStudio(RESTART_REQUEST)
    return studioOwnedChild()
  }
  // `chatcc pair` and `chatcc start` would detach a daemon that outlives Studio.
  if (endsWith(list[0], 'index.js') && list.includes('--daemon')) return studioOwnedChild()
  return realSpawn.call(this, file, ...asNode(['--require', __filename, ...list], settings))
}

const realSpawnSync = childProcess.spawnSync
childProcess.spawnSync = function spawnSync(file, args, options) {
  const list = Array.isArray(args) ? args : []
  if (isNpm(file) && list.some((arg) => /^chatcc-agent(@|$)/.test(String(arg)))) {
    return answerNpm(list)
  }
  if (isSelf(file)) return realSpawnSync.call(this, file, ...asNode(list, options))
  return realSpawnSync.apply(this, arguments)
}

function answerNpm(args) {
  const version = installedVersion()
  const answer = (status, stdout, error) => ({
    pid: 0,
    status,
    signal: null,
    stdout,
    stderr: '',
    output: [null, stdout, ''],
    error,
  })
  // Reporting the running version keeps the phone from offering an update Studio will do anyway.
  if (args[0] === 'view' && version && !upgradeRequested) return answer(0, `${version}\n`)
  return answer(1, '', new Error(UPDATE_MESSAGE))
}

function installedVersion() {
  try {
    const manifest = path.join(path.dirname(process.argv[1]), '..', 'package.json')
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version
  } catch {
    return ''
  }
}

// The Agent runs npm in this worker, one job at a time, and checks the version before installing.
let upgradeRequested = false
if (endsWith(process.argv[1], 'utility-worker.js')) {
  process.on('message', (message) => {
    if (message?.type !== 'job') return
    upgradeRequested = message.kind === 'npm_upgrade'
    if (upgradeRequested) tellStudio(UPDATE_REQUEST)
  })
}

const realFork = childProcess.fork
childProcess.fork = function fork() {
  const child = realFork.apply(this, arguments)
  // The worker's channel ends here, at the Agent; pass its update request on to Studio.
  child.on('message', (message) => {
    if (message?.type === UPDATE_REQUEST) tellStudio(UPDATE_REQUEST)
  })
  return child
}
syncBuiltinESMExports()

/** The Agent's own CLI uses this file to detect a running Agent and to hot-load new pairings. */
function ownPid() {
  try {
    return Number(fs.readFileSync(pidFile, 'utf8').trim()) === process.pid
  } catch {
    return false
  }
}
process.on('exit', () => {
  if (ownPid()) fs.rmSync(pidFile, { force: true })
})

if (isDaemon) {
  fs.mkdirSync(path.dirname(pidFile), { recursive: true, mode: 0o700 })
  fs.writeFileSync(pidFile, String(process.pid), { mode: 0o600 })
  process.on('disconnect', () => {
    setTimeout(() => process.exit(1), STOP_TIMEOUT_MS).unref()
    process.kill(process.pid, 'SIGTERM')
  })
}
