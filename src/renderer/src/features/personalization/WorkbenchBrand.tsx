import { usePersonalizationStore } from './personalization-store'
import './personalization.css'

/** 顶栏左侧的工作台标识；没有自定义时不渲染，顶栏保持原样。 */
export function WorkbenchBrand(): React.ReactElement | null {
  const appearance = usePersonalizationStore((state) => state.appearance)
  if (!appearance?.name && !appearance?.iconDataUrl) return null
  return (
    <div className="workbench-brand" title={appearance.name || undefined}>
      {appearance.iconDataUrl && <img src={appearance.iconDataUrl} alt="" draggable={false} />}
      {appearance.name && <span>{appearance.name}</span>}
    </div>
  )
}
