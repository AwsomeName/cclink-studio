# ADR 0044：允许一键安装 adb（Android platform-tools）

- 状态：accepted（2026-12-06 用户要求“git、ffmpeg、adb、kicad、freecad 都继续推进”）
- 日期：2026-12-06
- 修订：AGENTS.md「不迁移范围」中“Android SDK 下载”一条，仅对 platform-tools 例外。
- 依据：[第三方工具盘点与安装入口评估](../features/external-tools-inventory.md)。

## 问题

Android 真机连接只需要 `adb`。没有 Android Studio 的用户现在只能自己装 brew 或手动解压
platform-tools，这挡住了“插上手机就能用”的闭环。AGENTS.md 把“Android SDK 下载”整体列为
不迁移范围，其本意是不做 SDK 管理、AVD、模拟器和托管设备服务。

## 决策

1. 允许 Studio 在用户点击“一键安装”后，下载 Google 官方的 platform-tools 固定版本
   （`dl.google.com/android/repository/platform-tools_r<版本>-darwin.zip`），在主进程按固定
   SHA-256 和 Google 的签名 Team ID 校验 `adb` 后，装到 `userData/android-sdk/platform-tools`。
   `AdbBridge` 已把这个位置排在搜索首位，不新增第二个 adb 查找逻辑。
2. 只装 platform-tools。仍然不做：SDK Manager、build-tools、平台镜像、AVD、模拟器、
   托管设备服务，也不改用户自己的 `ANDROID_HOME`。
3. 用户已有的 adb（Android Studio、brew、PATH）照常被识别，Studio 不重复安装。
4. 卸载只移走 Studio 安装的这份（有安装收据）；adb server 正在运行时拒绝卸载并提示先断开设备。
5. 失败降级不变：找不到 adb 时应用照常启动，Android 能力显示为不可用。

## 后果

- 状态所有者仍是 `ExternalToolService`（安装进度）与 `UserAppInstaller`（收据）；
  `AdbBridge` 只负责发现和使用。
- 版本随 Studio 发布更新目录里的固定哈希；不自动跟随“latest”。
