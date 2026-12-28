import type { UpdateSnapshot } from '@shared/update'

export type PackageFailure = NonNullable<NonNullable<UpdateSnapshot['error']>['packageFailure']>

export const failureActions: Record<PackageFailure, string> = {
  corrupt: '重新下载',
  differentPublisher: '重新检查更新',
  publisher: '重新检查更新',
  rejected: '重新检查更新',
  incomplete: '重试检查',
  open: '重试打开安装包',
}

export function UpdatePackageFailure({ kind, version }: { kind: PackageFailure; version: string }) {
  const messages: Record<PackageFailure, string[]> = {
    corrupt: [
      '安装包文件损坏或不完整',
      `刚下载的 v${version} 安装包在核对时发现损坏或内容不完整，已自动清理。当前版本不会被替换，请重新下载。`,
      '此拦截是因为新下载的安装包文件本身损坏，与当前安装的签名状态无关。',
    ],
    differentPublisher: [
      '安装包与当前应用的发布者不同',
      `刚下载的 v${version} 安装包与当前应用的发布者不同，已拒绝打开并自动清理。如果你正在使用自行重新签名或他人打包的版本，官方安装包无法在应用内直接通过核验，请前往官方发布页手工下载安装。否则请重新检查更新或稍后再试。`,
      '当前应用带有独立的有效签名，为防止跨发布者混装，更新程序要求新包与当前应用来自同一发布者。',
    ],
    publisher: [
      '安装包不是 CCLink 官方发布',
      `刚下载的 v${version} 安装包没有通过官方发布者核验，已拒绝打开并自动清理，以保护你的电脑安全。当前版本不会被替换，请重新检查更新或稍后再试。`,
      '此拦截是因为新下载的安装包本身未通过官方发布者核验，与当前安装的签名状态无关。',
    ],
    rejected: [
      '安装包未通过 Apple 安全检查',
      `macOS 无法确认刚下载的 v${version} 安装包已通过 Apple 安全检查，或安装包内容异常，已停止打开并清理缓存。当前版本不会被替换。`,
      '此拦截是因为新下载的安装包未通过 Apple 安全检查，与当前安装的签名状态无关。',
    ],
    incomplete: [
      '安装包安全检查未完成',
      `macOS 暂时未能完成 v${version} 安装包的安全检查，已停止打开并保留安装包。当前版本不会被替换，请重试检查。`,
    ],
    open: [
      '没能打开安装包',
      '安装包已通过全部安全检查，但 macOS 暂时没能打开它。当前版本不会被替换，可以直接重试。',
    ],
  }
  const [title, detail, hint] = messages[kind]
  return (
    <>
      <div className="update-error" role="alert">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      {hint && <span className="update-inline-hint">{hint}</span>}
    </>
  )
}
