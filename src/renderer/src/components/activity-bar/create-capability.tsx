import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { IconClose, IconCheck } from '../common/Icons'
import { inRoot, openSetup, updateRecipe } from '../../features/work-task/custom/mode-library'
import { template } from '../../features/work-task/custom/review-tools'

export function CreateCapability({
  root,
  initial,
  names,
  close,
}: {
  root: string
  initial: string
  names: string[]
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(initial)
  const [quote, setQuote] = useState(true)
  const [days, setDays] = useState('14')
  const [price, setPrice] = useState(String(template('quote').price))
  const [fast, setFast] = useState(false)
  const [required, setRequired] = useState(true)
  const [pin, setPin] = useState(true)
  const [error, setError] = useState('')
  useFloatingSurfaceRegistration(true)
  useEffect(() => {
    const dlg = ref.current!
    dlg.showModal()
    return () => dlg.close()
  }, [])
  const clean = name.trim().replace(/\s+/g, ' ')
  const problem =
    clean &&
    (['全部', '新建能力', ...names].some((n) => n.toLowerCase() === clean.toLowerCase())
      ? '已存在同名能力，请换一个名称'
      : /[<>\\/:*?"|]/.test(clean)
        ? '名称包含不支持的符号'
        : '')
  return createPortal(
    <dialog className="cap-create" ref={ref} aria-label="新建能力" onCancel={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!clean || problem || !inRoot(root)) return
          const rules = template(quote ? 'quote' : 'review')
          rules.name = clean
          if (quote) {
            rules.days = Number(days)
            rules.price = Number(price)
            rules.priority = fast ? 'days' : 'price'
          }
          rules.fields[0].required = required
          const id = crypto.randomUUID()
          try {
            updateRecipe(root, undefined, id, rules, pin)
          } catch (e) {
            setError(e instanceof Error ? e.message : '保存能力失败')
            return
          }
          close()
          openSetup(id, true)
        }}
      >
        <header>
          <strong>新建能力</strong>
          <button type="button" aria-label="关闭" onClick={close}>
            <IconClose size={14} />
          </button>
        </header>
        <div className="cap-fields">
          <span>选择模板</span>
          <div className="cap-options">
            {[true, false].map((q) => (
              <button
                type="button"
                key={String(q)}
                aria-pressed={quote === q}
                onClick={() => setQuote(q)}
              >
                <b>
                  {q ? '供应商比选' : '逐条评审'}
                  {quote === q && <IconCheck size={14} />}
                </b>
                <small>{q ? '按价格与交期筛选，生成比选报告' : '逐项核对反馈，整理行动清单'}</small>
              </button>
            ))}
          </div>
          <label>
            能力名称
            <input
              autoFocus
              required
              maxLength={20}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError('')
              }}
              placeholder={quote ? '例如：镜架选厂' : '例如：样机复盘'}
            />
          </label>
          {quote && (
            <>
              <div className="cap-options">
                <label>
                  交期上限（天）
                  <input
                    type="number"
                    required
                    min={1}
                    max={365}
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                  />
                </label>
                <label>
                  单价上限（元）
                  <input
                    type="number"
                    required
                    min={0.01}
                    max={1e9}
                    step="any"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </label>
              </div>
              <div className="cap-options">
                {[false, true].map((f) => (
                  <button
                    type="button"
                    key={String(f)}
                    aria-pressed={fast === f}
                    onClick={() => setFast(f)}
                  >
                    {f ? '交期优先' : '低价优先'}
                  </button>
                ))}
              </div>
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
            />
            {quote ? '入围理由' : '处理建议'}必填
          </label>
          <label>
            <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />
            创建后固定到左上角常用区
          </label>
          <small>
            保存后填写第一轮资料。规则调整只影响新工作。固定能力不会自动将资料发送给模型。
          </small>
          {(problem || error) && <span role="alert">{problem || error}</span>}
        </div>
        <footer>
          <button
            type="button"
            onClick={() => {
              close()
              openSetup()
            }}
          >
            高级定制
          </button>
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={!clean || !!problem} type="submit">
            保存能力
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
