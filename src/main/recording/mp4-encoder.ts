import { execFile, spawn } from 'node:child_process'
import { delimiter, join, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { Size } from 'electron'
import { recordingFps } from '../../shared/recording'
import { studioFfmpegPath } from '../external-tools/user-app-catalog'

const execute = promisify(execFile)

/** No subtitle dependency for silent recording. Never resolve an executable relative to a project. */
export async function findEncoder(userData: string, signal: AbortSignal): Promise<string | null> {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const paths = [
    studioFfmpegPath(userData),
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .map((dir) => join(dir, name)),
  ]
  for (const path of new Set(paths)) {
    if (signal.aborted) return null
    try {
      const { stdout } = await execute(path, ['-hide_banner', '-encoders'], {
        signal,
        timeout: 3000,
        windowsHide: true,
      })
      if (/\blibx264\s/.test(stdout)) return path
    } catch {
      /* continue to the next installed encoder */
    }
  }
  return null
}

/** Feed only sampled frames. Fragmented MP4 keeps completed keyframe groups recoverable on failure. */
export function createEncoder(path: string, size: Size, fd: number, speed: number) {
  const child = spawn(
    path,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgra',
      '-s',
      size.width + 'x' + size.height,
      '-framerate',
      String(recordingFps),
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-threads',
      '4',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-g',
      String(Math.min(recordingFps, Math.ceil((10 * recordingFps) / speed))),
      '-movflags',
      '+frag_keyframe+empty_moov+default_base_moof',
      '-flush_packets',
      '1',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { stdio: ['pipe', fd, 'ignore'], windowsHide: true },
  )
  const input = child.stdin!
  let failed = false
  const closed = new Promise<boolean>((resolve) => {
    child.once('error', () => {
      failed = true
      resolve(false)
    })
    input.on('error', () => {
      failed = true
    })
    child.once('close', (code) => {
      failed ||= code !== 0
      resolve(!failed)
    })
  })
  return {
    async write(frame: Buffer) {
      if (failed || input.destroyed) throw new Error('编码已中断')
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
      try {
        await new Promise<void>((resolve, reject) =>
          input.write(frame, (error) => (error ? reject(error) : resolve())),
        )
      } finally {
        clearTimeout(timeout)
      }
    },
    async finish() {
      input.end()
      const timeout = setTimeout(() => child.kill('SIGKILL'), 8000)
      try {
        if (!(await closed)) throw new Error('编码失败')
      } finally {
        clearTimeout(timeout)
      }
    },
    async abort() {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
      await closed
    },
    async verify(file: string) {
      const { stdout } = await execute(
        path,
        [
          '-nostdin',
          '-v',
          'error',
          '-xerror',
          '-f',
          'mov',
          '-i',
          file,
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-f',
          'framemd5',
          'pipe:1',
        ],
        { timeout: 8000, windowsHide: true },
      )
      if (!/^0,\s/m.test(stdout)) throw new Error('未能解码录屏')
    },
  }
}
