import { useEffect, useMemo, useState } from 'react'
import { nextVideoFolder } from '@shared/media-production/video-creation'
import { parseProjectFolder } from '@shared/media-production/media-project-schema'
import { isVideoFileExtension } from '@shared/file-types'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import type { Tab } from '../../types'
import {
  chooseMaterial,
  openVideo,
  shortPath,
  useVideoRail,
  VideoTargets,
} from './video-navigation'
import './video-studio.css'

type Draft = NonNullable<NonNullable<Tab['mediaProject']>['draft']>
const blank: Draft = {
  mode: 'home',
  title: '',
  parent: '视频',
  video: '',
  materials: [],
  outline: '',
  platforms: ['bilibili', 'douyin', 'wechat-video'],
  mutedCopy: true,
}
const fileName = (path: string) => path.split('/').pop() ?? path

export function VideoStartPage({ tabId, root }: { tabId: string; root: string }) {
  const { rail, projects } = useVideoRail(root)
  const draft = useTabStore((s) => s.tabs.find((t) => t.id === tabId)?.mediaProject?.draft) ?? blank
  const { mode, title, parent, video, materials, outline, platforms, mutedCopy } = draft
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [videos, setVideos] = useState<string[]>([])
  const [entries, setEntries] = useState<string[]>([])
  const update = (patch: Partial<Draft>) => {
    setError('')
    useTabStore.setState((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && t.mediaProject
          ? { ...t, mediaProject: { ...t.mediaProject, draft: { ...draft, ...patch } } }
          : t,
      ),
    }))
  }
  useEffect(() => {
    let cancelled = false
    void Promise.all(
      [root + '/录屏', root].map((dir) => window.cclinkStudio.fs.readDir(dir).catch(() => [])),
    ).then((folders) => {
      if (!cancelled)
        setVideos(
          folders
            .flat()
            .filter(
              (item) =>
                item.type === 'file' && isVideoFileExtension('.' + item.name.split('.').pop()),
            )
            .map((item) => item.path)
            .sort()
            .reverse()
            .slice(0, 12),
        )
    })
    return () => {
      cancelled = true
    }
  }, [root])
  const directory = useMemo(() => {
    try {
      return { path: parseProjectFolder(parent) }
    } catch (e) {
      return { error: String(e instanceof Error ? e.message : e) }
    }
  }, [parent])
  useEffect(() => {
    const path = directory.path
    setEntries([])
    if (!path) return
    let cancelled = false
    const timer = setTimeout(
      () =>
        void window.cclinkStudio.fs
          .readDir(root + '/' + path)
          .then((rows) => {
            if (!cancelled) setEntries(rows.map((row) => path + '/' + row.name))
          })
          .catch(() => {}),
      180,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [root, directory])
  const used = new Set(
    [...entries, ...(projects ?? []).map((p) => p.location?.relativeDirectory ?? '')].map((p) =>
      p.normalize().toLowerCase(),
    ),
  )
  const path = directory.path
    ? nextVideoFolder(directory.path, title, (k) => used.has(k.normalize().toLowerCase()))
    : ''
  const selectVideo = (path: string) =>
    update({
      mode: 'footage',
      video: path,
      title:
        title && title !== fileName(video).replace(/\.[^.]+$/, '')
          ? title
          : fileName(path)
              .replace(/\.[^.]+$/, '')
              .slice(0, 120),
    })
  const pick = async (onlyVideo = false) => {
    const choice = await chooseMaterial(root, onlyVideo)
    if (!choice) return
    if (
      onlyVideo ||
      (!video && mode !== 'outline' && isVideoFileExtension('.' + choice.split('.').pop()))
    )
      selectVideo(choice)
    else update({ materials: [...new Set([...materials, choice])] })
  }
  const chooseParent = async () => {
    const selection = await window.cclinkStudio.dialog.showOpenDialog({
      title: '选择项目内的父目录',
      selectDirectory: true,
      defaultPath: root,
    })
    const folder = selection.filePaths[0]
    if (selection.canceled || !folder) return
    if (!folder.startsWith(root + '/')) return setError('请选择当前项目内的子目录')
    update({ parent: folder.slice(root.length + 1) })
  }
  const sections = outline
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const create = async () => {
    if (!directory.path || busy) return
    setBusy(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.create({
        workspacePath: root,
        title,
        parent: directory.path,
        materials: mode === 'outline' ? inputs : materials,
        platforms,
        mutedCopy,
        start:
          mode === 'footage' ? { kind: 'footage', path: video } : { kind: 'outline', sections },
      })
      if (!result.success) return setError(result.error.message)
      const tabs = useTabStore.getState()
      if (tabs.activeTabId === tabId) openVideo(root, result.project)
      if (tabs.tabs.some((t) => t.id === tabId)) tabs.closeTab(tabId)
      void useFsStore.getState().refreshWorkspace()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const inputs = [...new Set([video, ...materials].filter(Boolean))]
  return (
    <div className="video-studio">
      {rail(
        <>
          <p className="video-hint">草稿 · 尚未建目录</p>
          <VideoTargets options={draft} update={update} />
          <section>
            <h4>
              输入素材<button onClick={() => void pick()}>＋ 添加</button>
            </h4>
            {inputs.map((path) => (
              <div key={path} className="video-resource">
                <span title={path}>
                  {fileName(path)}
                  <small>{path.startsWith(root + '/') ? '引用' : '待归档'}</small>
                </span>
                <button
                  aria-label="移除"
                  onClick={() =>
                    update({
                      video: video === path ? '' : video,
                      materials: materials.filter((p) => p !== path),
                    })
                  }
                >
                  ×
                </button>
              </div>
            ))}
            {!inputs.length && <small>从当前项目或本机选取</small>}
          </section>
        </>,
      )}
      <header>
        <div>
          {mode !== 'home' && <button onClick={() => update({ mode: 'home' })}>← 返回</button>}{' '}
          <strong>视频创作</strong>
        </div>
        <small>{fileName(root)}</small>
      </header>
      <main>
        <div className="video-page">
          {mode === 'home' ? (
            <>
              <h2>新建或打开视频工程</h2>
              <div className="video-choices">
                <button onClick={() => update({ mode: 'footage' })}>
                  <b>从原始素材加工</b>
                  <span>选择录屏或本机视频，保留原片开始剪辑</span>
                  <em>选择视频 →</em>
                </button>
                <button onClick={() => update({ mode: 'outline' })}>
                  <b>从零开始</b>
                  <span>先写大纲，再逐段配口播与画面</span>
                  <em>写大纲 →</em>
                </button>
              </div>
              <h3>打开已有工程</h3>
              {projects?.map((p) => (
                <button className="video-existing" key={p.id} onClick={() => openVideo(root, p)}>
                  <span>
                    {p.title}
                    <small>{p.location?.relativeDirectory}</small>
                  </span>
                  <small>
                    {p.location?.legacy ? '旧版工程' : new Date(p.updatedAt).toLocaleDateString()}
                    　→
                  </small>
                </button>
              ))}
              {projects?.length === 0 && <small>当前项目还没有视频工程</small>}
              {!projects && <button onClick={() => openVideo(root)}>展开工程栏</button>}
            </>
          ) : (
            <fieldset disabled={busy}>
              <h2>{mode === 'footage' ? '选择原始视频' : '创作大纲'}</h2>
              {mode === 'footage' && (
                <>
                  <button className="video-pick" onClick={() => void pick(true)}>
                    ＋ 从项目或本机选择视频…
                  </button>
                  <div className="video-recordings">
                    {[...new Set([video, ...videos].filter(Boolean))].map((item) => (
                      <button
                        key={item}
                        aria-pressed={video === item}
                        onClick={() => selectVideo(item)}
                      >
                        <b>{shortPath(root, item)}</b>
                        <small>
                          {item.startsWith(root + '/')
                            ? '项目内 · 只引用原片'
                            : '项目外 · 创建时复制到素材目录'}
                        </small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <label>
                工程名称
                <input
                  aria-label="工程名称"
                  value={title}
                  maxLength={120}
                  placeholder="为这条视频取个名字"
                  onChange={(e) => update({ title: e.target.value })}
                />
              </label>
              {mode === 'outline' && (
                <label>
                  大纲 · 每行一段
                  <textarea
                    aria-label="大纲"
                    rows={7}
                    value={outline}
                    onChange={(e) => update({ outline: e.target.value })}
                    placeholder="每行写一个要讲的内容，下一步再配口播和画面"
                  />
                </label>
              )}
              <label>
                保存位置 · {fileName(root)}/
                <span className="video-inline">
                  <input
                    aria-label="父目录"
                    value={parent}
                    onChange={(e) => update({ parent: e.target.value })}
                  />
                  <button onClick={() => void chooseParent()}>更改目录…</button>
                </span>
              </label>
              <p className="video-hint">
                {directory.error ?? '确认后新建　' + fileName(root) + '/' + path + '/'}
              </p>
              {error && <p role="alert">{error}</p>}
              <div className="video-final">
                <button
                  className="primary"
                  onClick={() => void create()}
                  disabled={
                    !directory.path ||
                    !title.trim() ||
                    (mode === 'footage' ? !video : !sections.length)
                  }
                >
                  {busy
                    ? '正在创建…'
                    : mode === 'footage'
                      ? '创建工程目录并进入工作台 →'
                      : '创建目录并进入下一步 →'}
                </button>
              </div>
            </fieldset>
          )}
        </div>
      </main>
    </div>
  )
}
