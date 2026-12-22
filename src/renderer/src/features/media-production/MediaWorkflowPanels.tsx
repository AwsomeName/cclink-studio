import { useEffect, useState } from 'react'
import type {
  MediaProject,
  MediaProjectAsset,
  MediaProjectScene,
  MediaImageProviderStatus,
  MediaSearchCandidate,
  MediaStoryboardProposal,
} from '@shared/media-production/media-project-types'
import type {
  MediaVideoProviderStatus,
  MediaVideoTask,
} from '@shared/media-production/video-generation-types'
import { useToastStore } from '../../components/common/Toast'

type Props = {
  draft: MediaProject
  selectedScene: MediaProjectScene
  dirty: boolean
  save: () => Promise<boolean>
  mutate: (recipe: (current: MediaProject) => MediaProject) => void
  replaceScenes: (proposal: MediaStoryboardProposal) => void
  importSupportingAsset: (target: 'logo' | 'narration' | 'music') => Promise<void>
}

export function MediaWorkflowPanels({
  draft,
  selectedScene,
  dirty,
  save,
  mutate,
  replaceScenes,
  importSupportingAsset,
}: Props) {
  const {
    id: projectId,
    workspaceRef: { path: workspacePath },
  } = draft
  const showToast = useToastStore((s) => s.show)
  const [error, setError] = useState<string | null>(null)
  const [generatingStoryboard, setGeneratingStoryboard] = useState(false)
  const [storyboardProposal, setStoryboardProposal] = useState<MediaStoryboardProposal | null>(null)
  const [imageProviders, setImageProviders] = useState<MediaImageProviderStatus[]>([])
  const [imageProviderId, setImageProviderId] = useState<'meshy' | 'jimeng'>('jimeng')
  const [generatingImage, setGeneratingImage] = useState(false)
  const [assetSearchQuery, setAssetSearchQuery] = useState('')
  const [assetSearchKind, setAssetSearchKind] = useState<'image' | 'video'>('image')
  const [assetSearchResults, setAssetSearchResults] = useState<MediaSearchCandidate[]>([])
  const [searchingAssets, setSearchingAssets] = useState(false)
  const [addingCandidateId, setAddingCandidateId] = useState<string | null>(null)
  const [videoProviders, setVideoProviders] = useState<MediaVideoProviderStatus[]>([])
  const [videoTasks, setVideoTasks] = useState<MediaVideoTask[]>([])
  const [videoDuration, setVideoDuration] = useState<5 | 10>(5)
  const [submittingVideo, setSubmittingVideo] = useState(false)
  const [materialSource, setMaterialSource] = useState<'search' | 'generate'>('search')
  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.mediaProjects.getImageProviders().then((result) => {
      if (cancelled || !result.success) return
      setImageProviders(result.providers)
      const preferred = result.providers.find((provider) => provider.configured)
      if (preferred) setImageProviderId(preferred.id)
    })
    return () => {
      cancelled = true
    }
  }, [])
  useEffect(() => {
    void window.cclinkStudio.mediaVideo.getProviders().then((result) => {
      if (result.success) setVideoProviders(result.providers)
    })
  }, [])
  useEffect(() => {
    let stopped = false
    const load = async () => {
      const r = await window.cclinkStudio.mediaVideo.listTasks(workspacePath, projectId)
      if (!stopped && r.success) setVideoTasks(r.tasks)
    }
    void load()
    const timer = setInterval(() => void load(), 3000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [workspacePath, projectId])
  useEffect(() => {
    setAssetSearchQuery(selectedScene?.searchTerms.join(' ') ?? '')
    setAssetSearchResults([])
  }, [selectedScene?.id])

  const updateScene = (changes: Partial<MediaProjectScene>): void => {
    if (!selectedScene) return
    mutate((current) => ({
      ...current,
      scenes: current.scenes.map((scene) =>
        scene.id === selectedScene.id ? { ...scene, ...changes } : scene,
      ),
    }))
  }

  const proposeStoryboard = async (): Promise<void> => {
    if (!workspacePath || !draft || generatingStoryboard) return
    setGeneratingStoryboard(true)
    setStoryboardProposal(null)
    try {
      const result = await window.cclinkStudio.mediaProjects.proposeStoryboard({
        workspacePath,
        project: draft,
      })
      if (!result.success) {
        setError(result.error.message)
        showToast(result.error.message, 'error')
        return
      }
      setStoryboardProposal(result.proposal)
      setError(null)
      showToast('智能分镜提案已生成，请审阅后应用', 'success')
    } catch (proposalError) {
      const message = proposalError instanceof Error ? proposalError.message : '智能分镜生成失败'
      setError(message)
      showToast(message, 'error')
    } finally {
      setGeneratingStoryboard(false)
    }
  }

  const applyStoryboardProposal = (): void => {
    if (!storyboardProposal || locked) return

    replaceScenes(storyboardProposal)
    setStoryboardProposal(null)
    showToast('已应用智能分镜提案，保存工程后生效', 'success')
  }

  const generateSceneImage = async (): Promise<void> => {
    if (!workspacePath || !projectId || !selectedScene || generatingImage) return
    if (dirty && !(await save())) return
    const provider = imageProviders.find((candidate) => candidate.id === imageProviderId)
    if (!provider?.configured) {
      showToast(provider?.reason || '请先在设置中配置图片 Provider', 'error')
      return
    }
    const confirmation = await window.cclinkStudio.dialog.showMessageBox({
      type: 'question',
      title: '确认生成场景图片',
      message: `使用 ${imageProviderId === 'jimeng' ? '即梦' : 'Meshy'} 生成 1 张图片？`,
      detail: '将上传当前场景提示词，费用由 Provider 账户结算，Studio 当前无法预估金额。',
      buttons: ['取消', '确认生成'],
      defaultId: 1,
      cancelId: 0,
    })
    if (confirmation.response !== 1) return
    setGeneratingImage(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.generateSceneImage({
        workspacePath,
        projectId,
        sceneId: selectedScene.id,
        prompt: selectedScene.generationPrompt,
        aspectRatio: draft?.brief.aspectRatio ?? '16:9',
        provider: imageProviderId,
      })
      if (!result.success) {
        setError(result.error.message)
        showToast(result.error.message, 'error')
        return
      }
      mutate((current) => ({
        ...current,
        assets: appendAsset(current.assets ?? [], result.asset),
        scenes: current.scenes.map((scene) =>
          scene.id === selectedScene.id
            ? {
                ...scene,
                clip: { start: 0, locked: false, focus: 0.5 },
                assetId: result.asset.id,
                materialKind: 'generated-image',
              }
            : scene,
        ),
      }))
      setError(null)
      showToast('场景图片已生成并加入工程', 'success')
    } finally {
      setGeneratingImage(false)
    }
  }

  const searchAssets = async (): Promise<void> => {
    if (!draft || !assetSearchQuery.trim() || searchingAssets) return
    setSearchingAssets(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.searchAssets({
        query: assetSearchQuery,
        kind: assetSearchKind,
        orientation: draft.brief.aspectRatio,
        page: 1,
      })
      if (!result.success) {
        setAssetSearchResults([])
        showToast(result.error.message, 'error')
        return
      }
      setAssetSearchResults(result.candidates)
    } finally {
      setSearchingAssets(false)
    }
  }

  const addSearchCandidate = async (candidate: MediaSearchCandidate): Promise<void> => {
    if (!workspacePath || !projectId || !selectedScene || addingCandidateId) return
    setAddingCandidateId(candidate.id)
    try {
      const result = await window.cclinkStudio.mediaProjects.addSearchCandidate({
        workspacePath,
        projectId,
        candidateId: candidate.id,
      })
      if (!result.success) {
        showToast(result.error.message, 'error')
        return
      }
      mutate((current) => ({
        ...current,
        assets: appendAsset(current.assets ?? [], result.asset),
        scenes: current.scenes.map((scene) =>
          scene.id === selectedScene.id
            ? {
                ...scene,
                clip: { start: 0, locked: false, focus: 0.5 },
                assetId: result.asset.id,
                materialKind: 'search',
              }
            : scene,
        ),
      }))
      showToast('搜索素材已下载、记录来源并绑定当前场景', 'success')
    } finally {
      setAddingCandidateId(null)
    }
  }

  const createVideoTask = async (): Promise<void> => {
    if (!workspacePath || !projectId || !selectedScene || submittingVideo) return
    const provider = videoProviders.find((candidate) => candidate.id === 'volcengine-jimeng-video')
    if (!provider?.configured) {
      showToast(provider?.reason || '请先配置即梦视频 AK/SK', 'error')
      return
    }
    const wasDirty = dirty
    if (wasDirty && !(await save())) return
    const projectRevision = wasDirty ? draft.revision + 1 : draft.revision
    const confirmation = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '确认付费视频生成',
      message: `使用即梦视频 3.0 Pro 生成 ${videoDuration} 秒视频？`,
      detail: `场景：${selectedScene.order + 1}\n画幅：${draft?.brief.aspectRatio}\n上传：当前场景提示词（不上传本地素材）\n费用：Provider 暂不提供可查询估价，将按你的火山引擎账户实际结算。`,
      buttons: ['取消', '确认付费生成'],
      defaultId: 0,
      cancelId: 0,
    })
    if (confirmation.response !== 1) return
    setSubmittingVideo(true)
    try {
      const result = await window.cclinkStudio.mediaVideo.createTask({
        workspacePath,
        projectId,
        projectRevision,
        sceneId: selectedScene.id,
        provider: 'volcengine-jimeng-video',
        model: 'jimeng-video-3.0-pro',
        prompt: selectedScene.generationPrompt,
        aspectRatio: draft?.brief.aspectRatio ?? '16:9',
        durationSeconds: videoDuration,
      })
      if (!result.success) {
        showToast(result.error.message, 'error')
        return
      }
      setVideoTasks((current) => [result.task, ...current])
      showToast('即梦视频任务已提交，可关闭 Tab 后继续运行', 'success')
    } finally {
      setSubmittingVideo(false)
    }
  }

  const adoptVideoTask = (task: MediaVideoTask): void => {
    if (!task.outputAsset || !draft.scenes.some((s) => s.id === task.sceneId && !s.clip?.locked))
      return
    mutate((current) => ({
      ...current,
      assets: current.assets?.some((asset) => asset.id === task.outputAsset?.id)
        ? current.assets
        : [...(current.assets ?? []), task.outputAsset!],
      scenes: current.scenes.map((scene) =>
        scene.id === task.sceneId
          ? {
              ...scene,
              clip: { start: 0, locked: false, focus: 0.5 },
              assetId: task.outputAsset!.id,
              materialKind: 'generated-video',
            }
          : scene,
      ),
    }))
    showToast('生成视频已采用到对应场景，请保存工程', 'success')
  }

  const retryVideoTask = async (task: MediaVideoTask): Promise<void> => {
    if (!workspacePath) return
    const confirmation = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '确认重试付费视频生成',
      message: `再次使用即梦视频 3.0 Pro 生成 ${task.durationSeconds} 秒视频？`,
      detail: '重试会创建新的付费任务，并再次上传该任务记录的提示词。费用仍由火山引擎账户结算。',
      buttons: ['取消', '确认付费重试'],
      defaultId: 0,
      cancelId: 0,
    })
    if (confirmation.response !== 1) return
    const result = await window.cclinkStudio.mediaVideo.retryTask(workspacePath, task.id)
    if (!result.success) {
      showToast(result.error.message, 'error')
      return
    }
    setVideoTasks((current) => [result.task, ...current])
    showToast('已提交新的单场景视频任务', 'success')
  }

  const videoProvider = videoProviders.find((provider) => provider.id === 'volcengine-jimeng-video')

  const locked = draft.scenes.some((s) => s.clip?.locked)
  return (
    <>
      <details className="video-settings">
        <summary>分镜与素材生成</summary>
        <fieldset disabled={selectedScene.clip?.locked}>
          <button
            disabled={locked || generatingStoryboard}
            onClick={() => void proposeStoryboard()}
          >
            AI 生成分镜
          </button>
          {storyboardProposal && (
            <section className="media-storyboard-proposal" aria-label="智能分镜提案">
              <div>
                <strong>智能分镜提案</strong>
                <span>
                  标题“{draft.title}”→“{storyboardProposal.title}”，{draft.scenes.length} 个场景 →{' '}
                  {storyboardProposal.scenes.length} 个场景，
                  {draft.scenes
                    .reduce((sum, scene) => sum + scene.durationSeconds, 0)
                    .toFixed(1)}{' '}
                  秒 →{' '}
                  {storyboardProposal.scenes
                    .reduce((sum, scene) => sum + scene.durationSeconds, 0)
                    .toFixed(1)}{' '}
                  秒
                </span>
                <small>
                  {storyboardProposal.scenes.map((scene) => scene.subtitle).join(' / ')}
                </small>
              </div>
              <span className="media-storyboard-proposal-actions">
                <button type="button" onClick={() => setStoryboardProposal(null)}>
                  放弃
                </button>
                <button type="button" className="primary" onClick={applyStoryboardProposal}>
                  应用提案
                </button>
              </span>
            </section>
          )}

          {error && <div className="media-production-inline-error">{error}</div>}

          <div className="video-fields">
            <label>
              画面说明
              <textarea
                value={selectedScene.visualDescription}
                onChange={(event) => updateScene({ visualDescription: event.target.value })}
              />
            </label>
            <label>
              素材搜索词
              <input
                value={selectedScene.searchTerms.join('，')}
                onChange={(event) =>
                  updateScene({
                    searchTerms: event.target.value
                      .split(/[，,]/)
                      .map((value) => value.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <label>
              AI 生成提示词
              <textarea
                value={selectedScene.generationPrompt}
                onChange={(event) => updateScene({ generationPrompt: event.target.value })}
              />
            </label>
          </div>
          <div className="media-material-status">
            <strong>这个镜头用什么画面？</strong>
            <div className="media-source-tabs" role="group" aria-label="素材来源">
              {(
                [
                  { id: 'search', label: '搜索素材' },
                  { id: 'generate', label: 'AI 生成' },
                ] as const
              ).map((source) => (
                <button
                  key={source.id}
                  type="button"
                  aria-pressed={materialSource === source.id}
                  onClick={() => setMaterialSource(source.id)}
                >
                  {source.label}
                </button>
              ))}
            </div>
            {materialSource === 'generate' && (
              <>
                <p>
                  {videoProvider?.configured
                    ? '即梦视频已配置 · 文生视频'
                    : videoProvider?.reason || '即梦视频尚未配置，请在设置中配置凭证'}
                </p>
                <p>当前支持图片生成与文生视频。参考图生视频尚未接入。</p>
                <div className="media-generate-row">
                  <select
                    aria-label="图片生成 Provider"
                    value={imageProviderId}
                    onChange={(event) =>
                      setImageProviderId(event.target.value as 'meshy' | 'jimeng')
                    }
                  >
                    {imageProviders.map((provider) => (
                      <option key={provider.id} value={provider.id} disabled={!provider.configured}>
                        {provider.id === 'jimeng' ? '即梦' : 'Meshy'}
                        {provider.configured ? '' : '（未配置）'}
                      </option>
                    ))}
                    {imageProviders.length === 0 && (
                      <option value="jimeng">未配置图片 Provider</option>
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={generatingImage || !selectedScene.generationPrompt.trim()}
                    onClick={() => void generateSceneImage()}
                  >
                    {generatingImage ? '生成中…' : '生成图片'}
                  </button>
                </div>
              </>
            )}
            {materialSource === 'search' && (
              <>
                <div className="media-search-row">
                  <input
                    aria-label="搜索素材关键词"
                    value={assetSearchQuery}
                    onChange={(event) => setAssetSearchQuery(event.target.value)}
                  />
                  <select
                    aria-label="搜索素材类型"
                    value={assetSearchKind}
                    onChange={(event) =>
                      setAssetSearchKind(event.target.value as 'image' | 'video')
                    }
                  >
                    <option value="image">图片</option>
                    <option value="video">视频</option>
                  </select>
                  <button
                    type="button"
                    disabled={searchingAssets}
                    onClick={() => void searchAssets()}
                  >
                    {searchingAssets ? '搜索中…' : '搜索素材'}
                  </button>
                </div>
                {assetSearchResults.length > 0 && (
                  <div className="media-search-results" aria-label="Pexels 搜索结果">
                    {assetSearchResults.map((candidate) => (
                      <div key={candidate.id} className="media-search-candidate">
                        <img src={candidate.thumbnailUrl} alt={`由 ${candidate.author} 提供`} />
                        <span>
                          <a href={candidate.sourceUrl} target="_blank" rel="noreferrer">
                            {candidate.author} · Pexels
                          </a>
                          <button
                            type="button"
                            disabled={addingCandidateId !== null}
                            onClick={() => void addSearchCandidate(candidate)}
                          >
                            {addingCandidateId === candidate.id ? '添加中…' : '添加'}
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {materialSource === 'generate' && (
              <div className="media-generate-row">
                <select
                  aria-label="视频生成时长"
                  value={videoDuration}
                  onChange={(event) => setVideoDuration(Number(event.target.value) as 5 | 10)}
                >
                  <option value={5}>5 秒</option>
                  <option value={10}>10 秒</option>
                </select>
                <button
                  type="button"
                  disabled={submittingVideo || !selectedScene.generationPrompt.trim()}
                  onClick={() => void createVideoTask()}
                >
                  {submittingVideo ? '提交中…' : '生成视频'}
                </button>
              </div>
            )}
          </div>
        </fieldset>
        {videoTasks.length > 0 && (
          <section className="media-task-drawer" aria-label="视频生成任务">
            <strong>视频任务</strong>
            {videoTasks.slice(0, 5).map((task) => (
              <div key={task.id}>
                <span>
                  场景 {draft.scenes.findIndex((scene) => scene.id === task.sceneId) + 1} · 即梦 3.0
                  Pro · {task.durationSeconds}s
                </span>
                <span>{videoTaskStatusLabel(task)}</span>
                {task.outputAsset && (
                  <button type="button" onClick={() => adoptVideoTask(task)}>
                    采用结果
                  </button>
                )}
                {(task.status === 'failed' || task.status === 'unknown') && (
                  <button type="button" onClick={() => void retryVideoTask(task)}>
                    付费重试
                  </button>
                )}
              </div>
            ))}
          </section>
        )}
      </details>
      <details className="video-settings">
        <summary>声音与品牌</summary>
        <div className="video-fields">
          <label>
            旁白音频
            <select
              aria-label="旁白音频"
              value={draft.renderSettings?.narrationAssetId ?? ''}
              onChange={(e) =>
                mutate((p) => ({
                  ...p,
                  renderSettings: {
                    ...defaultRenderSettings(p),
                    narrationAssetId: e.target.value || null,
                  },
                }))
              }
            >
              <option value="">无</option>
              {draft.assets
                ?.filter((a) => a.kind === 'audio')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.fileName}
                  </option>
                ))}
            </select>
          </label>
          <button onClick={() => void importSupportingAsset('narration')}>导入旁白音频</button>
          <button onClick={() => void importSupportingAsset('music')}>导入背景音乐</button>
          <label>
            背景音量
            <input
              aria-label="背景音量"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={defaultRenderSettings(draft).musicVolume}
              onChange={(e) =>
                mutate((p) => ({
                  ...p,
                  renderSettings: {
                    ...defaultRenderSettings(p),
                    musicVolume: Number(e.target.value),
                  },
                }))
              }
            />
          </label>
          <label>
            品牌色
            <input
              type="color"
              value={draft.brief.brand.primaryColor}
              onChange={(event) =>
                mutate((current) => ({
                  ...current,
                  brief: {
                    ...current.brief,
                    brand: { ...current.brief.brand, primaryColor: event.target.value },
                  },
                }))
              }
            />
          </label>
          <label>
            结尾 CTA
            <input
              value={draft.brief.brand.callToAction}
              placeholder="例如：立即体验"
              onChange={(event) =>
                mutate((current) => ({
                  ...current,
                  brief: {
                    ...current.brief,
                    brand: { ...current.brief.brand, callToAction: event.target.value },
                  },
                }))
              }
            />
          </label>
          <label>
            场景转场
            <select
              value={defaultRenderSettings(draft).transition}
              onChange={(event) =>
                mutate((current) => ({
                  ...current,
                  renderSettings: {
                    ...defaultRenderSettings(current),
                    transition: event.target.value as 'cut' | 'fade',
                  },
                }))
              }
            >
              <option value="cut">直接切换</option>
              <option value="fade">淡入淡出</option>
            </select>
          </label>
          <label>
            品牌 Logo
            <span className="media-supporting-asset-row">
              <select
                aria-label="品牌 Logo"
                value={defaultRenderSettings(draft).logoAssetId ?? ''}
                onChange={(event) =>
                  mutate((current) => ({
                    ...current,
                    renderSettings: {
                      ...defaultRenderSettings(current),
                      logoAssetId: event.target.value || null,
                    },
                  }))
                }
              >
                <option value="">不添加</option>
                {(draft.assets ?? [])
                  .filter((asset) => asset.kind === 'image')
                  .map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.fileName}
                    </option>
                  ))}
              </select>
              <button type="button" onClick={() => void importSupportingAsset('logo')}>
                导入
              </button>
            </span>
          </label>
        </div>
      </details>
    </>
  )
}
function videoTaskStatusLabel(task: MediaVideoTask): string {
  if (task.status === 'queued') return '排队中'
  if (task.status === 'running') return '生成中'
  if (task.status === 'succeeded') return task.outputAsset ? '已下载' : '下载中'
  if (task.status === 'failed') return `失败：${task.errorMessage ?? '未知错误'}`
  if (task.status === 'unknown') return `状态未知：${task.errorMessage ?? '可稍后刷新'}`
  return '已取消'
}
function defaultRenderSettings(project: MediaProject): NonNullable<MediaProject['renderSettings']> {
  return (
    project.renderSettings ?? {
      logoAssetId: null,
      musicAssetId: null,
      musicVolume: 0.18,
      transition: 'cut',
    }
  )
}

function appendAsset(assets: MediaProjectAsset[], asset: MediaProjectAsset): MediaProjectAsset[] {
  return assets.some((candidate) => candidate.id === asset.id) ? assets : [...assets, asset]
}
