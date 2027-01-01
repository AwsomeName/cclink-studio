import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GitHubPrivateRepositorySummary } from '@shared/ipc/git-backup'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useToastStore } from '../../components/common/Toast'
import { ProjectDownload } from '../project-sync/ProjectDownload'
import { openPersonalSpace, useFixedSpacesStore } from './fixed-spaces-store'
import { changeCompanyFolder, useCompanyPrompt } from './company-folder-switch'
import './fixed-spaces.css'
import './company-folder.css'

const closePage = () => useFixedSpacesStore.setState({ setup: null })
function useReturnFocus(visible: boolean) {
  useEffect(() => {
    if (!visible) return
    const previous = document.activeElement
    const generation = useWorkspaceStore.getState().generation
    return () => {
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        generation === useWorkspaceStore.getState().generation
      )
        previous.focus({ preventScroll: true })
    }
  }, [visible])
}

export function CompanyFolder({ suspended = false }: { suspended?: boolean }) {
  const page = useFixedSpacesStore((s) => s.setup)
  const path = useFixedSpacesStore((s) => s.spaces?.company?.workspacePath)
  const { busy, prompt } = useCompanyPrompt()
  const visible = !!page && !suspended
  const main = useRef<HTMLElement>(null)
  useReturnFocus(visible)
  useFloatingSurfaceRegistration(visible)
  useEscapeDismiss(visible && !busy, closePage)
  useEffect(() => {
    if (!visible) return
    main.current?.focus()
    return useWorkspaceStore.subscribe((next, prev) => {
      if (next.generation !== prev.generation) closePage()
    })
  }, [visible])
  const missing = page?.error && /^(?:ENOENT|找不到文件夹)|^Error: ENOENT/.test(page.error)
  return (
    <>
      {visible && (
        <main className="company-folder-page" ref={main} tabIndex={-1} aria-label="我的公司">
          <div className="company-folder-sidebar">
            <strong>我的公司</strong>
            <p>
              {page.error
                ? '原来的公司文件夹暂时不可用。请重新选择文件夹或从 GitHub 下载。'
                : '尚未设置公司文件夹。请在右侧选择新建、打开本机文件夹或从 GitHub 下载。'}
            </p>
          </div>
          <section>
            <div className="company-folder-tab">
              {page.error ? '恢复公司文件夹' : '开始使用我的公司'}
              <button aria-label="关闭公司引导" disabled={busy} onClick={closePage}>
                ×
              </button>
            </div>
            <div className="workspace-settings-form">
              <h2>
                {page.error
                  ? missing
                    ? '找不到原来的公司文件夹'
                    : '原文件夹暂时不可用'
                  : '开始使用我的公司'}
              </h2>
              <p className="muted">
                {page.error
                  ? missing
                    ? '原文件夹可能已移动、重命名，或外接硬盘未连接。不会自动新建空公司。'
                    : page.error
                  : '选择一个文件夹来存放业务、账目、客户与推广资料。'}
              </p>
              {page.error ? (
                <div className="workspace-settings-group">
                  <span className="muted">原来的文件夹路径</span>
                  <p className="fixed-space-path">{path}</p>
                  <div className="workspace-form-actions">
                    <button
                      disabled={busy}
                      className="primary"
                      onClick={() => void changeCompanyFolder('pick')}
                    >
                      重新选择文件夹
                    </button>
                    <button disabled={busy} onClick={() => void changeCompanyFolder('download')}>
                      从 GitHub 下载
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        closePage()
                        void openPersonalSpace().catch((e) =>
                          useToastStore.getState().show(String(e), 'error'),
                        )
                      }}
                    >
                      返回我的空间
                    </button>
                  </div>
                </div>
              ) : (
                (
                  [
                    ['create', '新建公司', '在默认位置（~/CCLink Studio/我的公司）创建公司资料'],
                    ['pick', '选择本机文件夹', '打开电脑上已有的公司文件夹，或在指定文件夹中开始'],
                    ['download', '从 GitHub 下载', '取回已同步到 GitHub 的公司记录和账目'],
                  ] as const
                ).map(([action, label, hint]) => (
                  <div key={action} className="workspace-settings-group company-folder-choice">
                    <div>
                      <strong>{label}</strong>
                      <p className="muted">{hint}</p>
                    </div>
                    <button
                      disabled={busy}
                      className={action === 'create' ? 'primary' : ''}
                      onClick={() => void changeCompanyFolder(action)}
                    >
                      {label}
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </main>
      )}
      {prompt && <FolderPrompt key={prompt.kind} prompt={prompt} />}
    </>
  )
}
function FolderPrompt({
  prompt,
}: {
  prompt: NonNullable<ReturnType<typeof useCompanyPrompt.getState>['prompt']>
}) {
  const { answer, candidate, downloaded, kind, work, message } = prompt
  const [repo, setRepo] = useState<GitHubPrivateRepositorySummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [save, setSave] = useState(true)
  const [stop, setStop] = useState(false)
  const [name, setName] = useState(candidate?.workspacePath.split('/').pop() || '我的公司')
  const panel = useRef<HTMLDivElement>(null)
  useReturnFocus(true)
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(!busy, () => answer())
  useEffect(() => {
    const node = panel.current
    ;(node?.querySelector<HTMLElement>('input:not([readonly]),button.primary') ?? node)?.focus()
  }, [repo])
  const nonempty = downloaded || candidate?.hasFiles
  const title =
    kind === 'download'
      ? '从 GitHub 下载'
      : kind === 'error'
        ? '无法使用这个文件夹'
        : work
          ? '切换到「' + message + '」前，先处理当前项目'
          : downloaded
            ? '下载的文件夹里没有公司资料'
            : !candidate
              ? '新建公司'
              : nonempty
                ? '这个文件夹里没有公司资料'
                : '要在这里新建公司吗？'
  return createPortal(
    <div className="fixed-space-overlay">
      <div
        className="fixed-space-dialog company-folder-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={panel}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          const controls = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(
              'button:enabled,input:enabled,select:enabled,a[href]',
            ),
          ]
          const first = controls[0],
            last = controls.at(-1)
          if (e.shiftKey && (e.target === first || e.target === panel.current)) {
            e.preventDefault()
            last?.focus()
          } else if (!e.shiftKey && e.target === last) {
            e.preventDefault()
            first?.focus()
          }
        }}
      >
        <header>
          <h2>{title}</h2>
          <button disabled={busy} aria-label="关闭" onClick={() => answer()}>
            ×
          </button>
        </header>
        {kind === 'download' ? (
          <>
            <p>Studio 项目同步会带回公司记录和账目。手动 Git 仓库默认不含这些数据。</p>
            {repo && (
              <button disabled={busy} onClick={() => setRepo(null)}>
                选择其他仓库
              </button>
            )}
            <ProjectDownload
              chosen={repo}
              setChosen={setRepo}
              onBusy={setBusy}
              onOpened={() => {
                answer()
                closePage()
              }}
              onDownloaded={(path) => answer({ action: 'continue', path })}
            />
          </>
        ) : (
          <>
            {candidate && (
              <p className="fixed-space-path">
                {downloaded ? '已下载的文件夹保留在 ' : ''}
                {candidate.workspacePath}
              </p>
            )}
            {kind === 'error' && <p role="alert">{message} 当前公司未更改。</p>}
            {kind === 'create' && (
              <>
                {nonempty && (
                  <p>
                    {downloaded
                      ? '手动 Git 仓库默认不含公司记录和账目。'
                      : '这里已有文件，可能选错了文件夹。请核对后再新建。'}
                  </p>
                )}
                {candidate?.relatedData && (
                  <p role="alert">
                    已有
                    {candidate.relatedData === 'both'
                      ? '账目和原稿'
                      : candidate.relatedData === 'ledger'
                        ? '账目'
                        : '原稿'}
                    ，原有资料会保留。
                  </p>
                )}
                <label className="fixed-space-name">
                  公司名称
                  <input
                    aria-label="新公司名称"
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {!candidate && <p>保存位置　~/CCLink Studio/我的公司</p>}
              </>
            )}
            {work && (
              <>
                {(work.settingsDirty || !!work.files.length) && (
                  <fieldset>
                    <legend>
                      未保存内容（{work.files.length + Number(work.settingsDirty)} 份）
                    </legend>
                    <p>
                      {[
                        ...(work.settingsDirty ? ['项目设置'] : []),
                        ...work.files.map((path) =>
                          path.startsWith('virtual:') ? '未命名文档' : path.split('/').pop(),
                        ),
                      ].join('、')}
                    </p>
                    <label>
                      <input
                        type="radio"
                        name="save"
                        checked={save}
                        onChange={() => setSave(true)}
                      />
                      保存并继续
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="save"
                        checked={!save}
                        onChange={() => setSave(false)}
                      />
                      不保存
                    </label>
                    <p>
                      不保存时不写回原文件，编辑器草稿仍留在原项目。
                      {work.settingsDirty && '项目设置的修改将放弃。'}
                    </p>
                  </fieldset>
                )}
                {!!work.tasks.length && (
                  <fieldset>
                    <legend>后台任务</legend>
                    <p>{work.tasks.join('、')}</p>
                    <label>
                      <input
                        type="radio"
                        name="task"
                        checked={!stop}
                        onChange={() => setStop(false)}
                      />
                      保留后台运行
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="task"
                        checked={stop}
                        onChange={() => setStop(true)}
                      />
                      停止后台任务
                    </label>
                    {stop && (
                      <p>
                        切换成功后停用计划、停止会话运行并归档待处理网页事务。撤销不会自动恢复。
                      </p>
                    )}
                  </fieldset>
                )}
                {!!work.work.terminals.length && <p>终端保持运行。</p>}
                {!!work.services.length && (
                  <p role="alert">
                    托管服务（{work.services.join('、')}
                    ）失去最后一个持有者后会停止，撤销不会自动恢复。
                  </p>
                )}
                {(work.warning || work.work.errors.length > 0) && (
                  <p role="alert">
                    {work.warning} {work.work.errors.join('，')}
                    未核实的任务不清理，只有原公司持有的服务会停止。
                  </p>
                )}
              </>
            )}
            <footer>
              <button onClick={() => answer()}>取消</button>
              {kind === 'create' && nonempty && (
                <>
                  <button
                    className="primary"
                    onClick={() => answer({ action: downloaded ? 'download' : 'pick' })}
                  >
                    {downloaded ? '选择其他仓库' : '重新选择'}
                  </button>
                  {downloaded && (
                    <button onClick={() => answer({ action: 'pick' })}>选择本机文件夹</button>
                  )}
                </>
              )}
              {kind === 'create' && (
                <button
                  className={nonempty ? '' : 'primary'}
                  disabled={!name.trim()}
                  onClick={() => answer({ action: 'continue', name: name.trim() })}
                >
                  {downloaded ? '仍在这里新建公司' : candidate ? '在这里新建公司' : '创建并打开'}
                </button>
              )}
              {work && (
                <button
                  className="primary"
                  onClick={() => answer({ action: 'continue', save, stop })}
                >
                  {work.settingsDirty || work.files.length
                    ? (save ? '保存' : '不保存') + '并继续'
                    : stop
                      ? '停止后台任务并切换'
                      : '继续切换'}
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
