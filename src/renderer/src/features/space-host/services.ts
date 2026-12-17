// Desktop-only bindings for the built-in views. Keep references to the original service owners.
// The sandbox uses a different origin and never receives these objects or the preload.
type Studio = Window['cclinkStudio']
export const spaceServices = {
  isolated: false,
  async importTasks(): Promise<void> {
    throw Error('请使用工作台任务导入')
  },
  openSync() {
    throw Error('当前已在 Studio 中')
  },
  get agent(): Pick<Studio['agent'], 'getCapabilities'> {
    return window.cclinkStudio.agent
  },
  get fs(): Pick<
    Studio['fs'],
    | 'readDir'
    | 'readFile'
    | 'readTextDocument'
    | 'saveTextDocument'
    | 'stat'
    | 'mkdir'
    | 'createFile'
    | 'writeFile'
    | 'watchDir'
    | 'trashMarkdownDocument'
    | 'delete'
  > {
    return window.cclinkStudio.fs
  },
  get diet(): Pick<
    Studio['diet'],
    | 'getToday'
    | 'recommend'
    | 'listPurchases'
    | 'addPurchase'
    | 'updatePurchase'
    | 'deletePurchase'
    | 'ensurePurchaseFile'
  > {
    return window.cclinkStudio.diet
  },
  get workspaceState(): Pick<
    Studio['workspaceState'],
    'listLocalWorkspaces' | 'verifyLocalIdentity' | 'get' | 'diaryDocument'
  > {
    return window.cclinkStudio.workspaceState
  },
  get techDaily(): Pick<Studio['techDaily'], 'getRun' | 'getStatus' | 'generate' | 'stop'> {
    return window.cclinkStudio.techDaily
  },
  get scheduledTasks(): Pick<
    Studio['scheduledTasks'],
    | 'list'
    | 'onChanged'
    | 'readDrafts'
    | 'inspect'
    | 'exportBundle'
    | 'importBundle'
    | 'delete'
    | 'runNow'
    | 'cancelRun'
    | 'setEnabled'
  > {
    return window.cclinkStudio.scheduledTasks
  },
}
