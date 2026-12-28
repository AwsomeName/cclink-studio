export function branchTitle(title: string, number: number) {
  return '⑂ ' + title.replace(/^⑂ /, '').slice(0, 48) + ' · 分支 ' + number
}
