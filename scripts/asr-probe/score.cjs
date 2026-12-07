#!/usr/bin/env node
// Slice 0 打分：把 probe.cjs 的结果（以及可选的 macOS 系统听写文本）与参考句比较，输出 Markdown 表。
//
// 指标：
//   - MER（混合错误率）：中文按字、连续英文/数字按一个词（忽略英文内部空格与大小写），
//     忽略标点；阿拉伯数字先换成中文数字，避免“3 个 / 三个”被误判。
//   - 术语命中：参考句列出的英文技术词在识别结果里逐字出现（忽略大小写与空格）。
//   - 可用：MER ≤ 10% 且所有术语命中，即用户最多改一两个字就能直接发送。
//
// 用法：
//   node scripts/asr-probe/score.cjs --results a.json,b.json [--dictation dictation.txt]
// dictation.txt 每行 “s01<TAB>听写结果”。
'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

// --refs 换成其他参考集（如公开语料）；没有列术语的句子，加 --auto-terms 时把参考里的英文词都当术语。
const autoTerms = process.argv.includes('--auto-terms')
const sentences = JSON.parse(
  readFileSync(arg('refs') ?? join(__dirname, 'sentences.json'), 'utf8'),
).map((s) => ({
  ...s,
  terms: s.terms?.length ? s.terms : autoTerms ? (s.text.match(/[A-Za-z][A-Za-z']*/g) ?? []) : [],
}))
const DIGITS = '零一二三四五六七八九'

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[0-9]/g, (d) => DIGITS[Number(d)])
    .replace(/[^\p{Script=Han}a-z\s]/gu, ' ')
}

function tokens(text) {
  const out = []
  let ascii = ''
  for (const ch of normalize(text)) {
    if (/[a-z]/.test(ch)) {
      ascii += ch
    } else if (/\s/.test(ch)) {
      continue // 英文词内部空格忽略：browser manager ≡ browsermanager
    } else {
      if (ascii) {
        out.push(ascii)
        ascii = ''
      }
      out.push(ch)
    }
  }
  if (ascii) out.push(ascii)
  return out
}

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
  }
  return dp[a.length][b.length]
}

function squash(text) {
  return text.toLowerCase().replace(/\s+/g, '')
}

function score(ref, hyp) {
  const r = tokens(ref.text)
  const h = tokens(hyp ?? '')
  const errors = editDistance(r, h)
  const mer = errors / r.length
  const missed = ref.terms.filter((t) => !squash(hyp ?? '').includes(squash(t)))
  return { mer, errors, refLen: r.length, missed, usable: mer <= 0.1 && missed.length === 0 }
}

function summarize(name, hypById, meta = '') {
  let errSum = 0
  let refSum = 0
  let usable = 0
  let termTotal = 0
  let termHit = 0
  const rows = []
  for (const s of sentences) {
    const hyp = hypById[s.id]
    const r = score(s, hyp)
    errSum += r.errors
    refSum += r.refLen
    usable += r.usable ? 1 : 0
    termTotal += s.terms.length
    termHit += s.terms.length - r.missed.length
    rows.push({ id: s.id, ...r, hyp })
  }
  return {
    name,
    meta,
    mer: errSum / refSum,
    usable,
    termHit,
    termTotal,
    rows,
  }
}

const reports = []
for (const file of (arg('results') ?? '').split(',').filter(Boolean)) {
  const r = JSON.parse(readFileSync(file, 'utf8'))
  const byId = Object.fromEntries(r.items.map((i) => [i.id, i.text]))
  const tails = r.items.map((i) => i.tailMs).sort((a, b) => a - b)
  const median = tails[Math.floor(tails.length / 2)]
  reports.push(
    summarize(
      r.model,
      byId,
      `加载 ${r.loadMs} ms · 峰值内存 ${r.rssPeakMiB} MiB · 说完到出字中位 ${median} ms · ${r.tenSecond.audioSec}s 音频 ${r.tenSecond.latencyMs} ms`,
    ),
  )
}
const dictation = arg('dictation')
if (dictation) {
  const byId = {}
  for (const line of readFileSync(dictation, 'utf8').split('\n')) {
    const [id, ...rest] = line.split('\t')
    if (id && rest.length) byId[id.trim()] = rest.join('\t').trim()
  }
  reports.push(summarize(arg('dictation-label') ?? 'macOS 系统听写', byId))
}

const pct = (x) => `${(x * 100).toFixed(1)}%`
console.log('| 方案 | 可用句数 | MER（总） | 术语命中 | 性能 |')
console.log('| --- | ---: | ---: | ---: | --- |')
for (const r of reports) {
  console.log(
    `| ${r.name} | ${r.usable}/${sentences.length} | ${pct(r.mer)} | ${r.termHit}/${r.termTotal} | ${r.meta} |`,
  )
}
console.log('')
if (!process.argv.includes('--no-detail'))
  for (const r of reports) {
    console.log(`### ${r.name}\n`)
    console.log('| 句 | MER | 漏/错术语 | 识别结果 |')
    console.log('| --- | ---: | --- | --- |')
    for (const row of r.rows) {
      console.log(
        `| ${row.id}${row.usable ? '' : ' ✗'} | ${pct(row.mer)} | ${row.missed.join('、')} | ${(row.hyp ?? '（缺）').replace(/\|/g, '\\|')} |`,
      )
    }
    console.log('')
  }
