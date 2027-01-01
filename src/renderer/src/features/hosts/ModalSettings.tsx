import { useState } from 'react'
import { LOCAL_HOST_ID } from '@shared/hosts'
import { modalGuardrail, type ModalSnapshot } from '@shared/modal-compute'
import { useToastStore } from '../../components/common/Toast'
import { currentTabWorkspace } from '../../stores/tab-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import type { ComputeActions } from './ComputeJobs'
import { HostDialog } from './HostDialog'
import { openHostTerminal } from './host-terminals'
import { hostErrorText } from './hosts-store'
import { modal, selectModalTarget } from './modal-view'

async function billing() {
  const result = await openDefaultBrowserTab(currentTabWorkspace(), {
    initialUrl: 'https://modal.com/settings/usage',
    title: 'Modal 账单',
  })
  if (!result.tabId) throw Error(result.error ?? '未打开 Modal 账单')
}
const terminal = () => openHostTerminal(LOCAL_HOST_ID, '本机')

function Command({ command, busy, run }: ComputeActions & { command: string }) {
  return (
    <div className="modal-command colab-row">
      <code>{command}</code>
      <div className="hosts-buttons">
        <button
          className="hosts-btn"
          onClick={() =>
            run(async () => {
              await copyTextToClipboard(command)
              useToastStore.getState().show('命令已复制', 'success')
            })
          }
        >
          复制命令
        </button>
        <button className="hosts-btn" disabled={busy} onClick={() => run(terminal)}>
          打开本机终端
        </button>
      </div>
    </div>
  )
}

type Props = ComputeActions & { state: ModalSnapshot }
export function ModalSettings({ state, busy, run }: Props) {
  const [editing, edit] = useState(false)
  const [custom, showCustom] = useState(false)
  const [path, setPath] = useState(state.config.cliPath ?? '')
  const { guardrail: guard, defaultProfile } = state.config
  const actions = { busy, run }
  function makeDefault(profile: string) {
    run(async () => {
      await modal({
        action: 'setDefault',
        profile,
        accountRevision: state.profile === profile ? state.accountRevision : undefined,
      })
      useToastStore.getState().show('已验证并设为默认计费工作区', 'success')
    })
  }
  return (
    <section className="hosts-card modal-settings">
      {state.ready && state.profile ? (
        <>
          <div className="hosts-form modal-config">
            <label>
              当前查看的计费工作区（Modal CLI 配置）
              <select
                disabled={busy}
                value={state.profile}
                onChange={(e) => selectModalTarget(e.target.value)}
              >
                {state.profiles.map((name) => (
                  <option value={name} key={name}>
                    {name}
                    {name === state.profile
                      ? ' · ' + state.account + ' (' + state.environment + ')'
                      : ''}
                    {name === defaultProfile
                      ? ' [默认]'
                      : !defaultProfile && name === state.cliDefault
                        ? ' [CLI 默认]'
                        : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="hosts-muted">
              防超额护栏（新任务与 Agent 共享）
              <div className="modal-command colab-row">
                单次 ≤ {guard.maxMinutes} 分钟 · 预算 ≤ ${guard.defaultBudgetUsd}
                <button className="hosts-link" disabled={busy} onClick={() => edit(true)}>
                  调整护栏
                </button>
              </div>
            </div>
            <div className="hosts-buttons">
              {state.profile !== defaultProfile && (
                <button
                  className="hosts-btn"
                  disabled={busy}
                  onClick={() => makeDefault(state.profile!)}
                >
                  设为默认
                </button>
              )}
              <button className="hosts-btn" disabled={busy} onClick={() => run(billing)}>
                查看账单与上限 ↗
              </button>
            </div>
          </div>
          <div className="colab-row hosts-muted modal-meta">
            <span className={guard.spendLimitConfirmed ? 'hosts-ok' : 'hosts-warn'}>
              {guard.spendLimitConfirmed
                ? '✓ 已核对平台 Spend Limit，请按当前工作区复核'
                : '尚未确认平台 Spend Limit，仅用赠额请先设置上限'}
            </span>
            <button className="hosts-link" disabled={busy} onClick={() => run(terminal)}>
              管理 CLI 登录…
            </button>
          </div>
          {state.shared !== false && (
            <div className="hosts-warn">
              {state.shared
                ? '共享工作区成员可能访问上传的数据'
                : '共享状态待核实，请确认上传数据可共享'}
            </div>
          )}
        </>
      ) : state.cliInstalled ? (
        <>
          <h2>
            选择或添加 Modal 计费工作区 <small>新任务与 Agent 默认复用</small>
          </h2>
          <p className="hosts-muted">
            检测到 {state.profiles.length} 个 Profile，请登录或选择默认计费工作区。
          </p>
          {state.profiles.map((name) => (
            <div key={name} className="colab-row colab-instance">
              <b>{name}</b>
              <button className="hosts-btn" disabled={busy} onClick={() => makeDefault(name)}>
                设为默认并验证
              </button>
            </div>
          ))}
          <Command {...actions} command="modal token new --profile my-workspace" />
        </>
      ) : (
        <>
          <h2>
            快速配置（两步完成） <small>令牌留在本机 ~/.modal.toml，不进入项目或对话</small>
          </h2>
          <p>第 1 步 · 安装 Modal Python CLI</p>
          <Command {...actions} command="uv tool install modal==1.7.1" />
          <p>第 2 步 · 登录 Modal 工作区并配置平台预算上限</p>
          <Command {...actions} command="modal token new" />
        </>
      )}
      <div className="colab-row hosts-muted">
        {!state.ready && (
          <button className="hosts-btn" disabled={busy} onClick={() => run(billing)}>
            打开 Modal 预算设置
          </button>
        )}
        <button className="hosts-link" disabled={busy} onClick={() => showCustom(!custom)}>
          手动指定 CLI 路径…
        </button>
      </div>
      {custom && (
        <div className="hosts-form">
          <label className="full">
            自定义 modal 可执行文件绝对路径（留空恢复自动检测）
            <input
              disabled={busy}
              value={path}
              placeholder="/opt/homebrew/bin/modal"
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <small className="hosts-muted">
            仅选择可信的 Python 环境入口，支持 PATH 和 ~/.local/bin/modal。
          </small>
          <button
            className="hosts-btn"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await modal({ action: 'setCli', cliPath: path.trim() || undefined })
                showCustom(false)
              })
            }
          >
            保存路径并检测
          </button>
        </div>
      )}
      {editing && <GuardrailDialog {...{ state, busy, run }} close={() => edit(false)} />}
    </section>
  )
}

function GuardrailDialog({ state, busy, run, close }: Props & { close: () => void }) {
  const initial = state.config.guardrail
  const [minutes, setMinutes] = useState(String(initial.maxMinutes))
  const [budget, setBudget] = useState(String(initial.defaultBudgetUsd))
  const [confirmed, setConfirmed] = useState(initial.spendLimitConfirmed)
  const guard = {
    maxMinutes: Number(minutes),
    defaultBudgetUsd: Number(budget),
    spendLimitConfirmed: confirmed,
  }
  const [error, setError] = useState('')
  const [accountRevision] = useState(state.accountRevision)
  const sameAccount = state.ready && !!accountRevision && accountRevision === state.accountRevision
  const valid = sameAccount && /^\d+$/.test(minutes) && modalGuardrail.safeParse(guard).success
  return (
    <HostDialog
      title="默认护栏与 Agent 策略"
      busy={busy}
      close={close}
      footer={
        <>
          <button disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || !valid}
            type="submit"
            form="modal-guardrail"
          >
            保存设置
          </button>
        </>
      }
    >
      <form
        id="modal-guardrail"
        className="hosts-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || !state.profile || busy) return
          run(async () => {
            try {
              await modal({
                action: 'setGuardrail',
                profile: state.profile!,
                accountRevision,
                guardrail: guard,
              })
              close()
            } catch (e) {
              setError(hostErrorText(e))
            }
          })
        }}
      >
        <label>
          默认最长运行时间（分钟）
          <input
            data-autofocus
            required
            disabled={busy}
            type="number"
            min="1"
            max="60"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
          />
        </label>
        <label>
          默认单次 GPU 预算上限（美元）
          <input
            required
            disabled={busy}
            type="number"
            min="0.05"
            max="100"
            step="any"
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
        <label className="full modal-check">
          <input
            type="checkbox"
            disabled={busy}
            checked={guard.spendLimitConfirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          我已在 Modal 控制台核对或设置 Workspace Spend Limit
        </label>
        <div className="full hosts-notice">
          本机默认值同时用于新建任务与 Agent 的 modal_run_job。核对标记不会修改平台扣费上限。
        </div>
        {!valid && (
          <p role="alert" className="hosts-warn full">
            {sameAccount
              ? '时长须为 1–60 的整数，预算须为 0.05–100 美元'
              : '计费工作区已变化，请重新核对'}
          </p>
        )}
        {error && (
          <p role="alert" className="hosts-error full">
            {error}
          </p>
        )}
      </form>
    </HostDialog>
  )
}
