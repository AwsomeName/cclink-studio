import { useEffect, useRef, useState } from 'react'
import { outerForm, type OuterForm, type FormReport } from '@shared/cad/outer-form'
import type { SpeakerFit } from '@shared/cad/speaker-fit'
import type { CadScriptRevision } from '@shared/cad/cad-script'
import type { Point } from './assembly-view'
import { base64ToArrayBuffer } from '../../components/workbench/three-stage'
import { useToastStore } from '../../components/common/Toast'

const defaults = { length: 12, width: 4, rise: 0.5, angle: 0 }
interface Options {
  confirmedFit: SpeakerFit | null
  path: string
  hash: string
  source?: ArrayBuffer | null
  prior?: CadScriptRevision['outerForm']
  picked: Point | null
  clear: () => void
  available: boolean
  visible: boolean
  version: number
}
interface Draft {
  point: OuterForm['point']
  proof: string
  backend: string
  buffer: ArrayBuffer
  reference?: ArrayBuffer
}
type Candidate = Draft & { report: FormReport }

async function fingerprint(buffer: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function useOuterForm({
  path,
  hash,
  confirmedFit,
  source,
  prior,
  picked,
  clear,
  available,
  visible,
  version,
}: Options) {
  const toast = useToastStore((s) => s.show)
  const [editing, setEditing] = useState(false)
  const [params, setParams] = useState<Omit<OuterForm, 'point'>>(defaults)
  const [section, setSection] = useState(false)
  const { fit, rise } = params
  const slotOnly = rise === 0 && !!fit
  const [anchor, setAnchor] = useState<OuterForm['point']>()
  const [resume, setResume] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [candidate, setCandidate] = useState<Candidate>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [original, setOriginal] = useState(false)
  const task = useRef(hash)
  task.current = hash
  const reset = () => {
    setSection(false)
    setDraft(undefined)
    setCandidate(undefined)
    setOriginal(false)
    setError('')
  }
  const close = () => {
    reset()
    setEditing(false)
    setResume(false)
    setAnchor(undefined)
    clear()
  }
  useEffect(() => {
    reset()
    setEditing(false)
    setResume(false)
    setAnchor(undefined)
  }, [hash, path])
  // The selected reference can change while comparing. The accepted anchor
  // always belongs to the exact preview, never to a later click on a reference.
  const selected =
    draft?.point ??
    (resume && prior && (prior.form.rise !== 0 || slotOnly)
      ? prior.form.point
      : picked
        ? ([picked.x, picked.y, picked.z] as OuterForm['point'])
        : (anchor ?? (slotOnly ? ([fit.x, fit.y, fit.z] as OuterForm['point']) : undefined)))
  const update = (patch: Partial<Omit<OuterForm, 'point'>>) => {
    if (draft && !resume && !picked && !slotOnly) setAnchor(draft.point)
    reset()
    setParams({ ...params, ...patch })
  }
  const request = async (stage: 'draft' | 'build' | 'save') => {
    if (!selected || !source || busy || !available || !visible) return
    setBusy(
      stage === 'draft' && !slotOnly
        ? '正在用 Blender 调整外形…'
        : stage !== 'save'
          ? 'CAD 正在重建并回读 STEP…'
          : '正在复核并保存 STEP…',
    )
    setError('')
    try {
      const checked = outerForm.safeParse({ ...params, point: selected })
      if (!checked.success)
        throw Error(
          '请检查长 2–60、宽 1–25、外扩或内收 0.1–3 mm、角度 ±180°。内收需填写最小壁厚，开槽需确认尺寸。',
        )
      const req = {
        path,
        expectedHash: hash,
        form: checked.data,
        resume,
        previewHash: await fingerprint(source),
      }
      let result = await window.cclinkStudio.workTask.designStep(
        stage === 'draft'
          ? { kind: 'formDraft', ...req }
          : stage === 'build'
            ? { kind: 'formCad', ...req, draft: draft!.proof }
            : { kind: 'formSave', ...req, draft: draft!.proof, proof: candidate!.proof },
      )
      if (
        slotOnly &&
        stage === 'draft' &&
        result.success &&
        result.data.kind === 'outerForm' &&
        task.current === hash
      ) {
        const proof = result.data.proof
        setDraft({ point: selected, proof, backend: 'CAD', buffer: new ArrayBuffer(0) })
        result = await window.cclinkStudio.workTask.designStep({
          kind: 'formCad',
          ...req,
          draft: proof,
        })
      }
      if (task.current !== hash) return
      if (!result.success) throw Error(result.error)
      const data = result.data
      if (data.kind === 'saveVersion') {
        close()
        toast('已保存 ' + data.file + ' · 仅修改件', 'success')
      } else if (data.kind === 'outerForm') {
        const display = {
          point: selected,
          proof: data.proof,
          backend: data.backend,
          buffer: base64ToArrayBuffer(data.stl),
          reference: data.reference ? base64ToArrayBuffer(data.reference) : undefined,
        }
        if (data.report) setCandidate({ ...display, report: data.report })
        else setDraft(display)
      }
    } catch (e) {
      if (slotOnly && stage !== 'save') setDraft(undefined)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }
  const blender = editing && !candidate && !slotOnly
  const blocked = !!busy || !available || !visible
  const buttons = (
    <span className="part-edit-views" role="group" aria-label="结构与外形">
      <button
        type="button"
        aria-pressed={!blender}
        className={!blender ? 'active' : ''}
        title={draft ? '从 Blender 轮廓重建 STEP' : '查看 CAD 结构'}
        disabled={!!busy || (!!draft && blocked)}
        onClick={() => {
          if (!blender) return
          if (draft) void request('build')
          else close()
        }}
      >
        CAD 结构
      </button>
      <button
        type="button"
        aria-pressed={blender}
        className={blender ? 'active' : ''}
        title={available ? '在修改件外壁上选一点' : '请先保存当前 CAD 候选或退出回看与试配'}
        disabled={blocked}
        onClick={() => {
          if (blender) return
          if (editing && slotOnly && !candidate) {
            update({ rise: 0.5 })
            return
          }
          setError('')
          setOriginal(false)
          if (candidate) {
            setCandidate(undefined)
            setSection(false)
            if (slotOnly) setDraft(undefined)
            return
          }
          setParams(prior && !picked ? prior.form : defaults)
          setResume(!!prior && !picked)
          setEditing(true)
        }}
      >
        Blender 外形
      </button>
    </span>
  )
  const report = candidate?.report
  const panel = editing && (
    <div className="outer-form" aria-label="局部外形">
      <div>
        {report ? (
          <>
            <strong>CAD 结构候选</strong>
            {report.rise !== 0 && (
              <>
                <span>
                  {report.rise < 0 ? '内收' : '隆起'} {Math.abs(report.rise)} mm ·{' '}
                  {report.rise < 0 ? '去料' : '增材'} {+(report.removed || report.added).toFixed(3)}{' '}
                  mm³
                </span>
                {report.faces && report.faces > 1 && (
                  <span>选区覆盖 {report.faces} 张连续外壁面 · 接缝两侧已抽测</span>
                )}
                {report.wall !== undefined && (
                  <span>开槽前距保护面 ≥ {Math.floor(report.wall * 1000) / 1000} mm</span>
                )}
                <span>
                  外形已回读 · 开槽前内壁 {report.samples} 处截面已核对 · 外形最大抽测偏差{' '}
                  {report.deviation} mm
                </span>
              </>
            )}
            {report.pocket && (
              <>
                <strong>
                  槽深 {report.pocket.depth} mm · 中心余厚 {report.pocket.wall} mm
                </strong>
                <span>喇叭重叠 {report.pocket.overlapAfter} mm³ · 槽底与侧壁已核对</span>
                <span>
                  {report.pocket.lid ? '已核对合盖' : '未检查盖板'} ·{' '}
                  {report.pocket.motion ? '已检查开合' : '未检查开合'}
                </span>
                <button aria-pressed={section} onClick={() => setSection(!section)}>
                  {section ? '退出剖面' : '查看槽底剖面'}
                </button>
              </>
            )}
            <small>未检查整机全部干涉</small>
            <button
              disabled={!!busy}
              aria-pressed={original}
              onClick={() => setOriginal(!original)}
            >
              {original ? '查看候选' : '对比原件'}
            </button>
            <button
              className="primary"
              disabled={blocked || original}
              onClick={() => void request('save')}
            >
              采纳并保存 V{version}
            </button>
          </>
        ) : (
          <>
            <strong>
              {draft && !slotOnly
                ? 'Blender ' + draft.backend + ' · 外形草案'
                : slotOnly
                  ? '只开槽'
                  : '局部外形'}
            </strong>
            <span className="part-edit-views">
              {([1, -1, 0] as const).map((n) => (
                <button
                  key={n}
                  className={Math.sign(rise) === n ? 'active' : ''}
                  aria-pressed={Math.sign(rise) === n}
                  disabled={!!busy || (!n && !fit)}
                  title={!n && !fit ? '先在喇叭安装中确认槽位' : undefined}
                  onClick={() => update({ rise: n * (Math.abs(rise) || 0.5) })}
                >
                  {n > 0 ? '外扩' : n < 0 ? '内收' : '只开槽'}
                </button>
              ))}
            </span>
            {!slotOnly && (
              <>
                {(['length', 'width', 'angle'] as const).map((key, i) => (
                  <label key={key}>
                    {['长', '宽', '旋转'][i]}
                    <input
                      type="number"
                      aria-label={['过渡长度', '过渡宽度', '外形角度'][i]}
                      disabled={!!busy}
                      value={Number.isFinite(params[key]) ? params[key] : ''}
                      min={[2, 1, -180][i]}
                      max={[60, 25, 180][i]}
                      step={i === 2 ? 5 : 0.5}
                      onChange={(e) => update({ [key]: e.target.valueAsNumber })}
                    />
                    {i === 2 ? '°' : 'mm'}
                  </label>
                ))}
                <label>
                  {rise < 0 ? '内收' : '隆起'}
                  <input
                    aria-label={rise < 0 ? '内收量' : '外侧隆起'}
                    type="range"
                    min="0.1"
                    max="3"
                    step="0.05"
                    disabled={!!busy}
                    value={Math.abs(params.rise)}
                    onChange={(e) => update({ rise: (rise < 0 ? -1 : 1) * e.target.valueAsNumber })}
                  />
                  {Math.abs(params.rise)} mm
                </label>
              </>
            )}
            {(confirmedFit || fit) && (
              <label>
                <input
                  type="checkbox"
                  checked={!!fit}
                  disabled={!!busy || !!(resume && prior?.form.fit)}
                  onChange={(e) =>
                    update({
                      fit: e.target.checked ? (confirmedFit ?? undefined) : undefined,
                      minWall: e.target.checked ? confirmedFit?.minWall : undefined,
                      rise: rise || 0.5,
                    })
                  }
                />
                联动喇叭槽
              </label>
            )}
            {fit && (
              <>
                <span>
                  {fit.shape === 'round' ? 'Ø' + fit.width : fit.width + ' × ' + fit.length} mm ·{' '}
                  {fit.source}
                </span>
                <label>
                  槽总深
                  <input
                    type="number"
                    aria-label="联动槽总深"
                    step="0.05"
                    disabled={!!busy}
                    min="0.01"
                    value={Number.isFinite(fit.depth) ? fit.depth : ''}
                    onChange={(e) => update({ fit: { ...fit, depth: e.target.valueAsNumber } })}
                  />{' '}
                  mm
                </label>
                <span>最小壁厚 {fit.minWall} mm</span>
              </>
            )}
            {!fit && rise < 0 && (
              <label>
                最小壁厚
                <input
                  type="number"
                  aria-label="内收最小壁厚"
                  min="0.01"
                  step="0.05"
                  disabled={!!busy}
                  value={Number.isFinite(params.minWall) ? params.minWall : ''}
                  onChange={(e) => update({ minWall: e.target.valueAsNumber })}
                />{' '}
                mm
              </label>
            )}
            {draft && !slotOnly ? (
              <button className="primary" disabled={blocked} onClick={() => void request('build')}>
                带回 CAD 重建
              </button>
            ) : (
              <button
                className="primary"
                disabled={blocked || !selected}
                onClick={() => void request('draft')}
              >
                {slotOnly ? '计算开槽' : '预览外形'}
              </button>
            )}
          </>
        )}
        <button onClick={close} disabled={!!busy}>
          放弃草案
        </button>
      </div>
      <span role="status">
        {busy ||
          error ||
          (!visible
            ? '请回到装配或隔离修改件'
            : original
              ? '正在查看修改前的工作件'
              : report
                ? '只替换目标副本，原 STEP 与其他零件保持不变。'
                : slotOnly
                  ? '只按槽总深计算，外形恢复为本轮基准。'
                  : !selected && fit
                    ? '请点选喇叭背面的外壁，调整覆盖范围。'
                    : resume
                      ? '沿用上次选区，隆起量相对原始外壁。点其他位置可重新选区。'
                      : !selected
                        ? '在外壁面内点选中心，范围可跨平滑接缝。'
                        : draft
                          ? (rise < 0 ? '橙色透视显示内收草案。' : '青色为外扩草案。') +
                            '点「CAD 结构」重建并检查。'
                          : '自动沿相邻曲面过渡。请避开孔、锐边和内腔。')}
      </span>
    </div>
  )
  return {
    editing,
    buttons,
    panel,
    busy: !!busy,
    readOnly: !!busy || !!candidate,
    fit: editing ? fit : undefined,
    section,
    inward: rise < 0,
    startLinked: () => {
      if (!confirmedFit) return
      reset()
      clear()
      setAnchor(undefined)
      const same =
        prior?.form.fit &&
        (['x', 'y', 'z'] as const).every((k) => prior.form.fit![k] === confirmedFit[k])
      setResume(!!same)
      setParams({
        ...(same ? prior!.form : defaults),
        fit: confirmedFit,
        minWall: confirmedFit.minWall,
      })
      setEditing(true)
    },
    patch: blender && !slotOnly ? draft?.buffer : undefined,
    current: original ? undefined : (candidate?.buffer ?? draft?.reference),
    onPick: () => {
      if (editing) {
        reset()
        setResume(resume && prior?.form.rise === 0 && !!fit)
        setAnchor(undefined)
      }
    },
  }
}
