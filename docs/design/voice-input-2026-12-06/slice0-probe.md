# 语音输入 Slice 0 · 本地模型实测

> 2026-12-06 至 12-07。依据 [README](./README.md) 中拍板的 D1、D7。Slice 0 属于工程验证，**不算用户功能进度**：做完之后，用户在 Studio 里仍然不能用语音输入。
>
> 用户没有时间录 20 句真人对照，因此改为两项替代：
>
> - 真人语音换成公开的中英混说语料 ASCEND；
> - “连按 Fn 系统听写”换成 macOS 26 Speech 框架里的 `DictationTranscriber`，用它自动识别同一批音频。

## 结论：Go，模型改用 X-ASR 离线版

**用户现在能做什么、还不能做什么**：Studio 里仍然没有语音输入。本轮确认了三件事：本地模型在中英混说上明显好于系统听写的替身，速度达到 D7，候选模型的许可证允许分发。可以进入 Slice 1。

**D7 判定**

| 止损线                       | 结果                                                                                                                | 判定 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---- |
| 本地模型可用率不低于系统听写 | 真人语料上，X-ASR 离线版可用 82/225 句，`DictationTranscriber` 只有 16/225；合成的 Agent 指令上分别是 11/20 和 3/20 | 通过 |
| 10 秒音频识别耗时 ≤ 1.5 秒   | X-ASR 离线版识别约 12 秒音频用了 0.29 秒（机器空闲时测）；高负载时识别 16 秒音频约 1.0 秒                           | 通过 |

**D1 定案：X-ASR zh-en 离线版**（`sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03`，下载 136 MB，解压后 175 MB）。理由：

- 在两套数据上都排第一；
- 自带标点和大小写；
- 不用额外的标点模型，`sherpa-onnx-node 2.0.1` 可以直接加载。

SenseVoice 排第二，作为备选。Paraformer 基本不认英文，淘汰。流式版首期不用，原因见第 3 节。

## 1. 真人语料：ASCEND

[ASCEND](https://huggingface.co/datasets/CAiRE/ASCEND)（HKUST CAiRE，CC BY-SA 4.0）是普通话和英文混说的真人对话录音。本轮从测试集和验证集里只挑“混说”的句子，长度限制在 2–15 秒，每位说话人最多取 50 句，共 225 句、约 18 分钟、5 位说话人。参考文本里有 853 个英文词，全部当作“术语”统计。

| 方案（全部 int8、CPU 4 线程） | 可用句数   | MER（总） | 英文词命中  | 说完到出字（中位） | ~12 秒音频耗时 | 加载    | 峰值内存 |
| ----------------------------- | ---------- | --------- | ----------- | ------------------ | -------------- | ------- | -------- |
| **X-ASR 离线**                | **82/225** | **13.5%** | **686/853** | 102 ms             | 285 ms         | 2254 ms | 587 MiB  |
| X-ASR 流式 480ms              | 72/225     | 14.9%     | 672/853     | 137 ms             | 104 ms         | 2580 ms | 762 MiB  |
| SenseVoice                    | 45/225     | 16.4%     | 561/853     | 106 ms             | 323 ms         | 758 ms  | 480 MiB  |
| Paraformer-zh                 | 1/225      | 30.9%     | 106/853     | 87 ms              | 247 ms         | 1534 ms | 574 MiB  |
| Apple `DictationTranscriber`  | 16/225     | 27.5%     | 335/853     | 669 ms             | —              | —       | —        |

典型差异（摘自 ASCEND 参考文本）：

- 参考“我们还是不能够 trust AI”：X-ASR 识别为“trust ai”，苹果识别为“Tracy”。
- 参考“robotics mix with language application”：X-ASR 完全正确，苹果识别为“robot 就是 Robo fat”。

语料是香港学生的日常对话，有口头语和缩写，所以所有方案的绝对错误率都偏高。**本轮只看各方案之间的相对差距。**

## 2. 合成的 Agent 指令

这一组是 20 句平时给 Agent 下指令的句子，共 38 个技术词，用 macOS `say -v Tingting` 合成。合成音本身就会把 `tab`、`JSON` 读错，所以只能看相对排名。

| 方案                         | 可用句数  | MER（总） | 术语命中  |
| ---------------------------- | --------- | --------- | --------- |
| **X-ASR 离线**               | **11/20** | **3.4%**  | **28/38** |
| X-ASR 流式 480ms             | 5/20      | 6.8%      | 21/38     |
| SenseVoice                   | 4/20      | 8.4%      | 14/38     |
| Paraformer-zh                | 2/20      | 11.8%     | 4/38      |
| Apple `DictationTranscriber` | 3/20      | 12.5%     | 7/38      |

逐句结果见 [slice0-synthetic-score.md](./slice0-synthetic-score.md)。苹果的典型错误：`pnpm typecheck` 识别成“PMP Mac”，`Zustand` 识别成“Justin”，`Electron` 识别成“Electra”。

## 3. 对 Slice 1 设计的影响

1. **用“停顿分段 + 离线识别”，首期不做流式。** 离线版识别一句话只要约 0.1 秒（机器空闲时），每句说完就能马上出字，体验已经够好。流式版在两套数据上都不如离线版准，内存还多约 175 MiB。
2. **需要预热。** 加载时间在 2.3 秒（空闲）到 6.3 秒（高负载）之间。设计里“模型加载中先缓存音频”这一步必须做，用户开口前的话不能丢。也可以在焦点进入输入框时提前加载。
3. **空闲后卸载模型。** 识别进程峰值 370–590 MiB，Kokoro 朗读约 600 MiB。两者都在用时，8 GB 内存的 Mac 会比较吃紧，所以识别进程空闲 5 分钟就退出。
4. **以后做热词要另找办法。** X-ASR 官方没有说明支持热词或上下文偏置，Slice 3（D6）如果要做常用词表，优先考虑识别后做文本替换。
5. **模型分发方式。** 继续沿用 `runtime-resource-manager`，按用户点击才下载，并校验 SHA-256。下载源是 sherpa-onnx 官方 `asr-models` 发布页，和 Kokoro 一样。

## 4. 许可证

- **X-ASR**：代码仓库（Gilgamesh-J/X-ASR）是 Apache-2.0；权重仓库 `GilgameshWind/X-ASR-zh-en` 在 Hugging Face 上的元数据也标的是 `license: apache-2.0`，可以由用户按需下载。打包或提供下载时，要随附许可证说明和来源。
- **ASCEND**：CC BY-SA 4.0，只用于本地评测。仓库里只保留汇总数字和上面两处短引用，不收录音频和完整转写。

## 5. 这一轮仍然不能证明的

- **`DictationTranscriber` 只是系统听写的替身。** 它离线识别整段文件；真人连按 Fn 时，系统听写可能会参考输入框上下文、做逐句修正，效果有可能比替身好。本轮没有做真人对照。不过两套数据上的差距都很大（可用句数相差约 4–5 倍），不太可能被这一点推翻。
- **没有在正式签名包或 utilityProcess 里测。** 探针用 Electron 43.1.1 的 Node 模式运行（`ELECTRON_RUN_AS_NODE=1`）。按 [README](./README.md) 的要求，Slice 1 必须在正式签名包里验收麦克风权限（`audio-input` entitlement）和真实录音链路。
- **没有用你本人的口音和真实工作语句测。** Slice 1 交付后，你直接在 Studio 里用，就是真人验收。

## 复现

脚本都在 `scripts/asr-probe/`：

| 文件                    | 作用                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `sentences.json`        | 20 句 Agent 指令测试句，以及每句要检查的技术词                                            |
| `probe.cjs`             | 加载一个 sherpa-onnx 模型，逐句识别目录里的 WAV，记录耗时、内存和识别结果                 |
| `apple-dictation.swift` | 用 macOS 26 的 `DictationTranscriber` 识别同一批 WAV，作为系统听写的替身                  |
| `score.cjs`             | 计算 MER、术语命中和可用句数；加 `--refs` 换参考集，`--auto-terms` 把参考里的英文词当术语 |
| `record.mjs`            | 真人录音和系统听写对照工具，供以后补测                                                    |

**打分规则**

- **MER（混合错误率）**：中文按字计，英文按词计；忽略标点、大小写和英文词内部的空格；按全部句子的总错误数除以总词数计算。
- **可用**：一句话的 MER ≤ 10%，并且所有术语都识别正确，也就是最多改一两个字就能直接发送。

**测试环境**：Apple M1、8 GB 内存、macOS 26.6.2、Electron 43.1.1、`sherpa-onnx-node 2.0.1`。

```bash
ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/asr-probe/probe.cjs \
  --model xasr-offline --threads 4 --models-dir <模型目录> --audio-dir <16kHz 单声道 WAV 目录> --out result.json
swiftc -O -parse-as-library scripts/asr-probe/apple-dictation.swift -o /tmp/apple-dictation
/tmp/apple-dictation <WAV 目录> zh_CN > apple.tsv
node scripts/asr-probe/score.cjs --results result.json --dictation apple.tsv --dictation-label "Apple" [--refs refs.json --auto-terms]
```
