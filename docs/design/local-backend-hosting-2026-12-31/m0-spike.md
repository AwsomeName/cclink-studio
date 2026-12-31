# M0 实测记录（2026-12-31）

Apple Silicon，Darwin 25.5.0，Node 22.22.2，Electron 43.10.1。测试目录由 TemporaryDirectory 创建并回收。只使用系统分配的端口和测试自己的进程。按任务隔离要求，不查询生产 Label 或 PID。

- 把 Node 复制到临时目录，给桌面、文稿的两个临时目录各写读取自身目录并监听回环地址的脚本。用随机 com.cclink.studio.backend-probe 前缀 Label 执行 `launchctl bootstrap gui/$(id -u) <plist>`，RunAtLoad，无 KeepAlive。两个目录在 5 秒窗口内均未取得 HTTP 200（58507、58565），没有足够证据断言具体的 TCC 原因。普通临时目录对照在 58617 返回 200，忽略 SIGTERM 的父进程及子进程经 bootout 后消失。逐个 bootout 测试 Label。访问条件未通过，排除 launchd。
- 新会话独立进程组，标准流直写临时文件。分别运行 `node server.js`（58631）和 `npm run start`（58647）。均取得 200。对本组发送 TERM 后忽略信号的服务存活，KILL 后 `ps -axo pid=,pgid=,stat=` 仅余 Z，wait 后整组消失。仅余 Z 时 killpg(0) 观察到 EPERM，不能只靠信号探测。选定独立进程组。
- 以临时 HOME 和 userData 运行 Electron，在 LocalSites 临时副本的转发处按视图可选启用内存 CookieJar，测试服务返回 HttpOnly Cookie。未启用时连续访问为 guest，启用后登录并两次加载均为 logged，新视图首次仍为 guest，document.cookie 始终为空。保留原有连接归属校验和默认行为。
