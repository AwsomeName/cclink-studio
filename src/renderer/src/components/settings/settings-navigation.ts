/** 用作当前项的稳定 ref，兼容服务列表异步挂载和搜索后重新显示导航。 */
export function revealSettingsItem(button: HTMLButtonElement | null): void {
  button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}
