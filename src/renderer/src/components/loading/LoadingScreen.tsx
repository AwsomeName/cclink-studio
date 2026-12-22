/**
 * LoadingScreen — 启动加载画面
 *
 * 在桌面运行时初始化期间显示，居中展示工作台图标和名称 + 加载指示器。
 * 用户设置过个性化时使用自定义名称和图标。
 */

import { usePersonalizationStore } from '../../features/personalization/personalization-store'
import { DefaultStudioLogo } from './DefaultStudioLogo'

function LoadingScreen(): React.ReactElement {
  const appearance = usePersonalizationStore((state) => state.appearance)
  return (
    <div className="loading-screen">
      <div className="loading-content">
        {appearance && (
          <>
            <div className="loading-logo">
              {appearance.iconDataUrl ? (
                <img src={appearance.iconDataUrl} width={64} height={64} alt="" />
              ) : (
                <DefaultStudioLogo />
              )}
            </div>
            <div className="loading-title">{appearance.name || appearance.defaultName}</div>
          </>
        )}
        <div className="loading-spinner">
          <div className="spinner" />
        </div>
      </div>
    </div>
  )
}

export default LoadingScreen
