import { IconArrowRight, IconPlus, IconStop } from '../../../components/common/Icons'
import type { Command } from '../../../stores/command-store'
import { disconnectDesktop } from '../../remote-desktop/desktop-entry'
import type { MenuContribution } from '../menu-contribution-registry'

export const desktopCommands: Command[] = [
  {
    id: 'desktop.disconnect',
    label: '断开远程桌面',
    contextOnly: true,
    risk: 'external-side-effect',
    visible: ({ target }) => target?.kind === 'desktop-entry' && !!target.disconnect,
    contextLabel: ({ target }) =>
      (target?.kind === 'desktop-entry' && target.disconnect) || '断开远程桌面',
    action: (context) => disconnectDesktop(context?.target),
  },
]
export const desktopContributions: MenuContribution[] = [
  {
    id: 'desktop.primary',
    targetKinds: ['desktop-entry'],
    group: '10.desktop',
    order: 1,
    commandId: 'desktop.newTab',
    menuIcon: IconArrowRight,
    heading: ({ target }) => (target?.kind === 'desktop-entry' ? target.heading : undefined),
  },
  {
    id: 'desktop.other',
    targetKinds: ['desktop-entry'],
    group: '10.desktop',
    order: 2,
    commandId: 'desktop.connectOther',
    menuIcon: IconPlus,
  },
  {
    id: 'desktop.disconnect',
    targetKinds: ['desktop-entry'],
    group: '20.disconnect',
    order: 1,
    commandId: 'desktop.disconnect',
    menuIcon: IconStop,
  },
]
