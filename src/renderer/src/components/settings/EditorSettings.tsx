import { useEffect, useRef, useState } from 'react'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import type { AppSettings } from '@shared/ipc/settings'
import {
  EDITOR_FONT_FAMILY_MAX_LENGTH,
  EDITOR_FONT_SIZE_MAX,
  EDITOR_FONT_SIZE_MIN,
} from '@shared/settings-constants'
import { stepEditorFontSize, updateEditorFontSize } from '../../stores/settings-store'
import { Toggle } from '../common/Toggle'
import { SettingsRow, type AppSettingKey } from './SettingsRow'
import './appearance-settings.css'
import './editor-settings.css'

const FONT_PRESETS = [
  {
    id: 'system',
    label: '系统默认（无衬线）',
    summary: '系统默认',
    value: DEFAULT_SETTINGS.editorFontFamily,
  },
  {
    id: 'serif',
    label: '衬线字体（适合阅读）',
    summary: '衬线字体',
    value: '"Songti SC", "Noto Serif CJK SC", Georgia, serif',
  },
  {
    id: 'mono',
    label: '等宽字体（适合代码与源码）',
    summary: '等宽字体',
    value: '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
  },
] as const

const presetOf = (value: string) => FONT_PRESETS.find((preset) => preset.value === value)
const customDraft = (value: string): string =>
  value === DEFAULT_SETTINGS.editorFontFamily ? '' : value

/** 写入失败时错误已进入设置 store，并在页首显示。 */
const ignoreFontSizeError = (): undefined => undefined

interface EditorSettingsProps {
  settings: AppSettings
  update: (partial: Partial<AppSettings>) => void
  onReset: (key: AppSettingKey) => void
}

function FontFamilyControl({
  value,
  onCommit,
}: {
  value: string
  onCommit: (value: string) => void
}): React.ReactElement {
  const [customOpen, setCustomOpen] = useState(false)
  const [draft, setDraft] = useState(() => customDraft(value))
  const [error, setError] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const preset = customOpen ? undefined : presetOf(value)

  // 已保存值变化（提交、恢复默认或重新加载）后，输入框回到已保存值。
  useEffect(() => {
    setCustomOpen(false)
    setDraft(customDraft(value))
    setError(false)
  }, [value])
  useEffect(() => {
    if (customOpen) input.current?.focus()
  }, [customOpen])

  const apply = (): void => {
    const next = draft.trim()
    if (next.length > EDITOR_FONT_FAMILY_MAX_LENGTH) {
      setError(true)
      return
    }
    setError(false)
    if (!next) setCustomOpen(false)
    const target = next || DEFAULT_SETTINGS.editorFontFamily
    if (target !== value) {
      onCommit(target)
      return
    }
    // 与已保存值相同时不会触发上面的同步，这里直接回到已保存状态。
    setCustomOpen(false)
    setDraft(customDraft(value))
  }

  return (
    <div className="settings-control appearance-stack">
      <select
        id="editor-font-preset"
        className="settings-select appearance-field"
        value={preset?.id ?? 'custom'}
        onChange={(event) => {
          const next = FONT_PRESETS.find((item) => item.id === event.target.value)
          setError(false)
          setCustomOpen(!next)
          if (!next) setDraft(customDraft(value))
          else if (next.value !== value) onCommit(next.value)
        }}
      >
        {FONT_PRESETS.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
        <option value="custom">自定义字体族…</option>
      </select>
      {!preset && (
        <>
          <div className="editor-custom-font">
            <input
              ref={input}
              type="text"
              className="settings-input appearance-field"
              aria-label="自定义字体族"
              aria-describedby="editor-font-hint"
              aria-invalid={error}
              placeholder='例如："LXGW WenKai", "PingFang SC", sans-serif'
              spellCheck={false}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setError(false)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                apply()
              }}
            />
            <button type="button" className="appearance-btn" onClick={apply}>
              应用
            </button>
          </div>
          {error ? (
            <span id="editor-font-hint" className="editor-field-error" role="alert">
              字体族长度不能超过 {EDITOR_FONT_FAMILY_MAX_LENGTH} 个字符。
            </span>
          ) : (
            <span id="editor-font-hint" className="appearance-meta">
              输入 CSS 字体族后按 Enter 或点「应用」生效，留空则恢复默认。
            </span>
          )}
        </>
      )}
    </div>
  )
}

function EditorPreview({ settings }: { settings: AppSettings }): React.ReactElement {
  const { editorFontFamily, editorFontSize, editorWordWrap, markdownAutoSave } = settings
  const summary = [
    presetOf(editorFontFamily)?.summary ?? '自定义字体',
    `${editorFontSize}px`,
    editorWordWrap ? '自动换行' : '不换行（横向滚动）',
  ].join(' · ')
  return (
    <div className="editor-preview" role="group" aria-label="编辑器排版实时预览">
      <div className="editor-preview-bar">
        <span>实时预览</span>
        <span>{summary}</span>
      </div>
      <div
        className={`editor-preview-canvas ${editorWordWrap ? 'wrap-on' : 'wrap-off'}`}
        style={{ fontFamily: editorFontFamily, fontSize: editorFontSize }}
        // 关闭换行后需要能用键盘横向滚动。
        tabIndex={editorWordWrap ? undefined : 0}
      >
        <div className="editor-preview-heading"># 周会纪要 · Release Notes 0.3.12</div>
        <div>
          长文本示例：在 Markdown
          正文、源码视图与文本编辑器中修改字体、字号或自动换行后，这里会同步展示实际排版与折行效果，避免来回切换标签页确认观感。
        </div>
        <div className="editor-preview-code">
          {`const status = { autoSave: ${markdownAutoSave}, wordWrap: ${editorWordWrap}, fontSize: ${editorFontSize} };`}
        </div>
      </div>
    </div>
  )
}

function SectionHead({ id, title }: { id: string; title: string }): React.ReactElement {
  return (
    <div className="appearance-section-head">
      <h3 id={id}>{title}</h3>
      <span>立即生效</span>
    </div>
  )
}

/** Studio 设置 › 通用 › 编辑器。栅格与控件样式沿用外观页。 */
export function EditorSettings({
  settings,
  update,
  onReset,
}: EditorSettingsProps): React.ReactElement {
  const fontSize = settings.editorFontSize
  const toggleRow = (
    key: 'editorWordWrap' | 'markdownAutoSave' | 'showHiddenFiles',
    label: string,
    description: string,
  ): React.ReactElement => (
    <SettingsRow settingKey={key} settings={settings} onReset={onReset}>
      <div className="settings-label">
        <span>{label}</span>
        <span id={`editor-${key}-description`} className="settings-description">
          {description}
        </span>
      </div>
      <div className="settings-control appearance-buttons">
        <Toggle
          aria-label={label}
          aria-describedby={`editor-${key}-description`}
          checked={settings[key]}
          onChange={(checked) => update({ [key]: checked })}
        />
      </div>
    </SettingsRow>
  )

  return (
    <div className="appearance-settings editor-settings">
      <div className="appearance-shell">
        <h2 className="appearance-title">编辑器</h2>
        <section className="appearance-section" aria-labelledby="editor-typography">
          <SectionHead id="editor-typography" title="排版与显示" />
          <SettingsRow settingKey="editorFontFamily" settings={settings} onReset={onReset}>
            <div className="settings-label">
              <label htmlFor="editor-font-preset">字体</label>
              <span className="settings-description">
                用于 Markdown 正文、源码和普通文本编辑器。
              </span>
            </div>
            <FontFamilyControl
              value={settings.editorFontFamily}
              onCommit={(editorFontFamily) => update({ editorFontFamily })}
            />
          </SettingsRow>
          <SettingsRow settingKey="editorFontSize" settings={settings} onReset={onReset}>
            <div className="settings-label">
              <span>字号</span>
              <span className="settings-description">
                编辑器正文与源码文字大小（{EDITOR_FONT_SIZE_MIN}–{EDITOR_FONT_SIZE_MAX}px），默认{' '}
                {DEFAULT_SETTINGS.editorFontSize}px。
              </span>
            </div>
            <div className="settings-control appearance-buttons">
              <div className="appearance-stepper">
                <button
                  type="button"
                  aria-label="减小字号"
                  disabled={fontSize <= EDITOR_FONT_SIZE_MIN}
                  onClick={() => void stepEditorFontSize(-1).catch(ignoreFontSizeError)}
                >
                  −
                </button>
                <output aria-live="polite">{fontSize}px</output>
                <button
                  type="button"
                  aria-label="增大字号"
                  disabled={fontSize >= EDITOR_FONT_SIZE_MAX}
                  onClick={() => void stepEditorFontSize(1).catch(ignoreFontSizeError)}
                >
                  +
                </button>
              </div>
              <button
                type="button"
                className="appearance-btn"
                disabled={fontSize === DEFAULT_SETTINGS.editorFontSize}
                onClick={() =>
                  void updateEditorFontSize(DEFAULT_SETTINGS.editorFontSize).catch(
                    ignoreFontSizeError,
                  )
                }
              >
                恢复 {DEFAULT_SETTINGS.editorFontSize}px
              </button>
            </div>
          </SettingsRow>
          {toggleRow('editorWordWrap', '自动换行', '长文本到达编辑区边缘时自动折行显示。')}
          <EditorPreview settings={settings} />
        </section>
        <section className="appearance-section" aria-labelledby="editor-save">
          <SectionHead id="editor-save" title="保存" />
          {toggleRow(
            'markdownAutoSave',
            'Markdown 自动保存',
            '已命名的本地 Markdown 停止输入 1.5 秒后保存。冲突或失败时暂停；未命名文档仅保留草稿。',
          )}
        </section>
        <section className="appearance-section" aria-labelledby="editor-files">
          <SectionHead id="editor-files" title="文件树" />
          {toggleRow(
            'showHiddenFiles',
            '显示隐藏文件',
            '在工作区文件树中显示点号（.）开头的文件和目录，切换后立即刷新当前文件树。',
          )}
        </section>
      </div>
    </div>
  )
}
