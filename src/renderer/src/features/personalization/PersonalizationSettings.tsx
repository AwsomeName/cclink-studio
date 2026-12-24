import { useEffect, useImperativeHandle, useState, type RefObject } from 'react'
import {
  WORKBENCH_NAME_MAX_LENGTH,
  type DesktopAliasAction,
  type DesktopAliasState,
  type PersonalizationSaveInput,
} from '@shared/ipc/personalization'
import { aliasFileName, normalizeWorkbenchName } from '@shared/workbench-name'
import { DefaultStudioLogo } from '../../components/loading/DefaultStudioLogo'
import { useToastStore } from '../../components/common/Toast'
import { usePersonalizationStore } from './personalization-store'
import './personalization.css'

type IconDraft = { kind: 'default' } | { kind: 'draft'; draftId: string; previewDataUrl: string }

function aliasDescription(
  alias: DesktopAliasState | null,
  dirty: boolean,
  nextName: string,
  savedName: string,
): string {
  if (!alias) return '正在检查桌面替身…如果 macOS 询问是否允许访问桌面文件夹，请选择允许。'
  if (!alias.supported) return alias.reason ?? '当前环境不支持桌面替身。'
  if (alias.status === 'none' || alias.status === 'missing') {
    const prefix = alias.status === 'missing' ? '原替身已删除。' : ''
    return (
      prefix +
      (dirty ? '保存并创建会同时应用上方设置。' : '') +
      `将创建「${nextName}」，重名时自动编号。双击替身可打开 Studio。`
    )
  }
  if (alias.status === 'synced' && !dirty) return `已创建「${alias.fileName}」。`
  const current =
    alias.status === 'outdated'
      ? `「${alias.fileName}」尚未同步。`
      : `当前为「${alias.fileName}」。`
  const previous = alias.appliedName ?? savedName
  return (
    current +
    (nextName === previous || nextName === alias.fileName
      ? '更新时保留此文件名。'
      : `将原替身改名为「${nextName}」，重名时自动编号。`)
  )
}

export interface PersonalizationDraftHandle {
  busy: boolean
  save: () => Promise<boolean>
  discard: () => void
}

type DraftProps = { draftRef: RefObject<PersonalizationDraftHandle | null> }

export function PersonalizationSettings({ draftRef }: DraftProps): React.ReactElement {
  const revision = usePersonalizationStore((state) => state.appearance?.resetRevision ?? 0)
  const load = usePersonalizationStore((state) => state.load)
  const loadAlias = usePersonalizationStore((state) => state.loadAlias)

  useEffect(() => {
    void load()
    void loadAlias()
    // 用户可能刚在 Finder 里删除或改名，回到窗口时重新检查。
    const refresh = (): void => void loadAlias()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load, loadAlias])

  // 仅在主进程确认重置后丢弃草稿和旧的重试提示，普通刷新保留编辑状态。
  return <PersonalizationForm key={revision} draftRef={draftRef} />
}

function PersonalizationForm({ draftRef }: DraftProps): React.ReactElement {
  const appearance = usePersonalizationStore((state) => state.appearance)
  const alias = usePersonalizationStore((state) => state.alias)
  const loadAlias = usePersonalizationStore((state) => state.loadAlias)
  const save = usePersonalizationStore((state) => state.save)
  const createDesktopAlias = usePersonalizationStore((state) => state.createDesktopAlias)
  const showToast = useToastStore((state) => state.show)
  /** null＝没有改动，显示已保存的值 */
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [iconDraft, setIconDraft] = useState<IconDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retryCreate, setRetryCreate] = useState(false)

  const defaultName = appearance?.defaultName ?? ''
  const savedName = appearance?.name ?? ''
  const savedIcon = appearance?.iconDataUrl ?? null
  const name = nameDraft ?? savedName
  const icon =
    iconDraft === null ? savedIcon : iconDraft.kind === 'draft' ? iconDraft.previewDataUrl : null
  const previewName = normalizeWorkbenchName(name) || defaultName
  const dirty =
    previewName !== (savedName || defaultName) ||
    iconDraft?.kind === 'draft' ||
    (iconDraft?.kind === 'default' && savedIcon !== null)
  const customized = Boolean(savedName || savedIcon)
  const draftIsDefault = !normalizeWorkbenchName(name) && icon === null

  const existing = alias?.status === 'synced' || alias?.status === 'outdated'
  const action = existing ? 'update' : 'create'
  const draft: PersonalizationSaveInput = {
    name,
    icon:
      iconDraft?.kind === 'draft'
        ? { kind: 'draft', draftId: iconDraft.draftId }
        : (iconDraft ?? { kind: 'keep' }),
  }
  const aliasButton = existing
    ? '重试更新'
    : dirty
      ? '保存并创建桌面替身'
      : retryCreate
        ? '重试创建'
        : alias?.status === 'missing'
          ? '重新创建桌面替身'
          : '创建桌面替身'

  const run = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const choose = (): void =>
    void run(async () => {
      const choice = await window.cclinkStudio.personalization.chooseIcon()
      if (!choice.success) throw new Error(choice.error ?? '图片处理失败')
      if (choice.draftId && choice.previewDataUrl)
        setIconDraft({
          kind: 'draft',
          draftId: choice.draftId,
          previewDataUrl: choice.previewDataUrl,
        })
    })

  const discard = (): void => {
    setNameDraft(null)
    setIconDraft(null)
  }

  /** 成功且没有任何警告时返回 true。 */
  const commit = async (
    input: PersonalizationSaveInput | null,
    aliasAction?: DesktopAliasAction,
  ): Promise<boolean> => {
    let completed = false
    await run(async () => {
      const result = input
        ? await save({ ...input, aliasAction, resetRevision: appearance?.resetRevision ?? 0 })
        : await createDesktopAlias(action)
      if (result.success && input) {
        setNameDraft(null)
        setIconDraft(null)
      }
      const target = result.alias
      const problem = result.warning ?? result.error
      if (aliasAction === 'create')
        setRetryCreate(
          Boolean(
            problem &&
            target?.supported &&
            (target.status === 'none' || target.status === 'missing'),
          ),
        )
      if (problem || !result.success) throw new Error(problem ?? '操作失败，请重试')
      if (aliasAction) {
        if (target?.status !== 'synced') {
          throw new Error((input ? '工作台设置已保存。' : '') + '请检查桌面替身状态并重试')
        }
        const verb = aliasAction === 'create' ? '创建' : '更新'
        showToast(`已${verb}替身「${target.fileName}」`, 'success')
      } else showToast('个性化设置已保存', 'success')
      completed = true
    })
    return completed
  }

  const saveDraft = (): Promise<boolean> => commit(draft, existing ? 'update' : undefined)
  useImperativeHandle<PersonalizationDraftHandle | null, PersonalizationDraftHandle | null>(
    draftRef,
    () => (dirty || busy ? { busy, save: saveDraft, discard } : null),
  )

  const reveal = (): void =>
    void run(async () => {
      const result = await window.cclinkStudio.personalization.revealDesktopAlias()
      if (!result.success) {
        await loadAlias()
        throw new Error(result.error ?? '没有找到替身')
      }
    })

  const status = dirty
    ? '有未保存更改，保存后生效。'
    : customized
      ? '已应用自定义名称或图标。'
      : '使用默认名称与图标。'

  return (
    <section
      className="appearance-section personalization-settings"
      aria-labelledby="appearance-personalization"
    >
      <div className="appearance-section-head">
        <h3 id="appearance-personalization">工作台个性化</h3>
        <span>需保存生效</span>
      </div>
      <div className="appearance-identity" aria-label="预览">
        {icon ? <img src={icon} alt="" /> : <DefaultStudioLogo size={48} />}
        <div className="appearance-identity-info">
          <div className="appearance-identity-name">
            <strong>{previewName}</strong>
            {dirty && <small className="appearance-badge-warn">未保存</small>}
          </div>
          <span className="settings-description">{status}</span>
        </div>
      </div>

      <div className="settings-row" data-setting-key="workbenchName" tabIndex={-1}>
        <div className="settings-label">
          <label htmlFor="workbench-name">名称</label>
          <span className="settings-description">用于启动页、顶部和窗口标题，留空使用默认。</span>
        </div>
        <div className="settings-control appearance-stack">
          <input
            id="workbench-name"
            className="settings-input appearance-field"
            type="text"
            value={name}
            maxLength={WORKBENCH_NAME_MAX_LENGTH}
            placeholder={defaultName}
            autoComplete="off"
            disabled={busy}
            onChange={(event) => setNameDraft(event.target.value)}
          />
          <div className="appearance-field-foot">
            <span>最多 {WORKBENCH_NAME_MAX_LENGTH} 个字符</span>
            <span>
              {name.length} / {WORKBENCH_NAME_MAX_LENGTH}
            </span>
          </div>
        </div>
      </div>

      <div className="settings-row" data-setting-key="workbenchIconFile" tabIndex={-1}>
        <div className="settings-label">
          <span>图标</span>
          <span className="settings-description">
            {icon ? '照片会裁成圆角方形，带透明背景的图片保持原样。' : '正在使用应用自带图标。'}
            图片只保存在本机。
          </span>
        </div>
        <div className="settings-control appearance-buttons">
          <button type="button" className="appearance-btn" disabled={busy} onClick={choose}>
            选择图片…
          </button>
          <button
            type="button"
            className="appearance-btn"
            disabled={busy || !icon}
            onClick={() => setIconDraft({ kind: 'default' })}
          >
            用默认图标
          </button>
        </div>
      </div>

      <div className="settings-row appearance-actions-row">
        <div className="settings-label" aria-hidden="true" />
        <div className="settings-control appearance-buttons">
          <button
            type="button"
            className="appearance-btn primary"
            disabled={busy || !dirty || !appearance}
            onClick={() => void saveDraft()}
          >
            {existing && dirty ? '保存并更新替身' : '保存'}
          </button>
          <button
            type="button"
            className="appearance-btn"
            title="只更改草稿，保存后生效"
            disabled={busy || !appearance || draftIsDefault}
            onClick={() => {
              setNameDraft('')
              setIconDraft({ kind: 'default' })
            }}
          >
            恢复默认名称与图标
          </button>
          {dirty && (
            <button
              type="button"
              className="appearance-btn ghost"
              disabled={busy}
              onClick={discard}
            >
              放弃更改
            </button>
          )}
        </div>
      </div>

      <hr className="appearance-subdivider" />

      <div className="settings-row" data-setting-key="desktopAlias" tabIndex={-1}>
        <div className="settings-label">
          <span>桌面替身</span>
          <span className="settings-description">创建使用当前名称与图标的桌面快捷入口。</span>
        </div>
        <div className="settings-control appearance-stack">
          {alias?.supported && (
            <div className="appearance-buttons">
              {existing && (
                <button type="button" className="appearance-btn" disabled={busy} onClick={reveal}>
                  在 Finder 中显示
                </button>
              )}
              {(!existing || (!dirty && alias.status === 'outdated')) && (
                <button
                  type="button"
                  className="appearance-btn"
                  disabled={busy || !appearance}
                  onClick={() => void commit(dirty ? draft : null, action)}
                >
                  {aliasButton}
                </button>
              )}
            </div>
          )}
          <span className="appearance-meta" data-alias-status={alias?.status}>
            {aliasDescription(
              alias,
              dirty,
              aliasFileName(previewName, defaultName),
              aliasFileName(savedName, defaultName),
            )}
          </span>
        </div>
      </div>

      {error && (
        <div role="alert" className="settings-error">
          {error}
        </div>
      )}
      <p className="settings-description appearance-note">
        在 macOS 安装版中，保存的图标也用于 Dock。将 Studio 保留在 Dock
        后，退出时由系统加载插件继续显示。 Dock 悬停名称、左上角菜单里的应用名和「应用程序」里的
        Studio 保持原样。
      </p>
    </section>
  )
}
