import { useEffect, useState } from 'react'
import type { DesignResult } from '@shared/cad/speaker-fit'
import type { DesignDocument } from '@shared/cad/product-design/design-document'
import { nextVersion } from '@shared/cad/product-design/design-data'
import { designConversation } from './design-navigation'
import { useAgentStore } from '../../../stores/agent-store'
import { editMessageBody } from '@shared/message-parts'
import { StepPicker } from './StepEntry'
import type { Point } from './assembly-view'

export function VersionControls({
  readOnly,
  children,
  root,
  path,
  hash,
  doc,
  picked,
  disabled,
  revision,
  reload,
  current,
  review,
  section,
  show,
}: {
  readOnly?: boolean
  children?: React.ReactNode
  root: string
  path: string
  hash: string
  doc: DesignDocument
  picked: Point | null
  disabled: boolean
  revision?: string
  reload: () => void
  current?: string
  review: (file: string) => void
  section?: string
  show: (section: string) => void
}) {
  const [proof, setProof] = useState<Extract<DesignResult, { kind: 'verifyVersion' }>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<string>()
  const needsRevision = failed === (revision ?? 'initial')
  const [limit, setLimit] = useState('')
  const [moved, setMoved] = useState(false)
  const next = 'V' + nextVersion(doc) + '.step'
  const wall =
    limit && picked
      ? {
          minimum: Number(limit),
          point: [picked.x, picked.y, picked.z] as [number, number, number],
        }
      : undefined
  useEffect(() => {
    setProof(undefined)
  }, [hash, limit, picked, disabled, revision])
  const run = async (replacement?: string) => {
    setBusy(true)
    setError('')
    try {
      if (limit && !wall) throw Error('请先点选壁厚核验位置')
      const ctx = { path, expectedHash: hash }
      const r = await window.cclinkStudio.cad.designStep(
        replacement
          ? { kind: 'relink', ...ctx, replacement }
          : proof
            ? { kind: 'saveVersion', ...ctx, wall, proof: proof.proof, revision: proof.revision }
            : { kind: 'verifyVersion', ...ctx, wall },
      )
      if (!r.success) throw Error(r.error)
      if (r.data.kind === 'verifyVersion') setProof(r.data)
      else {
        setMoved(false)
        setProof(undefined)
        reload()
      }
    } catch (e) {
      setError(String(e))
      setProof(undefined)
      if (/装配干涉|低于下限|有效封闭单件/.test(String(e))) setFailed(revision ?? 'initial')
      if (String(e).includes('原件路径缺失')) setMoved(true)
    } finally {
      setBusy(false)
    }
  }
  const revise = () => {
    try {
      const id = designConversation(path)
      const store = useAgentStore.getState()
      store.setInput(
        editMessageBody(store.conversations[id].input, (body) =>
          [body, error, '请修改当前工作副本，生成 ' + next + ' 候选，具体尺寸：']
            .filter(Boolean)
            .join('\n'),
        ),
        id,
      )
      setProof(undefined)
    } catch (e) {
      setError(String(e))
    }
  }
  const active = doc.versions.find((v) => v.file === current)
  const outcome =
    active && doc.trials.findLast((t) => t.receipt.input === active.hash)?.results.at(-1)?.outcome
  return (
    <div className="design-versions">
      <nav>
        <button
          aria-pressed={!current && !section}
          onClick={() => {
            show('')
            review('')
          }}
        >
          工作副本
        </button>
        {doc.versions.map((v) => (
          <button
            key={v.file}
            aria-pressed={current === v.file && !section}
            title={
              readOnly ? (v.detail ?? v.file) : '已锁定，只读回看。修改工作副本后可采纳为下一版本。'
            }
            onClick={() => {
              show('')
              review(v.file)
            }}
          >
            {v.file} · 已锁定
          </button>
        ))}
        {doc.assembly && (
          <button
            aria-pressed={section === 'assembly'}
            onClick={() => show(section === 'assembly' ? '' : 'assembly')}
          >
            装配
          </button>
        )}
        <button
          aria-pressed={section === 'trial'}
          onClick={() => show(section === 'trial' ? '' : 'trial')}
        >
          喇叭试装记录
        </button>
        {active && (
          <span>
            {active.file} · {outcome ? '试装' + outcome : '未试装'}
          </span>
        )}
      </nav>
      {section === 'assembly' ? (
        doc.assembly?.map((a) => (
          <div key={a.path + a.solid}>
            {a.path} · 实体 {a.solid + 1} ·{' '}
            {a.role === 'target' ? '修改件' : a.role === 'reference' ? '参考件' : '仅显示'} · 偏移{' '}
            {a.offset.join(', ')} mm · 旋转 {a.rotation.join(', ')}°
          </div>
        ))
      ) : section === 'trial' ? (
        <>
          {!doc.trials.length && <p>没有试装记录。几何采纳后需单独试装。</p>}
          {doc.trials.map((t) => (
            <details key={t.receipt.file}>
              <summary>
                {doc.versions.find((v) => v.hash === t.receipt.input)?.file ?? '工作副本'} ·{' '}
                {t.receipt.file} · {t.results.at(-1)?.outcome ?? '待实物试装'}
              </summary>
              {t.detail}
              {t.results.map((r, i) => (
                <div key={i}>
                  {r.outcome} · {r.detail}
                </div>
              ))}
            </details>
          ))}
        </>
      ) : readOnly ? (
        <div>
          {active?.detail}
          {doc.notes.map((text, i) => (
            <div key={i}>{text}</div>
          ))}
        </div>
      ) : current ? (
        <small>已采纳版本不可覆盖，返回工作副本修改后可采纳为 {next}</small>
      ) : (
        <div className="design-actions">
          <button disabled={busy || disabled} onClick={revise}>
            {error ? '修订候选尺寸' : '修改生成候选 ' + next}
          </button>
          <label>
            选点壁厚下限{' '}
            <input
              type="number"
              placeholder="可选"
              min="0"
              step="0.1"
              disabled={busy}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />{' '}
            mm
          </label>
          <button
            className="primary"
            disabled={busy || disabled || needsRevision}
            onClick={() => void run()}
          >
            {busy
              ? '正在核对…'
              : proof
                ? '采纳为 ' + proof.file
                : error
                  ? '重新核验几何'
                  : '核验几何'}
          </button>
          {proof && <span>原件哈希一致 · 封闭单件 · {proof.measurements.volumeMm3} mm³</span>}
        </div>
      )}
      {!readOnly && !section && children}
      {error && (
        <aside role="alert">
          {error}
          {needsRevision && '。请先修订候选尺寸，再重新核验。'}
        </aside>
      )}
      {moved && <StepPicker root={root} purpose="source" onSelect={(p) => void run(p)} />}
    </div>
  )
}
