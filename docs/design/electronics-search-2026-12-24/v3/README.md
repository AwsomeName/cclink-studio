# 全局搜索 · 多选结果与网站直达

[打开第三版原型](index.html) · [聚合结果](results.png) · [Google](google.png) · [立创开源硬件](oshw.png) · [下载](downloads.png) · [产品逻辑](logic.md)

直接用浏览器打开单个 HTML 文件即可。项目、网站、联网结果和下载均为离线示例。首屏预选三个来源，方便试用。正式版建议首次从本地开始，由用户决定向哪些外部来源提交关键词。

## 试着找一份 ESP32 原理图

1. 保留首屏的 `ESP32`，勾选 GitHub，再取消。观察分组增减，其他来源保持原样。试用联网搜索旁的「模拟失败」和「重试」。
2. 点击 Google，再点「返回搜索」。把词改为 `ESP32-S3 最小系统`，直接点立创开源硬件。项目里应同时保留两个网页标签，立创的搜索框带入新词。切回全局搜索，其他联网来源仍等你按回车。
3. 打开立创页中的工程，点附件下载，从工具栏查看进度、取消或定位示例文件。真实接入时由站点负责登录、验证和附件权限，保存位置沿用 Studio 的浏览器下载设置。下载不会自动把资料加入工程。
4. 清空关键词，先点 ChipHub，输入「带隙」再按回车。也可直接输入 `@chiphub 带隙`。只在当前项目打开该站。

## 实现边界

- [现有全局搜索](../../../../src/renderer/src/features/global-search/search-model.ts) 仍按单来源处理。GitHub 和 arXiv 目前生成外站地址，原型里的分组需要另接查询接口。MCP 和 Skills 已有[联网目录](../../../../src/renderer/src/features/global-search/online-directory.ts)，需要沿用其过期请求处理。KiCad 搜索范围参照[本工程和本机符号库](../../../../src/renderer/src/features/eda/SchematicLibraryDrawer.tsx)。
- 「联网搜索」建议复用[现有服务](../../../../src/main/web-search/web-search-service.ts)和用量限制。[现有设置接口](../../../../src/main/web-search/web-search-ipc.ts)尚未向全局搜索提供查询。演示中的 Tavily 和故障开关只供体验，正式产品根据真实配置、额度和请求结果显示状态。
- 网站直达沿用[项目浏览器入口](../../../../src/renderer/src/features/web-resources/open-default-browser-tab.ts)。仅将关键词编码进搜索网址，由网站加载搜索结果。切换项目时保留各自的搜索现场，旧项目未完成的请求不能更新新项目。站点访问失败时留在该标签，不把词自动发给其他渠道。
