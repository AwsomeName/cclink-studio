/* eslint-disable @typescript-eslint/no-require-imports -- Electron utilityProcess loads this standalone CommonJS entry. */
'use strict'

// 语音输入识别进程（utilityProcess）。接收 16 kHz 单声道 16-bit PCM，按停顿切句，
// 用 X-ASR 离线模型逐句识别后回传文本。音频只在内存中处理，不落盘、不打印。
const { join } = require('node:path')
const { createRequire } = require('node:module')
const { createSegmenter } = require('./asr-segmenter.cjs')

const root = process.argv[2]
const port = process.parentPort
let recognizer = null
let stage = 'loading-native'
let session = null
let segmenter = null
const queue = []

function send(message) {
  port.postMessage(message)
}

function recognize(samples) {
  const stream = recognizer.createStream()
  // 尾部补 0.3 秒静音，避免句末最后一个字被截掉。
  const padded = new Float32Array(samples.length + 4800)
  padded.set(samples)
  stream.acceptWaveform({ samples: padded, sampleRate: 16000 })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text
}

function emit(sessionId, samples) {
  const started = performance.now()
  try {
    const text = recognize(samples)
    send({
      type: 'segment',
      session: sessionId,
      text,
      audioMs: Math.round((samples.length / 16000) * 1000),
      decodeMs: Math.round(performance.now() - started),
    })
  } catch {
    send({ type: 'error', session: sessionId, code: 'RECOGNITION_FAILED' })
  }
}

function handle(message) {
  if (message.type === 'reset') {
    session = message.session ?? null
    segmenter = session ? createSegmenter() : null
    return
  }
  if (!session || message.session !== session || !segmenter) return
  if (message.type === 'audio') {
    const bytes = message.pcm
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const samples = new Float32Array(bytes.byteLength / 2)
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
    for (const segment of segmenter.push(samples)) emit(session, segment)
  } else if (message.type === 'flush') {
    const rest = segmenter.flush()
    if (rest) emit(session, rest)
    send({ type: 'flushed', session })
    session = null
    segmenter = null
  }
}

port.on('message', (event) => {
  const message = event.data
  if (!message || typeof message.type !== 'string') return
  if (!recognizer) {
    // 模型加载期间先缓存，用户开口前几个字不能丢。
    if (queue.length < 4000) queue.push(message)
    return
  }
  handle(message)
})

try {
  const started = performance.now()
  send({ type: 'stage', stage })
  // 显式加载平台 addon：sherpa 自带的加载器会吞掉真实错误。
  const sherpaRequire = createRequire(require.resolve('sherpa-onnx-node'))
  const platform = process.platform === 'win32' ? 'win' : process.platform
  sherpaRequire(`sherpa-onnx-${platform}-${process.arch}/sherpa-onnx.node`)
  const { OfflineRecognizer } = require('sherpa-onnx-node')
  stage = 'loading-model'
  send({ type: 'stage', stage })
  recognizer = new OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(root, 'encoder.int8.onnx'),
        decoder: join(root, 'decoder.onnx'),
        joiner: join(root, 'joiner.int8.onnx'),
      },
      tokens: join(root, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
  })
  stage = 'ready'
  send({ type: 'ready', loadMs: Math.round(performance.now() - started) })
  for (const message of queue.splice(0)) handle(message)
} catch (error) {
  const code =
    stage === 'loading-native'
      ? error?.code === 'MODULE_NOT_FOUND'
        ? 'NATIVE_MODULE_MISSING'
        : 'NATIVE_MODULE_LOAD_FAILED'
      : 'MODEL_LOAD_FAILED'
  send({ type: 'error', code })
}
