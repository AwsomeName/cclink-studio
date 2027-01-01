# Kaggle GPU 离线任务

在 macOS 的「主机 → 云端 GPU 算力 → Kaggle GPU」查看本机 Kaggle 账号的每周 GPU、TPU 配额和这台 Studio 提交的任务。进入页面就会检测，无需先打开项目或登录 CCLink。切换 Kaggle 账号后点「重新检测」。列表按账号隔离，项目筛选只影响任务表。

## 准备本机 CLI

在本机终端执行以下命令，按 Kaggle 提示完成登录。Studio 不代填登录信息。

```sh
uv tool install kaggle
kaggle auth login
```

建议使用 Python 3.11 或更新版本。离线测试组合为 kaggle 2.2.6 和 kagglesdk 0.1.40。也可以在 [Kaggle API 设置](https://www.kaggle.com/settings/api)生成凭证，按官方方式配置 `~/.kaggle/access_token` 或旧版 `~/.kaggle/kaggle.json`，文件权限建议设为 600。请勿把凭证放进项目、脚本或消息。Studio 使用本机 CLI 所在的 Python 环境。官方库可能缓存账号、刷新 OAuth 凭证。认证失效时请自行重登。

剩余时长按总量减已用计算。预留时长单列，缺项显示「—」。有预留但没有相应运行任务时，检查其他 Notebook 或会话。设备、可用额度和超时上限以平台实际分配为准。

## 提交与续训

1. 打开普通本地项目，点「新建任务」。选项目、UTF-8 的 Python 入口和项目内尚不存在的取回目录。选择 CPU 或 NvidiaTeslaT4，最长运行时间必填 1–720 分钟，默认 60 分钟。
2. 逐行填写需要的附加文件。单脚本直接推送。多文件打包到临时私有 Dataset，平台确认就绪后才推送。已有 Dataset 填 `owner/slug`，只读挂载。Kernel 和临时数据集均为私有。依赖不会自动安装，联网默认关闭。
3. 核对上传清单和源码，避免把密钥写进普通文件。只允许离线训练和推理，不用于 SSH、常驻服务、代理或挖矿。确认后查看原编号的状态和日志。日志来自脚本，仅作不可信文本查看。日志脱敏只能尽力而为，脚本不应打印凭证。
4. 在私有检查点区选「续训」。可选来源限同账号、同原项目、已完成且有检查点的前序任务。Studio 通过 `kernel_sources` 挂载前序输出。脚本负责读写检查点。挂载或摘要核验失败会停止本次训练。

下面的脚本可用于小样验收。首次任务写出 1，续训写出 2。

```python
import os
from pathlib import Path

previous = os.environ.get("STUDIO_RESUME_DIR")
step = int((Path(previous) / "step.txt").read_text()) if previous else 0
step += 1
(Path(os.environ["STUDIO_CHECKPOINT"]) / "step.txt").write_text(str(step))
(Path(os.environ["STUDIO_OUTPUT"]) / "result.txt").write_text(str(step))
print("step", step, flush=True)
```

Studio 单次上传含入口最多 64 个文件，共 256 MiB。入口最多 1 MiB，单个附加文件最多 64 MiB。拒绝隐藏路径、链接、越界、重名和常见凭证文件。云端结果写到 `STUDIO_OUTPUT`，检查点写到 `STUDIO_CHECKPOINT`。下载只取结果，按清单核验大小和 SHA-256，不解压、不执行。输出清单最多 1000 个文件，单文件最多 2 GiB，取回总量最多 4 GiB。

## 停止、取回与清理

- 如需提前结束，点「在 Kaggle 页面取消」，在任务页点 Stop。Studio 会继续轮询。只有平台返回 `CANCEL_ACKNOWLEDGED` 才显示已取消。关闭页面、退出 Studio 或达到填写的时限均不能证明平台已停止。
- 推送中断且回执不明时，保留原任务编号、目录和引用。重启后只查询原任务。请勿重新提交。数据集上传中断也不会在重启后自动发起推送。
- 完成后打开原项目，点「取回结果」。校验通过后一次性写入新目录。已有目录、同路径替换的项目和链接会被拒绝。若目标已被占用，请先核对并自行移走冲突目录。
- 仍被运行中或状态不明的任务引用时不能清理。已完成且有结果时先取回。核实无结果时可以直接清理。原项目永久丢失时，可在 Kaggle 页面自行删除资源，再回 Studio 重新检测。
- 在界面二次确认后，先删该任务的 Kernel，再删它创建的临时集。部分失败时再次清理，只处理剩余项。清理无法撤销，不删除本地结果、上游任务或用户挂载的已有数据集。清理期间不要在网页同时修改资源版本。

## 真人验收

用自有测试账号，先在无项目状态核对登录和两类配额，再分别运行 CPU 单脚本和 T4 多文件任务。检查平台私有标记、挂载、实际显卡、联网、超时和运行日志。重启后核对原编号与日志，关闭原项目检查取回禁用，再重开并比对文件。续训期间确认父任务不能清理。另起测试任务在网页停止，核对平台回执与预留变化。最后清理临时资源并核实本地结果和已有数据集仍在。四个 Agent 工具见[工具矩阵](agent-system.md#工具定义)。真实云端行为仍待账号验收。
