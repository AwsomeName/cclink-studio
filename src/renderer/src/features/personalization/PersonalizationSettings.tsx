import { useEffect, useState } from 'react'
import { WORKBENCH_NAME_MAX_LENGTH, type DesktopAliasState } from '@shared/ipc/personalization'
import { DefaultStudioLogo } from '../../components/loading/DefaultStudioLogo'
import { useToastStore } from '../../components/common/Toast'
import { usePersonalizationStore } from './personalization-store'
import './personalization.css'

type IconDraft = { kind: 'default' } | { kind: 'draft'; draftId: string; previewDataUrl: string }

function aliasDescription(alias: DesktopAliasState | null): string {
  if (!alias) return '正在检查桌面替身…如果 macOS 询问是否允许访问桌面文件夹，请选择允许。'
  if (!alias.supported) return alias.reason ?? '当前环境不支持桌面替身。'
  switch (alias.status) {
    case 'none':
      return '在桌面放一个 macOS 替身，用上面的名称和图标，双击打开当前这份 Studio。'
    case 'synced':
      return `已创建「${alias.fileName}」。之后修改名称或图标，它会一起更新。`
    case 'outdated':
      return `「${alias.fileName}」和当前设置不一致，点右侧按钮更新。`
    case 'missing':
      return '之前创建的替身已被删除，可以重新创建。'
  }
}

export function PersonalizationSettings(): React.ReactElement {
  const appearance = usePersonalizationStore((state) => state.appearance)
  const alias = usePersonalizationStore((state) => state.alias)
  const load = usePersonalizationStore((state) => state.load)
  const loadAlias = usePersonalizationStore((state) => state.loadAlias)
  const save = usePersonalizationStore((state) => state.save)
  const createDesktopAlias = usePersonalizationStore((state) => state.createDesktopAlias)
  const showToast = useToastStore((state) => state.show)
  /** null＝没有改动，显示已保存的值 */
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [iconDraft, setIconDraft] = useState<IconDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void load()
    void loadAlias()
    // 用户可能刚在 Finder 里删除或改名，回到窗口时重新检查。
    const refresh = (): void => void loadAlias()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load, loadAlias])

  const savedName = appearance?.name ?? ''
  const savedIcon = appearance?.iconDataUrl ?? null
  const name = nameDraft ?? savedName
  const icon =
    iconDraft === null ? savedIcon : iconDraft.kind === 'draft' ? iconDraft.previewDataUrl : null
  const dirty =
    name.trim() !== savedName ||
    iconDraft?.kind === 'draft' ||
    (iconDraft?.kind === 'default' && savedIcon !== null)
  const customized = Boolean(savedName || savedIcon)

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

  const commit = (input: Parameters<typeof save>[0], message: string): void =>
    void run(async () => {
      const result = await save(input)
      if (!result.success) throw new Error(result.error ?? '保存失败')
      setNameDraft(null)
      setIconDraft(null)
      if (result.warning) setError(result.warning)
      else showToast(message, 'success')
    })

  const createAlias = (): void =>
    void run(async () => {
      const updating = alias?.status === 'outdated'
      const result = await createDesktopAlias()
      if (!result.success) throw new Error(result.error ?? '桌面替身创建失败')
      showToast(updating ? '桌面替身已更新' : '已在桌面创建替身', 'success')
    })

  const reveal = (): void =>
    void run(async () => {
      const result = await window.cclinkStudio.personalization.revealDesktopAlias()
      if (!result.success) {
        await loadAlias()
        throw new Error(result.error ?? '没有找到替身')
      }
    })

  return (
    <section className="settings-section personalization-settings">
      <h3>工作台个性化</h3>
      <div className="settings-group">
        <div className="settings-row">
          <div className="personalization-preview" aria-label="预览">
            {icon ? <img src={icon} alt="" /> : <DefaultStudioLogo size={64} />}
            <strong>{name.trim() || 'CCLink Studio'}</strong>
            {dirty && <small>未保存</small>}
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <label htmlFor="workbench-name">名称</label>
            <span className="settings-description">
              用在启动页、工作台顶部和窗口标题。留空使用默认名称。
            </span>
          </div>
          <div className="settings-control">
            <input
              id="workbench-name"
              className="settings-input personalization-name"
              type="text"
              value={name}
              maxLength={WORKBENCH_NAME_MAX_LENGTH}
              placeholder="CCLink Studio"
              disabled={busy}
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <span>图标</span>
            <span className="settings-description">
              照片会裁成圆角方形，带透明背景的图片保持原样。图片只保存在本机。
            </span>
          </div>
          <div className="settings-control personalization-actions">
            <button type="button" disabled={busy} onClick={choose}>
              选择图片…
            </button>
            {icon && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setIconDraft({ kind: 'default' })}
              >
                用默认图标
              </button>
            )}
          </div>
        </div>
        <div className="settings-row personalization-commit">
          <div className="personalization-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || !dirty}
              onClick={() =>
                commit(
                  {
                    name,
                    icon:
                      iconDraft === null
                        ? { kind: 'keep' }
                        : iconDraft.kind === 'draft'
                          ? { kind: 'draft', draftId: iconDraft.draftId }
                          : { kind: 'default' },
                  },
                  '个性化设置已保存',
                )
              }
            >
              保存
            </button>
            <button
              type="button"
              disabled={busy || (!customized && !dirty)}
              onClick={() =>
                commit({ name: '', icon: { kind: 'default' } }, '已恢复默认名称和图标')
              }
            >
              恢复默认
            </button>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <span>桌面替身</span>
            <span className="settings-description" data-alias-status={alias?.status}>
              {aliasDescription(alias)}
            </span>
          </div>
          <div className="settings-control personalization-actions">
            {alias?.supported && (alias.status === 'synced' || alias.status === 'outdated') && (
              <button type="button" disabled={busy} onClick={reveal}>
                在 Finder 中显示
              </button>
            )}
            {alias?.status !== 'synced' && (
              <button type="button" disabled={busy || !alias?.supported} onClick={createAlias}>
                {alias?.status === 'outdated' ? '更新桌面替身' : '一键创建桌面替身'}
              </button>
            )}
          </div>
        </div>
      </div>
      {error && (
        <div role="alert" className="settings-error">
          {error}
        </div>
      )}
      <p className="settings-description">
        在 macOS 上，Studio 运行时 Dock 会显示自定义图标。退出后固定在 Dock 的图标、Dock
        悬停名称、左上角菜单里的应用名，以及「应用程序」里的 Studio 仍是原来的样子，这些由 macOS
        按应用包显示，不能在应用内修改。
      </p>
    </section>
  )
}
