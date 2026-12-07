#!/usr/bin/env node
// Slice 0 真人对照：逐句录音（给本地模型用），并在同一轮里用 macOS 系统听写说同一句（对照组）。
// 录音只存到 --out 指定的本机目录，不进仓库、不上传。
//
// 用法：
//   node scripts/asr-probe/record.mjs --out ~/cclink-asr-probe/human [--device :0] [--from s01]
// 第一次运行时，macOS 会请求“终端”使用麦克风，需要允许。
// 查看麦克风编号：ffmpeg -f avfoundation -list_devices true -i ""
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, appendFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { homedir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv
const arg = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d)
const out = arg('out', join(homedir(), 'cclink-asr-probe', 'human')).replace(/^~/, homedir())
const device = arg('device', ':0')
const from = arg('from', 's01')
mkdirSync(out, { recursive: true })
const dictationFile = join(out, 'dictation.txt')

const sentences = JSON.parse(readFileSync(join(here, 'sentences.json'), 'utf8')).filter(
  (s) => s.id >= from,
)
const rl = createInterface({ input: process.stdin, output: process.stdout })

console.log(`录音目录：${out}`)
console.log(
  '每句两步：① 回车开始录音，照读，回车结束；② 连按两下 Fn 用系统听写说同一句，听写完回车。',
)
console.log('请按平时给 Agent 说话的语速和口音读，不必刻意字正腔圆。输入 q 退出。\n')

for (const s of sentences) {
  console.log(`\n[${s.id}] ${s.text}`)
  const go = await rl.question('  ① 回车开始录音 > ')
  if (go.trim() === 'q') break
  const wav = join(out, `${s.id}.wav`)
  const ff = spawn(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'avfoundation',
      '-i',
      device,
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      wav,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  )
  await rl.question('  ● 录音中……说完回车结束 > ')
  ff.stdin.write('q')
  await new Promise((r) => ff.on('close', r))
  console.log(existsSync(wav) ? `  已保存 ${wav}` : '  录音失败，请检查麦克风权限或 --device')

  const dictated = await rl.question('  ② 连按两下 Fn 听写同一句，完成后回车 > ')
  appendFileSync(dictationFile, `${s.id}\t${dictated.trim()}\n`)
}
rl.close()
console.log(`\n完成。听写结果：${dictationFile}`)
