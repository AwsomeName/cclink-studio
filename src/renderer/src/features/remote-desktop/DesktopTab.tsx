import type { Tab } from '../../types'
import { DesktopModeSwitch } from './DesktopModeSwitch'
import { RemoteDesktopTab } from './RemoteDesktopTab'
import { LocalCapturePane } from './local-capture/LocalCapturePane'
import { desktopModeOf, supportsLocalCapture } from './desktop-mode'
export function DesktopTab({ tab, active }: { tab: Tab; active: boolean }) {
  const modeSwitch = supportsLocalCapture(tab) ? <DesktopModeSwitch tab={tab} /> : null
  return desktopModeOf(tab) === 'local-capture' ? (
    <LocalCapturePane tab={tab} active={active} modeSwitch={modeSwitch} />
  ) : (
    <RemoteDesktopTab tab={tab} active={active} modeSwitch={modeSwitch} />
  )
}
