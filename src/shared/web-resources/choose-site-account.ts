import type { MessageBoxOptions, MessageBoxResult } from '../ipc/dialog'
import type { SiteLoginBinding } from './web-resource-types'

export async function chooseSiteAccount(
  origin: string,
  accounts: Extract<SiteLoginBinding, { kind: 'choose' }>['accounts'],
  show: (options: MessageBoxOptions) => Promise<MessageBoxResult>,
): Promise<string | undefined> {
  const size = 5
  let start = 0
  for (;;) {
    const group = accounts.slice(start, start + size)
    const more = accounts.length > size
    const buttons = group.map((a) => a.label + ' · ' + new URL(a.origin).host)
    if (more) buttons.push('下一组')
    buttons.push('取消')
    const { response } = await show({
      type: 'question',
      title: '选择默认账号',
      message: '用哪个账号打开 ' + new URL(origin).host + '？',
      detail: '这个项目中，普通标签和本地交互式 Agent 新页会共用所选账号。其他账号仍可单独打开。',
      buttons,
      defaultId: buttons.length - 1,
      cancelId: buttons.length - 1,
    })
    if (!more || response !== group.length) return group[response]?.id
    start = start + size >= accounts.length ? 0 : start + size
  }
}
