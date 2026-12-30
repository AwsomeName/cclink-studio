/** 界面侧判断是否为 Windows；主进程直接使用 process.platform。 */
export function isWindowsPlatform(
  platform: string = typeof navigator === 'undefined' ? '' : navigator.platform,
): boolean {
  return /^win/i.test(platform)
}
