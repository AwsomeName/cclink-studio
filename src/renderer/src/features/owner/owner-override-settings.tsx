import { useState, type ReactNode } from 'react'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { RUNTIME_STATUS } from '../../components/settings/compute-slots/compute-slots-view'
import {
  deskSlot,
  ownerLocalSlots,
  ownerSlotId,
  type OwnerPreferencesView,
  OWNER_SLOT_NEEDS_STUDIO_TOOLS,
} from '@shared/ipc/owner-preferences'
import { effectiveWorkRuntime, type BotSettingChange } from '@shared/owner/overrides'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwnerProfiles } from './owner-profiles-store'
import { slotTitle } from './owner-slots'

type Group = 'runtime' | 'affair' | 'security' | 'notifications'
const enabled = (value: boolean) => (value ? '开启' : '关闭')

function TextSetting({
  label,
  value,
  multiline,
  numeric,
  save,
}: {
  label: string
  value: string
  multiline?: boolean
  numeric?: boolean
  save: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const props = {
    'aria-label': label,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(e.target.value),
  }
  return (
    <>
      {multiline ? (
        <textarea {...props} rows={2} placeholder="每行一个项目相对子目录" />
      ) : (
        <input
          {...props}
          type={numeric ? 'number' : 'text'}
          min={numeric ? 1 : undefined}
          max={numeric ? 200 : undefined}
          placeholder={numeric ? undefined : '例如 调研/周报'}
        />
      )}
      <button
        disabled={draft === value || (!multiline && !draft.trim())}
        onClick={() => save(draft.trim())}
      >
        保存
      </button>
    </>
  )
}

export function OwnerOverrideSettings({
  p,
  prefs,
  group,
}: {
  p: OwnerProfile
  prefs?: OwnerPreferencesView | null
  group: Group
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const board = useRuntimeQuotaStore((s) => s.board)
  const rt = p.runtimeOverride
  const af = p.affairOverride
  async function save(change: BotSettingChange) {
    setError('')
    setBusy(true)
    try {
      await useOwnerProfiles.getState().setSetting(p.id, change)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  function row(
    key: BotSettingChange['key'],
    label: string,
    own: unknown,
    global: string,
    control: ReactNode,
  ) {
    return (
      <div key={key} className="own-override-row" data-setting={key}>
        <div>
          <b>{label}</b>{' '}
          <small>{own === undefined ? '继承全局（' + global + '）' : '已覆写'}</small>
        </div>
        <div>
          {control}{' '}
          {own !== undefined && (
            <button onClick={() => void save({ key, value: null })}>恢复继承</button>
          )}
        </div>
      </div>
    )
  }
  function checkbox(label: string, value: boolean, change: (value: boolean) => void) {
    return (
      <label>
        <input
          aria-label={label}
          type="checkbox"
          checked={value}
          onChange={(e) => change(e.target.checked)}
        />{' '}
        {enabled(value)}
      </label>
    )
  }
  function slots(
    label: string,
    value: string,
    change: (v: string) => void,
    options: { backup?: boolean; first?: string; desk?: boolean } = {},
  ) {
    return (
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {options.backup && <option value="">不用备选</option>}
        {ownerLocalSlots
          .filter((s) => s !== options.first)
          .map((slot) => {
            const [nodeId, runtimeId] = slot.split('/')
            const runtime = board?.nodes
              .find((n) => n.nodeId === nodeId)
              ?.runtimes.find((r) => r.runtimeId === runtimeId)
            const disabled = options.desk && !deskSlot.safeParse(slot).success
            return (
              <option key={slot} value={slot} disabled={disabled}>
                {slotTitle(slot)} ·{' '}
                {disabled
                  ? '仅支持纯文本交办'
                  : runtime
                    ? RUNTIME_STATUS[runtime.status].label
                    : '尚无状态'}
              </option>
            )
          })}
        {board?.nodes
          .filter((n) => n.source !== 'local')
          .flatMap((n) =>
            n.runtimes.map((r) => (
              <option
                disabled
                key={ownerSlotId(n.nodeId, r.runtimeId)}
                value={ownerSlotId(n.nodeId, r.runtimeId)}
              >
                {r.name} · {n.name} · {OWNER_SLOT_NEEDS_STUDIO_TOOLS}
              </option>
            )),
          )}
      </select>
    )
  }
  let body: ReactNode
  if (group === 'security' || group === 'notifications') {
    const security = group === 'security'
    const key = security ? 'confirmAfterExternalRead' : 'doNotDisturb'
    const label = security ? '读过外来内容后，本次运行改为逐项确认' : '单 Bot 免打扰'
    body = (
      <>
        {row(
          key,
          label,
          p[key],
          '关闭',
          checkbox(label, !!p[key], (value) => void save({ key, value })),
        )}
        <small>
          {security
            ? '本轮传入的网页或文件资料、已放行的读取工具，以及可能读取资料的命令都计入。后续每次写入或运行命令均需单独确认。'
            : '隐藏主聊天顶部阻塞条，左栏与看板改为弱提示。状态栏仍汇总所有待处理交办。'}
        </small>
      </>
    )
  } else if (!prefs) return null
  else if (group === 'runtime') {
    const desk = rt?.desk ?? prefs.deskSlot
    body = (
      <>
        {row(
          'desk',
          '主聊天默认运行时',
          rt?.desk,
          slotTitle(prefs.deskSlot),
          slots(
            '主聊天默认运行时',
            desk,
            (v) => void save({ key: 'desk', value: deskSlot.parse(v) }),
            { desk: true },
          ),
        )}
        {(['coordinate', 'research'] as const).map((type) => {
          const label = type === 'coordinate' ? '统筹' : '检索取证'
          const global = prefs.runtimes[type]
          const selected = effectiveWorkRuntime(
            type,
            { slots: global, fixed: prefs.runtimeFixed[type] },
            rt,
          )
          const first = `${type}First` as const,
            backups = `${type}Backups` as const,
            fixed = `${type}Fixed` as const
          return (
            <div key={type}>
              {row(
                first,
                label + '首选',
                rt?.[first],
                slotTitle(global[0]),
                slots(
                  label + '首选',
                  selected.slots[0],
                  (value) => void save({ key: first, value }),
                ),
              )}
              {row(
                backups,
                label + '备选',
                rt?.[backups],
                global.slice(1).map(slotTitle).join(' → ') || '不用备选',
                slots(
                  label + '备选',
                  selected.slots[1] ?? '',
                  (v) => void save({ key: backups, value: v ? [v] : [] }),
                  { backup: true, first: selected.slots[0] },
                ),
              )}
              {row(
                fixed,
                label + '固定使用首选',
                rt?.[fixed],
                enabled(prefs.runtimeFixed[type]),
                checkbox(
                  label + '固定使用首选',
                  selected.fixed,
                  (value) => void save({ key: fixed, value }),
                ),
              )}
            </div>
          )
        })}
        <small>
          新会话采用这里的默认值。继承的备选与首选相同时只尝试一次。单件交办指定算力位后固定使用指定项。
        </small>
      </>
    )
  } else {
    const limit = af?.webLimit ?? prefs.webLimit
    body = (
      <>
        {row(
          'webLimit',
          '每件交办联网上限',
          af?.webLimit,
          prefs.webLimit + ' 次',
          <TextSetting
            key={limit}
            numeric
            label="每件交办联网上限"
            value={String(limit)}
            save={(v) => void save({ key: 'webLimit', value: Number(v) })}
          />,
        )}
        {(
          [
            ['github', '官方 GitHub 仓库'],
            ['docs', '官方文档站'],
            ['thirdParty', '论文与第三方博客'],
          ] as const
        ).map(([key, label]) =>
          row(
            key,
            label,
            af?.[key],
            enabled(prefs.sources[key]),
            checkbox(label, af?.[key] ?? prefs.sources[key], (value) => void save({ key, value })),
          ),
        )}
        {row(
          'writableSubdirs',
          '默认可写子目录建议',
          af?.writableSubdirs,
          '无',
          <TextSetting
            key={JSON.stringify(af?.writableSubdirs)}
            multiline
            label="默认可写子目录建议"
            value={af?.writableSubdirs?.join('\n') ?? ''}
            save={(v) =>
              void save({
                key: 'writableSubdirs',
                value: v
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />,
        )}
        <small>来源和可写目录只预填新交办的约定草稿，由你逐件确认后生效。</small>
        {row(
          'saveSubdir',
          '新事务保存位置子目录',
          af?.saveSubdir,
          prefs.saveLocation.path,
          <TextSetting
            key={af?.saveSubdir ?? ''}
            label="新事务保存位置子目录"
            value={af?.saveSubdir ?? ''}
            save={(value) => void save({ key: 'saveSubdir', value })}
          />,
        )}
        {af?.saveSubdir && (
          <small>
            保存位置 · {prefs.saveLocation.path}/{af.saveSubdir}
          </small>
        )}
        {prefs.saveLocation.error && <small role="alert">{prefs.saveLocation.error}</small>}
      </>
    )
  }
  return (
    <fieldset className="own-override-fields" disabled={busy}>
      {body}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}
