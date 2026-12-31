import { useTabStore } from '../../stores/tab-store'
import { openWebAccountDraftTab } from '../web-resources/open-default-browser-tab'
import { request } from './local-backend-store'

/** 主进程核实监听者后再打开，切换标签时不抢走焦点。 */
export async function openBackendPage(root: string, id: string, title: string) {
  const sourceTabId = useTabStore.getState().activeTabId
  const { url } = await request(root, { action: 'open', id })
  if (!url || sourceTabId !== useTabStore.getState().activeTabId) return
  const result = await openWebAccountDraftTab(
    { kind: 'local', path: root },
    { sourceTabId, initialUrl: url, title },
  )
  if (!result.success) throw Error(result.error || '打开失败，请重新核对监听进程')
}
