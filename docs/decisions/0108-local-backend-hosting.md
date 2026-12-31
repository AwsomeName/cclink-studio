# 0108 随项目运行的本地 Node 服务

状态 accepted，2026-12-31

调整 0073 的不含服务控制和 0104 的本机服务生命周期不变约束。已有站点保留原控制边界。新增托管仅覆盖 macOS 普通本地项目中显式登记的 Node 服务，无接管、常驻、开机启动或依赖安装。

依据 [M0 实测](../design/local-backend-hosting-2026-12-31/m0-spike.md)，仅用独立进程组。WorkspaceStateService 拥有打开集合。ServiceRegistry 最后登记、最先停止 LocalBackendService。窗口隐藏、重载、切换不停止。崩溃后下次启动核对进程组身份，无法确认时阻止重启且不杀进程。主动脱组或 Studio 崩溃后不再打开仍可能残留。

配置、进程登记和日志仅由该服务保存在 userData。默认不自启，启动绑定命令指纹，普通源码改动不重新确认。IPC 与 MCP 复用服务和项目归属，工具沿用宿主统一权限。隔离视图按需使用独立内存 Cookie，不自动降级到普通页。验证和回退边界见[开发计划](../design/local-backend-hosting-2026-12-31/development-plan.md)，回退前先停服务并确认端口释放。
