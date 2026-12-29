# Blender 与云端视频模型：AI 眼镜宣发镜头怎么分工

**结论：不用 Blender 替代云端视频模型，而是把它加成镜头来源。优先做「Blender 灰模定机位 → Seedance 2.5 参考生视频」（下称方案 2）。** 产品外形必须准确的镜头，用 Blender 模板直接渲染（方案 1）。功能的真实效果只能实拍。三类镜头放在同一条成片里，由 Studio 逐镜选择来源。

核验日期 **2026-12-03，Asia/Shanghai**。本文没有在本机实测 Blender 出片，也没有调用付费生成。「机位保持准确」「外形不变形」目前主要是厂商的说法，必须用我们自己的镜头实测后才能下结论。

## 1　Studio 现状

| 能力         | 事实                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 云端视频生成 | 已接即梦视频 3.0 Pro（[jimeng-video-provider.ts](../../../../src/main/media-production/providers/jimeng-video-provider.ts)），只支持文字输入，时长 5 秒或 10 秒，逐次确认付费。万相 3.0 只有方案设计，见 [新品发布片](./generative-launch/README.md)。 |
| 整片合成     | 本机 FFmpeg 合成字幕、Logo、CTA、转场和配乐（[media-render-service.ts](../../../../src/main/media-production/media-render-service.ts)）。                                                                                                              |
| Blender      | 只接入了产品造型：主进程查找 Blender.app，用固定的建模脚本在后台运行，输出 `.blend` 和 GLB（[product-shape/service.ts](../../../../src/main/cad/product-shape/service.ts)）。没有接入视频渲染。                                                        |
| 开发机       | 2026-12-03 这台 Mac 没有安装 Blender。                                                                                                                                                                                                                 |

## 2　业界在用的三种做法

### 方案 1：Agent 操作 Blender，Blender 直接渲染成片

- **生态**：Blender 开发者官方的 MCP 连接器于 2026-04-28 随 Anthropic 的创意工具连接器一起发布，基于 Blender Python 接口。社区开源的 blender-mcp 在 2026-11 约 3.4 万星，衍生出不少带渲染、转台、关键帧工具的分支，也有支持 MCP 的云渲染农场。
- **擅长**：搭场景、批量修改、产品转台、图形动画、2.5D 动画。
- **短板**：多份评测意见一致，动画曲线、节奏，尤其是相机运动，仍要大量人工修正；有机形体效果差；token 消耗大。也有人建议复杂场景让模型写脚本、在后台无界面运行 Blender，比通过 MCP 一步步操作更稳。

### 方案 2：Blender 灰模定机位，云端模型渲染画面

- **做法**：在 Blender 里用无材质的几何体摆好人物替身、产品位置和相机路径，渲染一段素模视频，作为参考视频交给视频模型。模型保留构图和机位，补上光影、材质和环境。
- **Seedance 2.5**：字节官方博客写明可以从无贴图 3D 模型的渲染里读取布局、姿态和机位，并根据几何推算光照；即梦另有配套的素模渲染插件。火山方舟的创建视频任务接口支持最多 10 个参考视频、30 张参考图、10 段参考音频，单条最长 30 秒，也支持编辑（`edit`）和延长（`extend`）已有视频。
- **本地路线**：Blender 导出精确的深度、轮廓或姿态通道，交给 Wan VACE 这类模型按控制信号生成。从 3D 场景直接导出的深度比 AI 估算的准，帧与帧之间也不闪，但需要独立 GPU。
- **风险**：机位保持度没有找到独立测试；产品外形仍可能被模型改掉；上传的灰模不含材质，但未发布样机的轮廓会一起上传。

### 方案 3：Agent 直接产出可编辑的动画工程

快手 GameMind Lab 的 Cutscene Agent（2026-04）用一个导演 Agent 协调动画、镜头和音效子 Agent，通过 MCP 操作游戏引擎，交付的是美术能继续修改的过场动画序列，不是视频文件。SimWorlds（2026-07）认为，从文字端到端生成带运动和物理的动态 3D 场景还没有被完整实现。这条路仍处在研究阶段，Studio 暂不跟进。

## 3　AI 眼镜宣发的分工

一句话判断：**画面主角是眼镜本身、需要与真机一致，用方案 1；主角是人、场景和情绪，但机位要可控，用方案 2；功能证明用实拍。**

| 镜头                                 | 来源             | 理由                                                                   |
| ------------------------------------ | ---------------- | ---------------------------------------------------------------------- |
| 转台、镜腿展开、结构拆解、四种配色   | 方案 1           | 产品外形必须准确；配色只改材质参数，运动轨迹完全一致；内部结构不用外发 |
| 通勤人物，镜头环绕推近到戴眼镜的侧脸 | 方案 2           | Blender 定人物站位、眼镜位置和相机路径，写实质感交给模型；眼镜不进特写 |
| 光线穿过镜片的抽象开场               | 方案 1 或 2      | 要和产品镜头画风统一选 1，要写实光影选 2                               |
| 拍照画质、翻译字幕、续航、真人佩戴   | 实拍或真机录屏   | 生成画面属于伪造演示，有广告合规风险                                   |
| 无需机位控制的空景、氛围             | 纯文字或图生视频 | 现有即梦或万相即可，不必搭灰模                                         |

### Blender 也能做电影镜头，为什么不让它包揽写实画面

能做到，但成本不在工具本身。拉脱维亚动画长片《猫猫的奇幻漂流》（Flow）用 Blender 制作、EEVEE 渲染，靠的是美术团队多年的建模、绑骨、动画和打灯工作。Studio 的场景是由 Agent 操作、没有 3D 美术，要求在分钟级出一个镜头。写实真人角色动画是 3D 里最难的部分，没有美术参与时很容易落入恐怖谷，所以写实部分交给方案 2 的云端模型。

## 4　对 Studio 的含义

1. **方案 2 的接入成本最低。** Studio 已有火山引擎签名代码，也已能在后台运行 Blender。但 Seedance 2.5 走方舟 API，与现有即梦视频 3.0 Pro 接口不同，需要新的视频生成适配器。
2. **Blender 侧用固定模板，不放开 MCP 自由操作。** 外部评测已证实 Agent 做相机和动画不稳定；Blender Python 也能执行任意代码。模板负责场景与相机路径，Agent 只填参数，每次运行前由用户确认。这与产品造型的固定建模脚本做法一致。
3. **状态所有者不变。** 灰模参数和采用关系归 MediaProjectService；参考视频和生成结果归 MediaAssetService；Blender 渲染和云端生成任务进入现有任务账本，取消或重启后可恢复。查找 Blender 的逻辑从产品造型中抽成共用模块。
4. **失败降级。** 没装 Blender 时，镜头仍可走纯文字或图生视频；没配方舟密钥时，灰模仍可作为预演片段导出；任一镜失败都不影响其他镜头和整片导出。
5. **实测再定论。** 实现前用 2–3 个真实镜头测三件事：机位保持度、眼镜轮廓是否变形、单镜费用与耗时。

## 5　C0 实测记录（2026-12-04）

按 [机位稿实验边界](../../../features/video-creation-project-design.md#机位稿前置实验与未交付边界) 的 C0 执行。探针脚本和产物在 [camera-layout/c0](./camera-layout/c0/)，不是产品代码。

**第 1 问：Blender 能否后台出片、多快？通过。**

- 环境：Apple M1，macOS 26.5.1，Blender 5.3.0（Homebrew cask，来自 download.blender.org）。
- 脚本 [orbit_probe.py](./camera-layout/c0/orbit_probe.py)：程序化胶囊人前行、眼镜替身、街边方块，相机从正面 10° 环绕到侧面 85°，距离 6 m 推到 1 m，缓入缓出；Workbench 引擎。
- 5 秒、24 fps、120 帧：横版 1280×720 渲染 3.5 秒、整个进程约 5 秒；竖版 720×1280 相同。首次冷启动约 11 秒。峰值内存约 650 MB。
- 产物：H.264 yuv420p MP4（约 240 KB）、首帧 PNG、逐帧相机 JSON（约 24 KB）。分辨率、帧率和编码都在方舟参考视频的要求范围内。
- 发现一个模板问题：路边方块离人物 4 m 时，环绕到 45° 左右镜头会贴到墙上。模板必须让场景道具留在最大环绕半径之外，C1 的参数校验要包含这一条。

![横版探针：0、1.7、3.3、4.9 秒](./camera-layout/c0/probe-16x9.png)

![竖版探针](./camera-layout/c0/probe-9x16.png)

**第 2 问：参考视频怎么传？文档层面未通过，留一条待实测的路。**

依据火山方舟官方文档的 [创建视频生成任务](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)、[上传文件](https://docs.volcengine.com/docs/ark/upload-files-api?lang=zh) 和 [真人人像素材](https://ark.volcengine.com/docs/upload-real-person-portrait-assets)：

- 参考视频写作 `video_url` 加角色 `reference_video`，地址只能是公网 URL 或素材库 `asset://` ID。图片和音频可以用 Base64，视频不行。
- 素材库面向真人人像，只能在控制台扫码、实名、做人脸校验后入库，没有上传本机视频的接口。
- 待实测：Files API（`POST /api/v3/files`，`purpose=user_data`）上传后返回 24 小时有效、最多下载 100 次的 `download_url`。若它能填进 `video_url`，就不需要自建对象存储。文档没有写明是否允许。
- 其他限制：参考视频 mp4/mov，2–30 秒，480p–4K，24–60 fps，单个小于 200 MB，请求体不超过 64 MB；Seedance 2.5 与 2.0 不接受含真人人脸的参考图或视频；结果视频地址只保留 24 小时；任务编号保留 7 天；开通需账户余额不低于 200 元；单价未查到。

**第 3 问：真实提交一次。** 待用户对账号、镜头和费用单独授权。

## 来源

- [Claude for Creative Work — Anthropic](https://www.anthropic.com/news/claude-for-creative-work) · [9to5Mac 报道](https://9to5mac.com/2026/04/28/anthropic-releases-9-new-claude-connectors-for-creative-tools-including-blender-and-adobe/)
- [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp) · [星数记录](https://enterprisedna.co/directories/mcp/ahujasid-blender-mcp) · [claude-blender](https://github.com/minihellboy/claude-blender) · [mcp-blender-agent](https://github.com/PoBruno/mcp-blender-agent) · [JANCTION Render](https://render.janction.jp/best-render-farms-for-ai-agents)
- [MindStudio 实测](https://www.mindstudio.ai/blog/claude-blender-mcp-real-world-performance) · [Blender MCP 动画用例](https://blendermcp.org/zh-cn/use-cases/animation) · [Curious Refuge 教程](https://curiousrefuge.com/blog/how-to-control-ai-videos-with-blender-and-claude)
- [Seedance 2.5 官方介绍](https://seed.bytedance.com/en/blog/one-take-creation-flexible-referencing-introducing-seedance-2-5) · [Dreamina Blender 工作流](https://dreamina.capcut.com/seedance/seedance-2-5-blender-workflow) · [Atlas Cloud 教程](https://www.atlascloud.ai/blog/tips/claude-blender) · [Picsart 教程](https://picsart.com/blog/create-with-blender-mcp-and-picsart-mcp-in-claude/)
- [火山方舟 Seedance 2.5 教程](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh) · [创建视频生成任务 API](https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api)
- [Blender 深度引导脚本](https://dev.to/neeraj_sharma_757fbb49aa7/make-ai-video-follow-your-camera-a-tested-blender-script-for-depth-guided-video-models-5890) · [Blender 到 ComfyUI](https://www.runcomfy.com/comfyui-workflows/blender-to-comfyui-ai-renderer-2-0-workflow-cinematic-video-output) · [fal Blender 扩展](https://github.com/fal-ai/fal-blender-extension)
- [Cutscene Agent (arXiv 2604.25318)](https://arxiv.org/html/2604.25318v1) · [SceneCraft (arXiv 2403.01248)](https://arxiv.org/abs/2403.01248) · [SimWorlds (arXiv 2607.01766)](https://arxiv.org/pdf/2607.01766)

**后续产品设计**：方案 2 的产品方案见 [机位稿：先在本机定机位，再选渲染方式](./camera-layout/README.md)。设计不绑定具体模型，渠道按能力声明接入。
