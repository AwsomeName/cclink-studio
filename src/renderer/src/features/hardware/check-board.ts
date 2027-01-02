import { useHardwareStore } from '../../stores/hardware-store'
import { openDirectory } from '../agent-conversations/directory-capability'
export function checkBoard(root: string, dir: string) {
  if (openDirectory(root, dir, 'production-board'))
    void useHardwareStore.getState().writeProductionReportMarkdown(dir)
}
