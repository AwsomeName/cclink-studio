#!/usr/bin/env node
// Slice 0 语音输入模型探针：在本机加载一个 sherpa-onnx 识别模型，逐句识别 16 kHz 单声道 WAV，
// 记录加载耗时、单句识别耗时、10 秒音频识别耗时与常驻内存。只读模型与音频，不写仓库。
//
// 用法（建议用项目自带 Electron 的 Node 模式运行，以复现 Electron V8 的内存限制）：
//   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/asr-probe/probe.cjs \
//     --model sensevoice --models-dir <dir> --audio-dir <dir> --out <file.json>
'use strict'

const { readFileSync, writeFileSync, existsSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { createRequire } = require('node:module')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

const modelName = arg('model')
const modelsDir = arg('models-dir')
const audioDir = arg('audio-dir')
const out = arg('out')
const threads = Number(arg('threads', '2'))
if (!modelName || !modelsDir || !audioDir || !out) {
  console.error('需要 --model --models-dir --audio-dir --out')
  process.exit(2)
}

function findDir(prefix) {
  const hit = readdirSync(modelsDir).find((n) => n.startsWith(prefix))
  if (!hit) throw new Error(`模型目录不存在：${prefix}*`)
  return join(modelsDir, hit)
}

function pick(dir, candidates) {
  for (const c of candidates) if (existsSync(join(dir, c))) return join(dir, c)
  throw new Error(`${dir} 中找不到 ${candidates.join(' / ')}`)
}

const MODELS = {
  sensevoice: () => {
    const d = findDir('sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09')
    return {
      kind: 'offline',
      dir: d,
      config: {
        modelConfig: {
          senseVoice: {
            model: pick(d, ['model.int8.onnx', 'model.onnx']),
            language: 'auto',
            useInverseTextNormalization: 1,
          },
          tokens: join(d, 'tokens.txt'),
          numThreads: threads,
          provider: 'cpu',
          debug: 0,
        },
      },
    }
  },
  paraformer: () => {
    const d = findDir('sherpa-onnx-paraformer-zh-int8-2025-10-07')
    return {
      kind: 'offline',
      dir: d,
      config: {
        modelConfig: {
          paraformer: { model: pick(d, ['model.int8.onnx', 'model.onnx']) },
          tokens: join(d, 'tokens.txt'),
          numThreads: threads,
          provider: 'cpu',
          debug: 0,
        },
      },
    }
  },
  'xasr-offline': () => {
    const d = findDir('sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8')
    return {
      kind: 'offline',
      dir: d,
      config: {
        modelConfig: {
          transducer: transducerFiles(d),
          tokens: join(d, 'tokens.txt'),
          numThreads: threads,
          provider: 'cpu',
          debug: 0,
        },
        decodingMethod: 'greedy_search',
      },
    }
  },
  'xasr-stream': () => {
    const d = findDir('sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8')
    return {
      kind: 'online',
      dir: d,
      config: {
        modelConfig: {
          transducer: transducerFiles(d),
          tokens: join(d, 'tokens.txt'),
          numThreads: threads,
          provider: 'cpu',
          debug: 0,
        },
        decodingMethod: 'greedy_search',
        enableEndpoint: 0,
      },
    }
  },
}

function transducerFiles(d) {
  const files = readdirSync(d)
  const find = (part) => {
    const all = files.filter((f) => f.includes(part) && f.endsWith('.onnx'))
    return join(d, all.find((f) => f.includes('int8')) ?? all[0])
  }
  return { encoder: find('encoder'), decoder: find('decoder'), joiner: find('joiner') }
}

function readWav16k(path) {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${path} 不是 WAV`)
  let offset = 12
  let fmt = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      fmt = {
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      if (!fmt || fmt.bits !== 16 || fmt.channels !== 1 || fmt.sampleRate !== 16000) {
        throw new Error(`${path} 需要 16 kHz 单声道 16-bit PCM`)
      }
      const n = Math.floor(size / 2)
      const samples = new Float32Array(n)
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(body + i * 2) / 32768
      return samples
    }
    offset = body + size + (size % 2)
  }
  throw new Error(`${path} 缺少 data 段`)
}

function loadSherpa() {
  const sherpaRequire = createRequire(require.resolve('sherpa-onnx-node'))
  const platform = process.platform === 'win32' ? 'win' : process.platform
  sherpaRequire(`sherpa-onnx-${platform}-${process.arch}/sherpa-onnx.node`)
  return require('sherpa-onnx-node')
}

function recognizeOffline(recognizer, samples) {
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate: 16000 })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text
}

// 流式：按 100 ms 实时喂入（不等待真实时间），统计“说完之后”到最终结果的尾延迟。
function recognizeOnline(recognizer, samples) {
  const stream = recognizer.createStream()
  const chunk = 1600
  for (let i = 0; i < samples.length; i += chunk) {
    stream.acceptWaveform({ samples: samples.subarray(i, i + chunk), sampleRate: 16000 })
    while (recognizer.isReady(stream)) recognizer.decode(stream)
  }
  const tailStart = performance.now()
  stream.acceptWaveform({ samples: new Float32Array(24000), sampleRate: 16000 })
  stream.inputFinished()
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  const tailMs = performance.now() - tailStart
  return { text: recognizer.getResult(stream).text, tailMs }
}

function main() {
  const spec = MODELS[modelName]
  if (!spec) throw new Error(`未知模型 ${modelName}，可选：${Object.keys(MODELS).join(', ')}`)
  const model = spec()
  const sherpa = loadSherpa()
  const rssBefore = process.memoryUsage().rss
  const loadStart = performance.now()
  const recognizer =
    model.kind === 'offline'
      ? new sherpa.OfflineRecognizer(model.config)
      : new sherpa.OnlineRecognizer(model.config)
  const loadMs = performance.now() - loadStart
  const rssAfterLoad = process.memoryUsage().rss

  const wavs = readdirSync(audioDir)
    .filter((f) => /^s\d+\.wav$/.test(f))
    .sort()
  const items = []
  const all = []
  for (const f of wavs) {
    const samples = readWav16k(join(audioDir, f))
    all.push(samples)
    const started = performance.now()
    let text
    let tailMs
    if (model.kind === 'offline') {
      text = recognizeOffline(recognizer, samples)
      tailMs = performance.now() - started
    } else {
      ;({ text, tailMs } = recognizeOnline(recognizer, samples))
    }
    const totalMs = performance.now() - started
    items.push({
      id: f.replace('.wav', ''),
      audioSec: samples.length / 16000,
      totalMs: Math.round(totalMs),
      tailMs: Math.round(tailMs),
      text,
    })
    console.error(`${modelName} ${f} ${Math.round(tailMs)}ms ${text}`)
  }

  // 拼出约 10 秒的一段话，测 D7 的“10 秒音频识别耗时”。
  const tenSec = []
  let len = 0
  for (const s of all) {
    if (len >= 160000) break
    tenSec.push(s)
    len += s.length
  }
  const joined = new Float32Array(len)
  let pos = 0
  for (const s of tenSec) {
    joined.set(s, pos)
    pos += s.length
  }
  let tenMs
  if (model.kind === 'offline') {
    const tenStart = performance.now()
    recognizeOffline(recognizer, joined)
    tenMs = performance.now() - tenStart
  } else {
    tenMs = recognizeOnline(recognizer, joined).tailMs
  }

  const result = {
    model: modelName,
    dir: model.dir,
    kind: model.kind,
    threads,
    runtime: process.versions.electron
      ? `electron ${process.versions.electron} (node mode)`
      : `node ${process.version}`,
    arch: process.arch,
    loadMs: Math.round(loadMs),
    rssBeforeMiB: Math.round(rssBefore / 2 ** 20),
    rssAfterLoadMiB: Math.round(rssAfterLoad / 2 ** 20),
    rssPeakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    tenSecond: { audioSec: +(len / 16000).toFixed(2), latencyMs: Math.round(tenMs) },
    items,
  }
  writeFileSync(out, JSON.stringify(result, null, 2))
}

main()
