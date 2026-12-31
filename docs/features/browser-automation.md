# 内嵌浏览器与按需自动化

## 第一部分：用户浏览器壳层、下载目录与历史管理

普通网页由 BrowserManager 持有 WebContentsView。切换项目和标签时核对可见区域与归属，页面浏览无需先连接自动化。按[同站登录规则](../decisions/0074-browser-site-login.md)复用已保存的登录环境，遇到身份不符先核实账号。

在设置选择系统下载目录、自定义目录或每次询问。[下载存储](../../src/main/browser/browser-download-store.ts)核对用户下载和图片保存位置。自定义目录丢失、卷未挂载或不可写时不重建、不改偏好，安全时仅本次回退系统目录并说明原因。回退会重建原目录或系统目录也不可用时提示另选。取消另存不记成功，核对实际落盘路径。Agent 临时下载与用户下载隔离。

清空[本地浏览历史](../../src/renderer/src/features/browser/use-browser-history.ts)影响各工作空间的历史列表，不注销已保存账号，不删除下载文件。新标签页、侧栏、菜单和地址栏建议同步更新，收藏不变。写入失败保留原记录并允许重试。旧请求不能把清空前的记录填回。新标签页的「最近访问」最多显示 8 条，有记录时必须在点击前常显「清空会删除本机所有工作空间的浏览记录，无法撤销」。一次点击直接执行，不再弹窗。无记录、加载或清空中禁用按钮。

回归时在两个空间访问至少 9 个不同网址，点击一次，检查未展示的第 9 条、另一空间和重启后也无旧记录。排除恢复页面产生的新访问。核对收藏、登录、缓存、页面前进后退、最近关闭均不变，再验证写入失败与重试。见[按钮及范围提示](../../src/renderer/src/components/workbench/BrowserNewTabPage.tsx)。

### 正在发声的网页

网页出声时，所在标签和项目条上的项目显示喇叭，后台项目也一样。点标签喇叭切换静音；点项目喇叭列出发声网页，可直接跳转或静音，不必先切换项目。右键标签和项目有同样的静音操作。发声项目滚出项目条时，右侧出现汇总喇叭，滚回后消失。

静音只关声音，不暂停播放，喇叭划掉后保留到网页停播。发声满 0.4 秒才显示，停声 2 秒后移除，避免闪烁。静音对该标签一直有效，关闭标签后失效，重启不保留。状态由主进程 BrowserManager 持有，界面只做投影。只覆盖内嵌浏览器网页，不含终端、本地音视频预览和其他应用。

用 `pnpm smoke:browser-audio` 在真实 Electron 中回归。设计见[发声标签原型](../design/audible-tabs-2026-12-31/README.md)。

## 第二部分：按需自动化与后台标签页项目归属

[浏览器 MCP 模块](../../src/main/mcp/modules/browser/index.ts)定义 **44 个** `browser_*` 工具。按需接入 Playwright/CDP，可用范围仍由本轮签发和实际页面决定。对照[逐项库存](../testing/browser-on-demand-automation.md)检查工具发现、调用、撤权、手动接管和断线降级。自动化不可用时普通浏览继续可用。

按 [ADR 0087](../decisions/0087-background-project-browser.md)，本地交互会话切到后台后开页仍归发起项目，不抢当前焦点。回到原项目核对标签与会话。原目标关闭或失效时先确认恢复目标，不得改用前台同站页面。需要本人操作时暂停并提示接管。

缩放异常需在真实视图核对三次稳定测量、导航代次、实际缩放与 visual scale。自动适宽低于 50% 时保持 100% 并允许横向滑动。不得用刷新掩盖问题。详见[30% 缩放事故回归](../testing/browser-fit-width-30-percent.md)。

## 排错：「只显示左半边」不是 bounds/DPI bug

### 现象

内嵌页右侧被裁切；主进程日志显示 `workbench-content` 宽度与内嵌页 `window.innerWidth` 一致（例如均为 744），`setBounds` 使用 DIP 正确。

### 根因

**面板宽度小于页面固定内容宽度**。例如百度桌面首页 `#wrapper` 约 1250px，而 1400px 窗口扣除侧栏与 Agent 后工作区约 744px。页面横向溢出，效果等同把 Chrome 拖到 744px 宽——不是 WebContentsView 定位错误。

### 如何区分

| 检查项                                 | bounds 有问题     | 内容过宽（本问题）    |
| -------------------------------------- | ----------------- | --------------------- |
| `innerWidth` vs `bounds.width`         | 不一致            | **一致**              |
| `document.documentElement.scrollWidth` | 通常 ≈ innerWidth | **明显 > innerWidth** |

可通过 CDP 在已连接的内嵌页执行：

```javascript
JSON.stringify({
  innerWidth: window.innerWidth,
  scrollWidth: document.documentElement.scrollWidth,
})
```

### 处理方式

已在 `BrowserManager` 实现，**不要**通过改 DIP、加倍 width 或改坐标上报来「修」：

1. **适应宽度（默认 `fit`）**：在 100% 下测量内容宽度后执行
   `setZoomFactor(paneWidth / scrollWidth)`，只缩不放大。该基准测量按页面缓存，面板拉伸时直接重算目标比例，
   不得反复把用户可见页面切回 100% 作为中间帧。
2. **手动缩放**：工具栏 ± / 百分比。
3. **移动版**：iOS Safari UA + 重载，约 414px 视口并填满面板。
4. **横向滑动兜底**：手动缩放后若网站用 `overflow-x: hidden` 隐藏了仍存在的横向范围，
   触控板左右滑动或 Shift + 滚轮仍可查看两侧内容；正常网页滚动行为优先。
5. **触控板捏合缩放**：Browser `WebContents` 显式启用 Electron visual zoom（30%–300%）；
   双指捏合保持原生连续手势，不复用离散的工具栏缩放步长。

> **30% 回归保护（2026-08-20 关闭）**：博客园登录页的页面外溢元素会让根节点
> `scrollWidth` 从真实可见的 `633px` 变为 `2110px`，旧适宽算法因此精确应用 30%。
> 现行实现通过连续稳定采样、pane/viewport 一致性校验、低于 50% 拒绝并回退 100%、
> 导航代次失效与完整诊断关闭该问题。事故事实、禁止盲修要求和回归门禁见
> `docs/testing/browser-fit-width-30-percent.md`。

详见 `.cursor/rules/embedded-browser-viewport.mdc`。

## 待关闭缺陷：HTTP Basic Auth 真实 FRP 验收

Studio `0.1.54` 的受管 `WebContentsView` 没有监听 Electron `login` 事件，导致 FRP 管理面板等
HTTP Basic Auth 挑战被默认取消。现已复用 V2EX 登录的独立认证子进程基础设施，增加 Basic Auth
专用窗口、一次性 callback、明文 HTTP 风险确认、三次重试上限和脱敏诊断。

缺陷证据、选定解决方案、明文 HTTP 风险、生命周期约束和真人验收门禁见
`docs/testing/browser-http-basic-auth.md`。在真实 Electron `WebContentsView` 和真实 FRP 面板
验收完成前，不得把该 P1 缺陷标记为 Closed。
