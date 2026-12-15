import { useCallback, useEffect, useRef, useState } from 'react'
import {
  FOOD_PURCHASE_FILE,
  type FoodPurchase,
  type FoodPurchaseList,
  type FoodPurchaseValues,
} from '@shared/diet/food-purchase'
import { dayLabel, short } from './diary-ledger-chart'
import { editorSessionState } from '../editor-save-target'
import { useEditorStore } from '../../stores/editor-store'

const PAGE = 30
const fields: Array<{ key: keyof FoodPurchaseValues; label: string; placeholder: string }> = [
  { key: 'food', label: '食物', placeholder: '食物' },
  { key: 'price', label: '价格', placeholder: '5.9元/斤' },
  { key: 'channel', label: '渠道', placeholder: '采购渠道' },
  { key: 'note', label: '备注', placeholder: '备注（可空）' },
]
const blank = (date: string): FoodPurchaseValues => ({
  date,
  food: '',
  price: '',
  channel: '',
  note: '',
})
const complete = (values: FoodPurchaseValues): boolean =>
  Boolean(values.date && values.food.trim() && values.price.trim())

function PurchaseInputs({
  values,
  today,
  onChange,
}: {
  values: FoodPurchaseValues
  today: string
  onChange: (values: FoodPurchaseValues) => void
}): React.ReactElement {
  return (
    <>
      <input
        type="date"
        aria-label="采购日期"
        value={values.date}
        max={today}
        onChange={(event) => onChange({ ...values, date: event.target.value })}
      />
      {fields.map((field) => (
        <input
          key={field.key}
          aria-label={field.label}
          placeholder={field.placeholder}
          list={
            field.key === 'food' || field.key === 'channel' ? `purchase-${field.key}` : undefined
          }
          value={values[field.key]}
          onChange={(event) => onChange({ ...values, [field.key]: event.target.value })}
        />
      ))}
    </>
  )
}

/** 饮食页底部的食物采购记录。文件由主进程服务读写，右侧 Agent 用工具改的也是同一份。 */
export function FoodPurchases({
  workspacePath,
  today,
  revision,
  openFile,
}: {
  workspacePath: string
  today: string
  revision: number
  openFile: (file: { path: string; name: string }) => void
}): React.ReactElement {
  const [list, setList] = useState<FoodPurchaseList | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(() => blank(today))
  const [editing, setEditing] = useState<{ id: string; values: FoodPurchaseValues } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const api = window.cclinkStudio.diet
  const recordPath = `${workspacePath}/${FOOD_PURCHASE_FILE}`
  const request = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    const current = ++request.current
    const result = await window.cclinkStudio.diet.listPurchases({ workspacePath })
    // A slower, older read must not replace a newer one.
    if (current !== request.current) return
    if (result.success) setList(result.data)
    else setError(result.error)
  }, [workspacePath])
  useEffect(() => {
    void load().catch((e) => setError(String(e)))
  }, [load, revision])
  useEffect(() => setDraft((value) => ({ ...value, date: today })), [today])
  // The Agent, the editor and Git all change the file outside this page.
  useEffect(() => {
    let timer: number | undefined
    let alive = true
    const stop = window.cclinkStudio.fs.watchDir(workspacePath, ({ filePath }) => {
      if (!alive || !filePath.endsWith(`/${FOOD_PURCHASE_FILE}`)) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void load().catch((e) => setError(String(e))), 100)
    })
    void stop.catch(() => undefined)
    return () => {
      alive = false
      window.clearTimeout(timer)
      void stop.then(
        (unsubscribe) => unsubscribe(),
        () => undefined,
      )
    }
  }, [workspacePath, load])

  const save = async (
    operation: () => Promise<{ success: true } | { success: false; error: string }>,
  ): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      const session = editorSessionState(useEditorStore.getState().files, recordPath)
      if (session.dirty || session.conflict)
        throw Error(`${FOOD_PURCHASE_FILE} 在编辑器里有未保存的修改，先保存再改`)
      const result = await operation()
      if (!result.success) throw Error(result.error)
      if (useEditorStore.getState().files[recordPath])
        await useEditorStore.getState().checkExternalChange(recordPath)
      await load()
      return true
    } catch (e) {
      setError(`没存上：${e instanceof Error ? e.message : String(e)}`)
      await load().catch(() => undefined)
      return false
    } finally {
      setBusy(false)
    }
  }
  const add = async (): Promise<void> => {
    // Several things are usually bought in one trip: keep the date and the channel.
    if (await save(() => api.addPurchase({ workspacePath, values: draft })))
      setDraft({ ...blank(draft.date), channel: draft.channel })
  }
  const update = async (): Promise<void> => {
    if (!editing) return
    if (
      await save(() => api.updatePurchase({ workspacePath, id: editing.id, patch: editing.values }))
    )
      setEditing(null)
  }
  const remove = async (id: string): Promise<void> => {
    await save(() => api.deletePurchase({ workspacePath, id }))
    setDeleting(null)
  }
  const openRecords = (): void =>
    void (async () => {
      const result = await api.ensurePurchaseFile({ workspacePath })
      if (!result.success) throw Error(result.error)
      openFile({ path: recordPath, name: FOOD_PURCHASE_FILE })
    })().catch((e) => setError(String(e)))

  const purchases = list?.purchases ?? []
  const options = (key: 'food' | 'channel'): string[] => [
    ...new Set(purchases.map((item) => item[key]).filter(Boolean)),
  ]
  const lowestText = (item: FoodPurchase): React.ReactNode =>
    !item.lowest ? (
      '—'
    ) : item.lowest.self ? (
      <span className="diary-ledger-tag own">{item.lowest.price}</span>
    ) : (
      <>
        {item.lowest.price}
        <span className="muted">
          {' · '}
          {[item.lowest.channel, short(item.lowest.date)].filter(Boolean).join(' · ')}
        </span>
      </>
    )

  return (
    <figure className="diary-ledger-chart food-purchases" aria-label="食物采购">
      <figcaption>
        <b>食物采购</b>
        <span>
          {purchases.length > 0 && `共 ${purchases.length} 条 · `}
          也可以让右侧 Agent 记或改
        </span>
        <span className="gap" />
        <button type="button" className="diary-link" onClick={openRecords}>
          打开 {FOOD_PURCHASE_FILE} ›
        </button>
      </figcaption>
      <datalist id="purchase-food">
        {options('food').map((value) => (
          <option key={value} value={value} />
        ))}
      </datalist>
      <datalist id="purchase-channel">
        {options('channel').map((value) => (
          <option key={value} value={value} />
        ))}
      </datalist>
      <form
        className="food-purchase-form"
        aria-label="记一笔采购"
        onSubmit={(event) => {
          event.preventDefault()
          if (complete(draft) && !busy) void add()
        }}
      >
        <PurchaseInputs values={draft} today={today} onChange={setDraft} />
        <button type="submit" className="primary" disabled={!complete(draft) || busy}>
          记一笔
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {list && list.unreadable > 0 && (
        <p role="status" className="muted">
          {FOOD_PURCHASE_FILE} 有 {list.unreadable} 行没读出来，打开文件查看。
        </p>
      )}
      {list && !purchases.length && <p className="muted">还没有采购记录。</p>}
      {purchases.length > 0 && (
        <table className="diary-ledger-table" aria-label="食物采购记录">
          <thead>
            <tr>
              <th scope="col">采购日期</th>
              <th scope="col">食物</th>
              <th scope="col">价格</th>
              <th scope="col">渠道</th>
              <th scope="col">历史最低</th>
              <th scope="col">备注</th>
              <th scope="col" aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {purchases.slice(0, limit).map((item) =>
              editing?.id === item.id ? (
                <tr key={item.id}>
                  <td colSpan={7}>
                    <form
                      className="food-purchase-form"
                      aria-label="修改采购记录"
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (complete(editing.values) && !busy) void update()
                      }}
                    >
                      <PurchaseInputs
                        values={editing.values}
                        today={today}
                        onChange={(values) => setEditing({ ...editing, values })}
                      />
                      <button
                        type="submit"
                        className="primary"
                        disabled={!complete(editing.values) || busy}
                      >
                        保存
                      </button>
                      <button type="button" className="diary-link" onClick={() => setEditing(null)}>
                        取消
                      </button>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={item.id}>
                  <th scope="row">
                    {item.date.slice(0, 4) === today.slice(0, 4) ? dayLabel(item.date) : item.date}
                  </th>
                  <td>{item.food}</td>
                  <td>{item.price || '—'}</td>
                  <td>{item.channel || '—'}</td>
                  <td>{lowestText(item)}</td>
                  <td>{item.note}</td>
                  <td className="actions">
                    {deleting === item.id ? (
                      <>
                        <button
                          type="button"
                          className="diary-link"
                          disabled={busy}
                          onClick={() => void remove(item.id)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="diary-link"
                          onClick={() => setDeleting(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="diary-link"
                          onClick={() => {
                            const { date, food, price, channel, note } = item
                            setEditing({
                              id: item.id,
                              values: { date, food, price, channel, note },
                            })
                          }}
                        >
                          修改
                        </button>
                        <button
                          type="button"
                          className="diary-link"
                          onClick={() => setDeleting(item.id)}
                        >
                          删除
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      )}
      {purchases.length > limit && (
        <button type="button" className="diary-link" onClick={() => setLimit(limit + PAGE)}>
          再显示 {Math.min(PAGE, purchases.length - limit)} 条 ›
        </button>
      )}
    </figure>
  )
}
