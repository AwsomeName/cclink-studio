import { useEffect, useState } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { ModelViewer, createModelCameraLink } from '../../components/workbench/ModelViewer'
import { useTabStore } from '../../stores/tab-store'
import {
  loadCadScriptVersionChain,
  type CadScriptVersion,
  type CadScriptVersionRef,
} from './cad-script-versions'
import './cad-script-version.css'

function formatSize(version: CadScriptVersion): string {
  const { x, y, z } = version.measurements.bounds.size
  return `${x.toFixed(2)} × ${y.toFixed(2)} × ${z.toFixed(2)} mm`
}

function formatVolume(version: CadScriptVersion): string {
  return `${(version.measurements.volumeMm3 / 1000).toFixed(2)} cm³`
}

/** A cad_run_script version: version chain, measured size and side-by-side compare. */
export function CadScriptVersionView({
  versionRef,
  filePath,
  tabId,
  workspaceRef,
}: {
  versionRef: CadScriptVersionRef
  filePath: string
  tabId: string
  workspaceRef?: WorkspaceRef
}): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  const updateTabTitle = useTabStore((state) => state.updateTabTitle)
  const [chain, setChain] = useState<CadScriptVersion[] | null>(null)
  const [comparing, setComparing] = useState(false)
  const [cameraLink] = useState(createModelCameraLink)

  useEffect(() => {
    let cancelled = false
    void loadCadScriptVersionChain(versionRef).then((loaded) => {
      if (!cancelled) setChain(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [versionRef.versionsDir, versionRef.id])

  const current = chain?.at(-1)?.id === versionRef.id ? chain.at(-1) : undefined
  const parent = current && chain && chain.length > 1 ? chain.at(-2) : undefined

  useEffect(() => {
    if (!current) return
    const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
    if (tab && tab.title !== current.label) updateTabTitle(tabId, current.label)
  }, [current, tabId, updateTabTitle])

  const openVersion = (version: CadScriptVersion) =>
    openTab({
      type: 'model',
      title: version.label,
      icon: '⚙',
      filePath: version.previewPath,
      workspaceRef,
    })

  return (
    <div className="cad-version-view">
      {current && chain && (
        <div className="cad-version-bar" aria-label="版本">
          <div className="cad-version-chain">
            {chain.map((version, index) => (
              <span key={version.id} className="cad-version-step">
                {index > 0 && <span className="cad-version-arrow">→</span>}
                <button
                  className={version.id === current.id ? 'active' : ''}
                  aria-current={version.id === current.id ? 'true' : undefined}
                  title={version.brief}
                  onClick={() => version.id !== current.id && openVersion(version)}
                >
                  第 {version.generation} 版
                </button>
              </span>
            ))}
          </div>
          <span className="cad-version-brief" title={current.brief}>
            {current.brief}
          </span>
          {parent && (
            <button
              className={`cad-version-compare ${comparing ? 'active' : ''}`}
              onClick={() => setComparing((value) => !value)}
            >
              {comparing ? '退出对比' : `与第 ${parent.generation} 版对比`}
            </button>
          )}
        </div>
      )}
      <div className={`cad-version-panes ${comparing && parent ? 'split' : ''}`}>
        {comparing && parent && (
          <div className="cad-version-pane">
            <ModelViewer
              cameraLink={cameraLink}
              key={parent.previewPath}
              filePath={parent.previewPath}
              title={parent.label}
            />
            <div className="cad-version-measure">
              实测 {formatSize(parent)} · {formatVolume(parent)}
            </div>
          </div>
        )}
        <div className="cad-version-pane">
          <ModelViewer
            cameraLink={cameraLink}
            key={filePath}
            filePath={filePath}
            title={current?.label}
          />
          {current && (
            <div className="cad-version-measure">
              实测 {formatSize(current)} · {formatVolume(current)}
              {parent && comparing
                ? ` · 体积 ${current.measurements.volumeMm3 >= parent.measurements.volumeMm3 ? '+' : ''}${((current.measurements.volumeMm3 - parent.measurements.volumeMm3) / 1000).toFixed(2)} cm³`
                : ''}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
