# Modal GPU 短任务

macOS 下先打开本地项目，再进入「主机 → 云算力 → Modal GPU」。选择本地项目和计费配置，检查 Modal 返回的工作区和环境。主机页与项目 Agent 访问同一份任务记录。

## 准备

- 使用本机安装的 Modal Python CLI。当前适配按 1.7.1 核对，支持 PATH 和 `~/.local/bin/modal` 中由虚拟环境生成的 Python 入口。可使用 `uv tool install modal==1.7.1` 安装。在本机终端运行 `modal token new` 登录。令牌留在 CLI 配置里，不要粘贴到对话。没有 CLI 仍能使用其他主机。
- 朋友的工作区需要先接受邀请，并用自己的账号在该工作区建立单独的 CLI 配置。以页面核验的实际工作区和环境为准。共享工作区成员可能有权读取同一环境内的云端资源。
- 页面按 [GPU 单价](https://modal.com/pricing) 和最长运行秒数估算。本次 GPU 预算只拦截超出估算的提交。CPU、内存、依赖构建、存储、传输和其他任务另计。赠额、实际余额、付款验证和[平台上限](https://modal.com/docs/guide/budgets)需在 Modal 控制台核对。只用赠额时，先确认工作区允许开卡并满足自付限制。停止计算后仍可能产生存储费。

## 试跑与验收

1. 在项目中创建 `gpu_check.py`，写入下方代码。点击「新建任务」，选择该脚本、T4、最长 5 分钟和一个不存在的输出目录。只在接受计费后提交。
2. 记录任务编号。云端受理后退出再打开 Studio，选择同一项目和配置，核对编号和日志。对照 Modal 控制台确认只有一个 Sandbox。
3. 等待 GPU 已释放和结果校验成功，检查项目输出目录下的 `gpu.txt`。内容应包含相同编号和显卡型号。若下载失败，在原项目重试取回，确认没有新增实例。已有文件不会被覆盖。
4. 可另用长一些的脚本测试停止。断网或提交超时时先重新检测，未核实前避免重复提交。若申请已被平台拒绝而未返回编号，请核对控制台是否残留同名任务卷 `cclink-<任务编号>`。失去账号权限或更换令牌后需到原工作区核查资源。

```python
import os
import subprocess
from pathlib import Path

gpu = subprocess.check_output(
    ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], text=True
)
(Path(os.environ["STUDIO_OUTPUT"]) / "gpu.txt").write_text(
    os.environ["STUDIO_JOB_ID"] + "\n" + gpu
)
```

脚本运行目录为 `/project`，远端环境使用 Python 3.11。只上传脚本和明确列出的项目文件，保持相对路径。需要依赖时把根目录或脚本同目录的 `requirements.txt` 加入清单。不要上传含密钥的数据。结果目录中只写普通文件，避免隐藏文件和链接。可复用的数据或检查点写到 `STUDIO_CACHE` 并选择保留，后续任务可复用该目录。训练脚本负责保存和加载检查点。复用会创建新的计费任务。

在原项目对话中可以让 Agent 使用 `modal_estimate` 询价、`modal_status` 核对状态、`modal_run_job` 提交脚本、`modal_job_manage` 停止、取回或清理。关闭标签或退出应用不会发出停止指令。只有云端状态能证明实例已释放。未保留缓存时，自动取回并校验成功后会尝试清理任务卷。保留的缓存、失败任务和清理异常需要在任务页或控制台核对。
