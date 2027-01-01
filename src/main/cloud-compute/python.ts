import { constants } from 'node:fs'
import { access, open, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
async function checkDirectory(path: string) {
  const parent = await stat(path)
  if (
    !parent.isDirectory() ||
    parent.mode & 0o022 ||
    (parent.uid !== 0 && parent.uid !== process.getuid?.())
  )
    throw Error()
}
async function executableFile(path: string) {
  const info = await stat(path)
  if (!info.isFile() || info.mode & 0o022 || (info.uid !== process.getuid?.() && info.uid !== 0))
    throw Error()
  await access(path, constants.X_OK)
  return info
}

// Never evaluate a shell command or run the entry script. Only accept a known
// console script and the Python interpreter of the same installation.
export async function computeInterpreter(path: string, name: 'modal' | 'kaggle', invalid: Error) {
  try {
    if (
      !isAbsolute(path) ||
      normalize(path) !== path ||
      /[\x00-\x1f]/.test(path) ||
      basename(path) !== name
    )
      throw Error()
    const executable = await realpath(path)
    if (basename(executable) !== name || (await executableFile(executable)).size > 65536)
      throw Error()
    await checkDirectory(dirname(executable))
    const entry = await readFile(executable, 'utf8')
    const python = /^#!(\/[^\x00-\x1f]+\/python(?:\d+(?:\.\d+)*)?)$/.exec(
      entry.split('\n', 1)[0],
    )?.[1]
    if (
      !python ||
      normalize(python) !== python ||
      !(
        name === 'modal'
          ? /^from modal\.__main__ import main\s*$/m
          : /^from kaggle\.cli import main\s*$/m
      ).test(entry) ||
      (await realpath(dirname(python))) !== dirname(executable) ||
      !/^python(?:\d+(?:\.\d+)*)?$/i.test(basename(await realpath(python)))
    )
      throw Error()
    const resolved = await realpath(python)
    await checkDirectory(dirname(resolved))
    const file = await executableFile(resolved)
    // Reject unrelated native programs renamed to python. This is a format
    // check, not a trust guarantee for a user-installed interpreter or SDK.
    const binary = await open(resolved, 'r')
    try {
      const bytes = Buffer.alloc(Math.min(file.size, 1024 * 1024))
      const { bytesRead } = await binary.read(bytes, 0, bytes.length, 0)
      const header = bytes.subarray(0, 4)
      if (bytesRead < 4096) throw Error()
      if (
        resolved !== '/usr/bin/python3' &&
        !bytes.includes('Py_BytesMain') &&
        !bytes.includes('Py_Main') &&
        !bytes.includes('Py_Initialize')
      )
        throw Error()
      if (
        !['cffaedfe', 'feedfacf', 'cafebabe', 'cafebabf', '7f454c46'].includes(
          header.toString('hex'),
        )
      )
        throw Error()
    } finally {
      await binary.close()
    }
    return { executable, python: join(dirname(executable), basename(python)) } // Preserve the venv.
  } catch {
    throw invalid
  }
}

export function computeEnvironment() {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'HOME',
    'PATH',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'SSL_CERT_FILE',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'no_proxy',
    'GRPC_PROXY',
    'grpc_proxy',
  ])
    if (process.env[key]) env[key] = process.env[key]
  return env
}
