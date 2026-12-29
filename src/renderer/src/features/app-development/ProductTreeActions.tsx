import { useEffect, useRef, useState } from 'react'
import type {
  ProductNode,
  ProductSnapshot,
  ProductTreeActionInput,
  ProductTreeResult,
} from '@shared/app-development'

export type TreeAction = (
  input: ProductTreeActionInput,
  preserveSelection?: boolean,
) => Promise<ProductTreeResult>
type Props = {
  snapshot: ProductSnapshot
  node?: ProductNode | null
  placement: 'sidebar' | 'empty' | 'detail' | 'context'
  initialEdit?: TreeEdit
  onDismiss?: () => void
  busy?: boolean
  run: TreeAction
}
const titles = {
  create: '新建节点',
  rename: '重命名',
  move: '移动',
  delete: '删除',
  previewSource: '扫描源码预览建档',
  previewCopy: '设为新功能（解除冲突）',
  recover: '回退未完成的变更',
}
type Mode = keyof typeof titles
export type TreeEdit = Extract<Mode, 'create' | 'rename' | 'move' | 'delete'>
const kinds = { group: '分组', feature: '功能', screen: '画面', scene: '无界面场景' }
const refOf = (n: ProductNode) => ({ id: n.id!, path: n.path })

export function ProductTreeActions({
  snapshot,
  node,
  placement,
  busy,
  run,
  initialEdit,
  onDismiss,
}: Props) {
  const [mode, setMode] = useState<Mode>()
  const [preview, setPreview] = useState<ProductTreeResult>()
  const [checked, setChecked] = useState<string[]>([])
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [kind, setKind] = useState<ProductNode['kind']>('feature')
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (mode) dialog.current?.showModal?.()
    else dialog.current?.close?.()
  }, [mode])

  const dismiss = () => {
    setMode(undefined)
    onDismiss?.()
  }
  const blocked = busy || waiting
  const perform = async (action: ProductTreeActionInput) => {
    setWaiting(true)
    setError('')
    try {
      const result = await run(action)
      if (action.action === 'previewCopy' || action.action === 'previewSource') setPreview(result)
      else dismiss()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请刷新后重试')
    } finally {
      setWaiting(false)
    }
  }
  const open = (action: Mode) => {
    setError('')
    setMode(action)
    setChecked([])
    setPreview(undefined)
    setName(action === 'rename' ? node!.name : '')
    setKind(
      action === 'move'
        ? node!.kind
        : node?.kind === 'screen' || node?.kind === 'feature'
          ? 'screen'
          : 'feature',
    )
    setParent(
      action === 'move'
        ? (node!.parentKey ?? '')
        : node?.bindable && node.kind !== 'scene'
          ? node.path
          : '',
    )
    if (action === 'previewSource') void perform({ action })
    if (action === 'previewCopy') void perform({ action, ...refOf(node!) })
  }
  useEffect(() => {
    if (initialEdit) open(initialEdit)
  }, [initialEdit])
  const directory = kind === 'feature' || kind === 'group'
  const parents = !mode
    ? []
    : snapshot.nodes.filter(
        (item) =>
          item.bindable &&
          (mode !== 'move' || item !== node) &&
          (item.kind === 'feature' ||
            (directory && item.kind === 'group') ||
            (kind === 'screen' && item.kind === 'screen')),
      )
  const selected = parents.find((item) => item.path === parent)
  const target = selected ? refOf(selected) : null
  const valid =
    ((mode !== 'create' && mode !== 'rename') || name.trim()) &&
    (mode !== 'previewSource' || checked.length > 0) &&
    (mode !== 'previewCopy' || preview?.mapping?.length) &&
    ((mode !== 'move' && mode !== 'create') || selected || (directory && !parent))
  const submit = () => {
    if (blocked || !valid) return
    switch (mode) {
      case 'create':
        return perform({ action: mode, kind, name, parent: target })
      case 'rename':
        return perform({ action: mode, ...refOf(node!), name })
      case 'move':
        return perform({ action: mode, ...refOf(node!), parent: target })
      case 'delete':
        return perform({ action: mode, ...refOf(node!) })
      case 'recover':
        return perform({ action: mode })
      case 'previewSource':
        return perform({ action: 'importSource', sources: checked })
      case 'previewCopy':
        return perform({ action: 'resolveCopy', ...refOf(node!), mapping: preview!.mapping! })
    }
  }
  const button = (action: Mode, label = titles[action], primary = false) => (
    <button
      type="button"
      className={'appdev-button' + (primary ? ' is-primary' : '')}
      disabled={blocked}
      onClick={() => open(action)}
    >
      {label}
    </button>
  )
  const empty = !snapshot.nodes.length
  const recovery = snapshot.issues.includes('产品目录有未完成的变更')
  const conflict =
    node?.id &&
    (node.kind === 'feature' || node.kind === 'group') &&
    node.issues.some((issue) => issue.includes(' 重复：'))
  if (!snapshot.complete && (!recovery || placement !== 'detail')) return null
  if (placement === 'detail' && !recovery && node && !node.bindable && !conflict) return null
  return (
    <>
      {placement === 'context' ? null : placement === 'sidebar' ? (
        <button
          type="button"
          className="appdev-icon-button"
          title="新建节点"
          aria-label="新建节点"
          disabled={blocked}
          onClick={() => open('create')}
        >
          +
        </button>
      ) : (
        <div className="appdev-tree-actions">
          {recovery ? (
            button('recover')
          ) : conflict ? (
            <>
              <code>{node.path}</code>
              {button('previewCopy')}
            </>
          ) : !node ? (
            <>
              {button('create', empty ? '+ 新建首个功能' : '+ 新建节点', true)}
              {button('previewSource')}
            </>
          ) : (
            <>
              {node.kind !== 'scene' &&
                button(
                  'create',
                  node.kind === 'screen'
                    ? '+ 挂载子界面'
                    : node.kind === 'group'
                      ? '+ 新建子分组或功能'
                      : '+ 新建画面、场景或子功能',
                  true,
                )}
              {button('rename')}
              {button('move')}
              {button('delete')}
            </>
          )}
        </div>
      )}
      <dialog
        className="appdev-tree-dialog"
        ref={dialog}
        aria-label={mode && titles[mode]}
        onCancel={(event) => {
          if (waiting) event.preventDefault()
          else dismiss()
        }}
      >
        {mode && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <h2>{titles[mode]}</h2>
            {node && mode !== 'create' && <code>{node.path}</code>}
            {mode === 'create' && (
              <label>
                类型
                <select
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value as ProductNode['kind'])
                    setParent(
                      node?.bindable &&
                        (node.kind === 'feature' ||
                          (node.kind === 'group' &&
                            ['group', 'feature'].includes(e.target.value)) ||
                          (node.kind === 'screen' && e.target.value === 'screen'))
                        ? node.path
                        : '',
                    )
                  }}
                >
                  {Object.entries(kinds).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(mode === 'create' || mode === 'move') && (
              <label>
                上级节点
                <select value={parent} onChange={(e) => setParent(e.target.value)}>
                  <option value="" disabled={!directory}>
                    {directory ? '产品根目录' : '请选择功能或父画面'}
                  </option>
                  {parents.map((item) => (
                    <option key={item.path} value={item.path}>
                      {item.name} · {item.path}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(mode === 'create' || mode === 'rename') && (
              <label>
                名称
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {mode === 'delete' && (
              <p>将「{node?.name}」及全部下级资料移入 product/ 下的隐藏归档。确认删除？</p>
            )}
            {mode === 'recover' && (
              <p>
                根据 pending-change.yaml
                回退未完成的写入。如有文件被其他程序修改，将停止并提示核对。
              </p>
            )}
            {preview && <p>{preview.message}</p>}
            {preview?.suggestions && (
              <div className="appdev-tree-options">
                {!preview.suggestions.length && '未发现常见页面或模块，可直接新建功能。'}
                {preview.suggestions.map(({ source, name }) => (
                  <label key={source}>
                    <input
                      type="checkbox"
                      checked={checked.includes(source)}
                      onChange={(e) =>
                        setChecked(
                          e.target.checked
                            ? [...checked, source]
                            : checked.filter((s) => s !== source),
                        )
                      }
                    />
                    {name}
                    <code>{source}</code>
                  </label>
                ))}
              </div>
            )}
            {preview?.mapping && (
              <div className="appdev-tree-options">
                {preview.mapping.map((row) => (
                  <div key={row.path}>
                    <code>{row.path}</code>
                    <div>
                      {row.id} → {row.newId}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {error && <div role="alert">{error}</div>}
            <footer>
              <button className="appdev-button" type="button" disabled={waiting} onClick={dismiss}>
                取消
              </button>
              <button
                className="appdev-button is-primary"
                type="submit"
                disabled={blocked || !valid}
              >
                {waiting
                  ? '处理中…'
                  : mode === 'previewSource'
                    ? '确认建档（' + checked.length + '）'
                    : mode === 'previewCopy'
                      ? '确认设为新功能'
                      : '确认' + titles[mode]}
              </button>
            </footer>
          </form>
        )}
      </dialog>
    </>
  )
}
