import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { TerminalRuntimeRef } from '../../shared/terminal'

// Keep shell parameter expansions literal in both embedded scripts.
const send = String.raw`
  local v="$2"
  v=\${v//\\/\\\\}; v=\${v//$'\e'/\\x1b}; v=\${v//$'\a'/\\x07}
  v=\${v//$'\n'/\\x0a}; v=\${v//$'\r'/\\x0d}; v=\${v//$'\t'/\\x09}
  builtin printf '\e]6973;%s;%s;%s\a' "$_cclink_nonce" "$1" "$v"
`.replaceAll('\\$', '$')

const zshenv = `
if [[ -n "\${CCLINK_STUDIO_ORIG_ZDOTDIR+x}" ]]; then
  builtin export ZDOTDIR="$CCLINK_STUDIO_ORIG_ZDOTDIR"
else
  builtin unset ZDOTDIR
fi
builtin typeset -g _cclink_nonce="$CCLINK_STUDIO_SHELL_NONCE"
builtin unset CCLINK_STUDIO_ORIG_ZDOTDIR CCLINK_STUDIO_SHELL_NONCE
[[ -r "\${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "\${ZDOTDIR:-$HOME}/.zshenv"
if [[ -o interactive && -n "$_cclink_nonce" ]]; then
  _cclink_send() {
    builtin emulate -L zsh
    ${send}
  }
  _cclink_precmd() { local s=$?; _cclink_send P "$PWD"; return $s }
  _cclink_preexec() { [[ "$1" == [[:space:]]* ]] || _cclink_send E "\${1[1,4000]}" }
  builtin typeset -ga precmd_functions preexec_functions
  precmd_functions+=(_cclink_precmd); preexec_functions+=(_cclink_preexec)
fi
`

const bashrc = `
_cclink_nonce="$CCLINK_STUDIO_SHELL_NONCE"
builtin unset CCLINK_STUDIO_SHELL_NONCE
[[ -r "$HOME/.bashrc" ]] && builtin source "$HOME/.bashrc"
_cclink_send() {
  ${send}
}
_cclink_number=
_cclink_prompt() {
  local s=$? line number command
  line=$(HISTTIMEFORMAT= builtin history 1)
  local pattern='^[[:space:]]*([0-9]+)[ *] (.*)$'
  if [[ $line =~ $pattern ]]; then
    number=\${BASH_REMATCH[1]}
    command=\${BASH_REMATCH[2]}
    if [[ -n "$_cclink_number" && "$number" != "$_cclink_number" && "$command" != [[:space:]]* ]]; then
      _cclink_send E "\${command:0:4000}"
    fi
    _cclink_number=$number
  else
    _cclink_number=0
  fi
  _cclink_send P "$PWD"
  return "$s"
}
if [[ $(builtin declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then
  PROMPT_COMMAND=(_cclink_prompt "\${PROMPT_COMMAND[@]}")
else
  PROMPT_COMMAND="_cclink_prompt\${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
`

export function integrationShell(
  runtime: TerminalRuntimeRef,
  platform = process.platform,
  env = process.env,
) {
  if (
    (platform !== 'darwin' && platform !== 'linux') ||
    runtime.location !== 'local' ||
    runtime.transport !== 'local' ||
    runtime.backend !== 'local-shell' ||
    runtime.hostId ||
    env.CCLINK_STUDIO_SHELL_INTEGRATION === '0'
  )
    return
  const name = basename(runtime.shell || env.SHELL || '/bin/zsh')
  return name === 'zsh' || name === 'bash' ? name : undefined
}

// Synchronous preparation keeps the adapter's session check and spawn atomic.
export function prepareShellIntegration(
  userData: string,
  runtime: TerminalRuntimeRef,
  env: NodeJS.ProcessEnv,
) {
  const shell = integrationShell(runtime, process.platform, env)
  if (!shell) return
  try {
    const script = shell === 'zsh' ? zshenv : bashrc
    const root = join(userData, 'shell-integration')
    const dir = join(root, createHash('sha256').update(script).digest('hex'))
    for (const path of [root, dir]) {
      mkdirSync(path, { recursive: true, mode: 0o700 })
      const info = lstatSync(path)
      if (!info.isDirectory() || !(info.mode & 0o200)) return
      if ((info.mode & 0o777) !== 0o700) chmodSync(path, 0o700)
    }
    const path = join(dir, shell === 'zsh' ? '.zshenv' : 'bashrc')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) writeFileSync(path, script, { mode: 0o600, flag: 'wx' })
    else {
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.size !== Buffer.byteLength(script) ||
        readFileSync(path, 'utf8') !== script
      )
        return
      if ((info.mode & 0o777) !== 0o600) chmodSync(path, 0o600)
    }
    const nonce = randomBytes(16).toString('hex')
    env.CCLINK_STUDIO_SHELL_NONCE = nonce
    if (shell === 'zsh') {
      if (env.ZDOTDIR !== undefined) env.CCLINK_STUDIO_ORIG_ZDOTDIR = env.ZDOTDIR
      else delete env.CCLINK_STUDIO_ORIG_ZDOTDIR
      env.ZDOTDIR = dir
    }
    return { nonce, bashRc: shell === 'bash' ? path : undefined }
  } catch {
    return undefined
  }
}
