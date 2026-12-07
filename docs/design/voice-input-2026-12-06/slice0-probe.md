# 语音输入 Slice 0 · 本地模型实测

> 2026-12-06。依据 [README](./README.md) 中拍板的 D1、D7。Slice 0 属于工程验证，**不算用户功能进度**：
> 做完之后，用户在 Studio 里仍然不能用语音输入。

## 结论（暂定，等真人对照）

**用户现在能做什么、还不能做什么**：Studio 里仍没有语音输入。本轮只确认了本地识别能跑、够快，并给出模型排名。D7 的 Go/No-Go 还定不下来，因为这一轮用的是机器合成语音，还没有和 macOS 系统听写做真人对照。

| 方案（全部 int8、CPU 4 线程）                  | 可用句数  | 平均 MER | 术语命中  | 标点 | 说完到出字（中位） | 16 秒音频耗时 | 加载    | 峰值内存 |
| ---------------------------------------------- | --------- | -------- | --------- | ---- | ------------------ | ------------- | ------- | -------- |
| **X-ASR zh-en 离线 2026-06-03**（136 MB 下载） | **11/20** | **3.6%** | **28/38** | 有   | 514 ms             | 1014 ms       | 6333 ms | 372 MiB  |
| X-ASR zh-en 流式 480ms 2026-06-05（134 MB）    | 5/20      | 7.2%     | 21/38     | 有   | 151 ms             | 137 ms        | 2165 ms | 449 MiB  |
| SenseVoice int8 2025-09-09（166 MB）           | 4/20      | 8.6%     | 14/38     | 无   | 352 ms             | 739 ms        | 1762 ms | 440 MiB  |
| Paraformer-zh int8 2025-10-07（228 MB）        | 2/20      | 11.9%    | 4/38      | 无   | 542 ms             | 1294 ms       | 3409 ms | 399 MiB  |

逐句结果见 [slice0-synthetic-score.md](./slice0-synthetic-score.md)。

**这一轮能确定的**

1. **D1 建议改选 X-ASR 离线版，不选 SenseVoice。** 在同一批音频上，X-ASR 可用句数接近 SenseVoice 的 3 倍，术语命中 28 对 14；它自带标点和大小写，英文输出成 `GitHub Actions`、`typescript`、`preload` 这种形式。SenseVoice 输出全大写，没有标点，还会把 `CI` 拆成 `C R E`。Paraformer 基本不认英文，直接淘汰。
2. **速度满足 D7。** X-ASR 离线版识别 16 秒音频约 1.0 秒，换算到 10 秒音频约 0.6 秒，低于 1.5 秒的线。这还是在机器负载很高的情况下测的（load average 12–37，本机同时有多个会话在跑），实际只会更快。
3. **流式版不值得首期做。** 流式版出字确实快（说完约 0.15 秒），但可用句数不到离线版的一半。agy 设计的“停顿分段 + 离线识别”已经能做到每句话说完 0.5 秒左右出字，体验足够。
4. **加载慢，需要预热。** 冷启动加载 X-ASR 用了 6.3 秒（高负载下测得）。设计里“模型加载中先缓存音频”的状态是必须的；也可以在用户把焦点放进输入框时预先加载。
5. **内存可以接受。** 识别进程峰值约 370 MiB，再加上 Kokoro 朗读约 600 MiB，8 GB 内存的 M1 也能承受。空闲后自动卸载模型仍有必要。

**这一轮不能说明的**

- **和系统听写谁好，这一轮比不出来。** 音频是 macOS `say -v Tingting` 合成的，它把 `tab` 读成“恰普”、`JSON` 读得像“森”，很多漏掉的术语是合成音本身读错了，不是模型听错。合成音频只能用于模型之间的相对排名，**不能用来和系统听写比较，也不能用来判断 Go/No-Go**。
- **没有在正式签名包里测，也没有在 utilityProcess 里测。** 探针用 Electron 43.1.1 的 Node 模式运行（`ELECTRON_RUN_AS_NODE=1`），能复现 Electron 的 V8 内存限制，但不等于 Studio 的 utilityProcess 环境。
- **没有测热词。** X-ASR 官方文档没有提到热词或上下文偏置，按 D6 留到 Slice 3 再看。

## 上线前必须解决的问题

- **X-ASR 权重的许可证没有写明。** 代码仓库（Gilgamesh-J/X-ASR）是 Apache-2.0，但模型权重没有单独的许可证说明，作者自己的发布清单里还写着“待补 LICENSE”。在 Studio 提供下载之前，需要先确认 Hugging Face 模型卡上的许可证，或者直接问作者。确认不了就退回 SenseVoice，它的许可证同样需要另外核对，本轮还没查。
- **X-ASR 的评测数据由作者自己给出**，技术报告还没发布。这再次说明真人对照必不可少。

## 下一步：真人对照（需要你来录）

大约需要 15 分钟。20 句话，每句两步：先录音给本地模型用，再用系统听写说一遍同一句。

```bash
node scripts/asr-probe/record.mjs --out ~/cclink-asr-probe/human
```

- 第一次运行时 macOS 会询问是否允许“终端”使用麦克风，需要允许。
- 如果录到的是没声音的音频，先查一下麦克风编号，再用 `--device :1` 这类参数指定：`ffmpeg -f avfoundation -list_devices true -i ""`。
- 录音只保存在 `~/cclink-asr-probe/human`，不会进入仓库，也不会上传。
- 系统听写那一步，直接在终端提示符后连按两下 Fn，听写完按回车。

录完告诉我，我会对 4 个模型跑真人录音，和 `dictation.txt` 里的系统听写结果一起打分，然后按 D7 给出 Go/No-Go。

## 复现

- 测试句：`scripts/asr-probe/sentences.json`。20 句平时给 Agent 下指令的中英混说句子，共 38 个英文技术词。
- 探针：`scripts/asr-probe/probe.cjs`。逐句识别，记录加载耗时、说完到出字的耗时、约 10 秒音频的识别耗时和峰值内存。
- 打分：`scripts/asr-probe/score.cjs`。规则如下：
  - **MER（混合错误率）**：中文按字计、英文按词计，忽略标点、大小写和英文词内部的空格；
  - **术语命中**：句子里列出的英文技术词，在识别结果中逐字出现（不区分大小写、忽略空格）；
  - **可用**：MER ≤ 10% 且全部术语命中，也就是最多改一两个字就能直接发送。
- 模型来自 sherpa-onnx 官方 `asr-models` 发布页，下载后不放进仓库：

```bash
ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/asr-probe/probe.cjs \
  --model xasr-offline --threads 4 --models-dir <模型目录> --audio-dir <16kHz 单声道 WAV 目录> --out result.json
node scripts/asr-probe/score.cjs --results result.json [--dictation dictation.txt]
```

可选模型：`sensevoice`、`paraformer`、`xasr-offline`、`xasr-stream`。本轮测试环境：Apple M1、8 GB 内存、`sherpa-onnx-node 2.0.1`。
