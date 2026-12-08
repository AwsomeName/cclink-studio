import workletUrl from './pcm-capture-worklet.js?url'

export interface MicCapture {
  /** 立即停止所有音轨并关闭 AudioContext（系统麦克风指示灯随之熄灭）。 */
  stop(): void
}

export interface MicCaptureHandlers {
  /** 约每 100 ms 一块 16 kHz 单声道 16-bit 小端 PCM。 */
  onChunk(pcm: Uint8Array): void
  /** 0–1 的电平，用于录音条的音量跳动。 */
  onLevel(level: number): void
}

export class MicCaptureError extends Error {
  constructor(
    readonly kind: 'denied' | 'no-device' | 'busy' | 'failed',
    message: string,
  ) {
    super(message)
  }
}

export function floatToPcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(i * 2, Math.round(value < 0 ? value * 32768 : value * 32767), true)
  }
  return bytes
}

export function describeCaptureError(error: unknown): MicCaptureError {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return new MicCaptureError(
      'denied',
      '未获得麦克风权限，无法开始语音输入。请在系统设置中允许 CCLink Studio 使用麦克风。',
    )
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return new MicCaptureError('no-device', '未检测到可用麦克风，请连接输入设备后重试。')
  if (name === 'NotReadableError' || name === 'AbortError')
    return new MicCaptureError(
      'busy',
      '无法打开当前麦克风（可能正被其他应用占用，或蓝牙设备未就绪）。',
    )
  return new MicCaptureError('failed', '麦克风启动失败，请重试。')
}

const AUDIO_PROCESSING = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
} as const

/**
 * 打开麦克风。指定了设备但它已不在（拔掉、换了蓝牙）时退回系统默认，并通过
 * `fellBack` 告诉调用方，免得用户以为在用外接麦其实在用内置麦。
 */
export async function openMicStream(
  deviceId: string,
): Promise<{ stream: MediaStream; fellBack: boolean }> {
  if (deviceId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...AUDIO_PROCESSING, deviceId: { exact: deviceId } },
        video: false,
      })
      return { stream, fellBack: false }
    } catch (error) {
      const name = error instanceof DOMException ? error.name : ''
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError')
        throw describeCaptureError(error)
    }
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: AUDIO_PROCESSING,
      video: false,
    })
    return { stream, fellBack: Boolean(deviceId) }
  } catch (error) {
    throw describeCaptureError(error)
  }
}

export async function startMicCapture(
  handlers: MicCaptureHandlers,
  options: { deviceId?: string } = {},
): Promise<MicCapture & { fellBack: boolean }> {
  const { stream, fellBack } = await openMicStream(options.deviceId ?? '')
  let context: AudioContext | null = null
  const stop = (): void => {
    for (const track of stream.getTracks()) track.stop()
    void context?.close().catch(() => undefined)
    context = null
  }
  try {
    context = new AudioContext({ sampleRate: 16_000 })
    await context.audioWorklet.addModule(workletUrl)
    const source = context.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(context, 'cclink-pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
    })
    node.port.onmessage = (event: MessageEvent<{ samples: Float32Array; rms: number }>) => {
      handlers.onLevel(Math.min(1, event.data.rms * 8))
      handlers.onChunk(floatToPcm16(event.data.samples))
    }
    source.connect(node)
    if (context.state === 'suspended') await context.resume()
  } catch {
    stop()
    throw new MicCaptureError('failed', '麦克风音频处理启动失败，请重试。')
  }
  return { stop, fellBack }
}
