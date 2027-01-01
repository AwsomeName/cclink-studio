"""One isolated Modal CLI interpreter per request. Only the JSON reply goes to stdout."""

import hashlib
import io
import json
import os
import re
import sys
from pathlib import Path

APP = "cclink-studio-gpu"
MARKER = "studio-owner"
MANIFEST = "studio-result.json"
LOG = "studio.log"
LOG_LIMIT = 16384
# Keep the list of paths (including JSON escaping) inside the parent's 1 MiB pipe.
MANIFEST_LIMIT = 768 * 1024
SECRET = (r"(?i)\b(?:ak-|as-|sk-|ghp_|github_pat_|hf_)[\w-]+"
          r"|(?:authorization|cookie|token|bearer|secret|password|api[_-]?key|signature)[^\n]*"
          r"|https?://[^/\s:@]+:[^/\s@]+@")


class Problem(Exception):
    """Only constant, user-facing messages may cross the process boundary."""


def require(ok, message):
    if not ok:
        raise Problem(message)


def fingerprint(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def redact(text):
    text = re.sub(SECRET, "[已隐藏]", text)
    return re.sub(r"(?is)-----BEGIN [^-]*PRIVATE KEY-----.*", "[已隐藏]", text)


def identity(probe=False):
    # Exactly the RPC used by Modal 1.7.1's 'modal token info'. Use its client
    # and event loop so that lookup and subsequent SDK actions share credentials.
    from modal._utils.async_utils import synchronizer
    from modal.client import _Client
    from modal.environments import Environment
    from modal_proto import api_pb2

    @synchronizer.create_blocking
    async def info():
        client = await _Client.from_env()
        token = await client._stub.TokenInfoGet(api_pb2.TokenInfoGetRequest())
        visibility = {}
        if probe:
            # Only a boolean crosses the bridge. Member enumeration may be restricted.
            try:
                import asyncio
                from google.protobuf.empty_pb2 import Empty
                members = (await asyncio.wait_for(client._stub.WorkspaceMembersList(Empty()), 3)).members
                if members:
                    visibility["shared"] = len(members) > 1
            except Exception:
                pass
        return token, visibility

    token, visibility = info()
    env = Environment.from_context().hydrate()
    require(token.workspace_id and token.workspace_name and token.token_id and env.name and env.object_id,
            "无法核实 Modal 工作区、环境或凭证，请检查本机配置")
    return dict(account=redact(token.workspace_name), environment=redact(env.name) if probe else env.name,
                owner=fingerprint(token.workspace_id, env.object_id, token.token_id), **visibility)


def relative(name):
    require(isinstance(name, str) and 0 < len(name) <= 512 and not name.startswith("-")
            and not re.search(r"[\x00-\x1f:\\<>]", name)
            and all(p and not p.startswith(".") and p.strip() == p for p in name.split("/")),
            "任务文件路径不安全，请检查相对路径和隐藏文件")
    return name


def stage_path(request):
    stage = Path(request["stage"])
    require(stage.is_absolute() and not stage.is_symlink() and stage.is_dir(), "任务临时目录无效")
    return stage


def job_id(value):
    require(isinstance(value, str) and re.fullmatch(r"studio-[0-9a-f]{24}", value), "任务编号无效")
    return value


# No client, SDK, credentials or user-supplied source interpolated into this
# entrypoint. Modal's Volume mounts enable background commits. Close the log,
# flush output and publish the manifest last, then let PID 1 exit.
RUNNER = f"SECRET = {SECRET!r}\n" + r"""
import hashlib, json, os, re, shutil, stat, subprocess, sys
from pathlib import Path

job, script, keep, resume = sys.argv[1:]
output = Path(os.environ["STUDIO_OUTPUT"])
cache = Path(os.environ["STUDIO_CACHE"])
root = output.parent
output.mkdir()
cache.mkdir()
if resume == "1":
    shutil.copytree("/previous", cache, dirs_exist_ok=True, symlinks=True)

try:
    with (root / "studio.log").open("xb", buffering=0) as log:
        proc = subprocess.Popen([sys.executable, "-u", script],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        hidden = False
        for chunk in iter(lambda: proc.stdout.readline(65536), b""):
            if hidden:
                if b"-----END " in chunk and b"PRIVATE KEY-----" in chunk:
                    hidden = False
                continue
            if b"-----BEGIN " in chunk and b"PRIVATE KEY-----" in chunk:
                hidden = True
                chunk = b"[redacted]\n"
            elif len(chunk) == 65536 and not chunk.endswith(b"\n"):
                # Don't split a potential credential at a chunk boundary.
                while chunk and not chunk.endswith(b"\n"):
                    chunk = proc.stdout.readline(65536)
                chunk = b"[oversized log line omitted]\n"
            else:
                chunk = re.sub(SECRET, "[已隐藏]", chunk.decode("utf-8", "replace")).encode()
            log.write(chunk)
            sys.stdout.buffer.write(chunk)
        if proc.wait():
            sys.exit(proc.returncode if proc.returncode > 0 else 1)
finally:
    if keep != "1":
        shutil.rmtree(cache)
    os.sync()

files = []
if output.is_symlink() or not output.is_dir():
    sys.exit("Invalid output directory")
for path in sorted(output.rglob("*")):
    meta = path.lstat()
    if stat.S_ISDIR(meta.st_mode):
        continue
    if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1:
        sys.exit("Expected a regular output file")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    files.append(dict(path=path.relative_to(output).as_posix(), size=meta.st_size, sha256=digest))
with (root / "studio-result.json").open("x") as stream:
    json.dump(dict(id=job, files=files), stream, separators=(",", ":"))
os.sync()
"""


def read_small(volume, path, limit):
    data = bytearray()
    for chunk in volume.read_file(path):
        require(len(data) + len(chunk) <= limit, "任务清单或标识过大")
        data.extend(chunk)
    return bytes(data)


def write_verified(volume, directory, entry):
    # Open every component relative to the pinned staging directory. Never follow
    # a symlink, truncate a file, or accept a short/oversized stream.
    parts = entry["path"].split("/")
    fd = os.dup(directory)
    try:
        for part in parts[:-1]:
            try:
                os.mkdir(part, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
            parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = parent
        dest = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        digest = hashlib.sha256()
        size = 0
        with os.fdopen(dest, "wb") as out:
            for chunk in volume.read_file("output/" + entry["path"]):
                size += len(chunk)
                require(size <= entry["size"], "结果文件超出清单大小")
                digest.update(chunk)
                out.write(chunk)
            require(size == entry["size"] and digest.hexdigest() == entry["sha256"],
                    "结果文件大小或 SHA-256 校验失败，请重新取回")
    finally:
        os.close(fd)


def download(volume, stage, job):
    try:
        manifest = json.loads(read_small(volume, MANIFEST, MANIFEST_LIMIT))
    except FileNotFoundError:
        raise Problem("结果清单尚未写入，请稍后重试取回")
    except (ValueError, UnicodeError):
        raise Problem("结果清单格式无效")
    require(isinstance(manifest, dict) and manifest.get("id") == job
            and isinstance(manifest.get("files"), list), "结果清单与任务不符")
    files = []
    for entry in manifest["files"]:
        require(isinstance(entry, dict) and type(entry.get("size")) is int and entry["size"] >= 0
                and isinstance(entry.get("sha256"), str) and re.fullmatch("[0-9a-f]{64}", entry["sha256"]),
                "结果清单的大小或摘要无效")
        files.append(relative(entry.get("path")))
    require(len(set(files)) == len(files), "结果清单包含重复文件")
    directory = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require(not os.listdir(directory), "结果临时目录非空，已拒绝覆盖")
        for entry in manifest["files"]:
            write_verified(volume, directory, entry)
    finally:
        os.close(directory)
    return dict(files=files)


def lifecycle(state):
    if state.state.value == "unknown":
        return "unknown", False, "平台尚未确认运行状态"
    if state.state.value != "terminated":
        return "running", False, "等待平台确认停止" if state.state.value == "terminating" else None
    reason = state.termination_reason.value if state.termination_reason else "unknown"
    if reason == "exited" and state.exit_code in (None, 0):
        return "succeeded", True, None
    if reason == "user_terminated":
        return "stopped", True, None
    interruptions = {
        "preempted": "平台抢占了实例", "timeout": "任务达到最长运行时间",
        "idle_timeout": "实例空闲超时", "app_stopped": "云端应用已停止",
        "platform_error": "平台发生故障", "spend_limit": "工作区或环境达到消费上限",
        "memory_contention": "平台内存不足",
    }
    if reason in interruptions:
        return "interrupted", True, interruptions[reason]
    if reason == "unknown":
        return "unknown", True, "平台已确认释放，退出原因未知"
    errors = {"start_failed": "实例启动失败", "scheduling_timeout": "平台调度超时",
              "memory_limit": "任务超出内存限制", "memory_thrashing": "任务内存不足",
              "security_policy": "平台安全策略拒绝执行"}
    return "failed", True, errors.get(reason, f"任务执行失败，退出码 {state.exit_code}")


def logs(sandbox, volume):
    try:
        tail = "".join(line.message for line in sandbox.logs.tail(100))
        if tail:
            return redact(tail)[-LOG_LIMIT:]
    except Exception:
        pass  # Log retention and access are independent of lifecycle status.
    if volume:
        try:
            data = b""
            for chunk in volume.read_file(LOG):
                data = (data + chunk)[-2 * LOG_LIMIT:]
            return redact(data.decode("utf-8", "replace"))[-LOG_LIMIT:]
        except Exception:
            pass
    return ""


class Workspace:
    def __init__(self, sdk, owner, environment, **_):
        self.sdk = sdk
        self.owner = owner
        self.env = environment

    def sandbox_tag(self, job):
        return fingerprint(self.owner, job, "sandbox")[:48]

    def sandbox(self, job, expected=None):
        # Never stop an arbitrary ID supplied by a caller. Name lookup works
        # even if Studio was killed before Sandbox.create returned its ID.
        try:
            box = self.sdk.Sandbox.from_name(APP, job, environment_name=self.env, include_terminated=True)
        except self.sdk.exception.NotFoundError:
            return None
        require(not expected or box.object_id == expected, "任务与云端实例编号不符")
        require(box.get_tags().get("studio") == self.sandbox_tag(job),
                "无法核实云端实例归属")
        return box

    def volume(self, job):
        volume = self.sdk.Volume.from_name("cclink-" + job, environment_name=self.env).hydrate()
        try:
            marker = read_small(volume, MARKER, 128)
        except FileNotFoundError:
            raise Problem("任务卷缺少归属标识，已拒绝访问")
        for keep in (True, False):
            if marker == fingerprint(self.owner, job, volume.object_id, keep).encode():
                return volume, keep
        raise Problem("任务卷归属不匹配，已拒绝访问")

    @staticmethod
    def cache_ready(volume, keep):
        if not keep:
            return False
        try:
            return any(entry.type.name == "FILE" and entry.size > 0
                       for entry in volume.iterdir("cache", recursive=True))
        except (FileNotFoundError, NotADirectoryError):
            return False

    def run(self, request, job):
        stage = stage_path(request)
        script = relative(request["script"])
        gpu, minutes, keep = request["gpu"], request["minutes"], request.get("keepCache", False)
        require(type(minutes) is int and 1 <= minutes <= 60 and gpu in ("T4", "L4", "A100-80GB")
                and type(keep) is bool, "显卡、时长或缓存参数无效")
        require(script.endswith(".py") and (stage / script).is_file(), "暂存目录缺少 Python 脚本")
        for path in stage.rglob("*"):
            relative(path.relative_to(stage).as_posix())
            require(not path.is_symlink() and (path.is_dir() or path.is_file() and path.stat().st_nlink == 1),
                    "暂存目录含链接或特殊文件")
        mounts = {}
        if request.get("cache") is not None:
            previous = job_id(request["cache"])
            old, retained = self.volume(previous)
            source = self.sandbox(previous)
            require(source and lifecycle(source.status())[1], "旧任务尚未确认已释放")
            require(self.cache_ready(old, retained), "旧任务没有已保留的缓存文件")
            mounts["/previous"] = old.with_mount_options(read_only=True, sub_path="/cache")

        image = self.sdk.Image.debian_slim(python_version="3.11")
        for req in (stage / "requirements.txt", (stage / script).with_name("requirements.txt")):
            if req.is_file():
                image = image.pip_install_from_requirements(str(req))
                break
        image = image.add_local_dir(str(stage), remote_path="/project")
        app = self.sdk.App.lookup(APP, environment_name=self.env, create_if_missing=True)
        # Upload inputs and build dependencies before allocating durable storage or a GPU.
        image.build(app)
        name = "cclink-" + job
        # Atomic create-or-fail. Never attach to a pre-existing task volume.
        request["_allocation_started"] = True
        self.sdk.Volume.objects.create(name, environment_name=self.env, allow_existing=False)
        volume = self.sdk.Volume.from_name(name, environment_name=self.env).hydrate()
        marker = fingerprint(self.owner, job, volume.object_id, keep).encode()
        with volume.batch_upload() as batch:
            batch.put_file(io.BytesIO(marker), MARKER)
        mounts["/studio"] = volume
        # From this point a lost reply can mean a live GPU. A failed Volume
        # operation above can leave storage behind but never starts a Sandbox.
        request["_sandbox_requested"] = True
        box = self.sdk.Sandbox.create(
            "python", "-I", "-u", "-c", RUNNER, job, script, str(int(keep)), str(int("/previous" in mounts)),
            app=app, name=job, tags={"studio": self.sandbox_tag(job)},
            image=image, workdir="/project", gpu=gpu, timeout=minutes * 60, volumes=mounts,
            env={"STUDIO_OUTPUT": "/studio/output", "STUDIO_CACHE": "/studio/cache", "STUDIO_JOB_ID": job},
        )
        return dict(sandboxId=box.object_id)

    def execute(self, request):
        job = job_id(request["id"])
        action = request["action"]
        if action == "run":
            return self.run(request, job)
        require(action in ("clean", "fetch", "status", "stop"), "未知的 Modal 操作")
        box = self.sandbox(job, request.get("sandboxId"))
        if not box:
            require(action in ("status", "stop"), "未找到云端实例，暂不能核实释放状态")
            return dict(sandboxId=request.get("sandboxId") or "", status="unknown", released=False,
                        logs="", cacheReady=False, reason="尚未找到原任务，请稍后核实，勿重复提交")

        status, released, reason = lifecycle(box.status())
        if action == "stop" and not released:
            box.terminate()
            status, released, reason = lifecycle(box.status())
        if action == "fetch":
            require(status == "succeeded", "平台未确认任务成功，暂不能取回")
            volume, _ = self.volume(job)
            return download(volume, stage_path(request), job)
        if action == "clean":
            require(released, "平台尚未确认实例已释放，不能清理")
            try:
                volume, _ = self.volume(job)
            except self.sdk.exception.NotFoundError:
                return {}
            # Modal 1.7.1 objects.delete(name) resolves the name again. Delete
            # this exact verified ID even if someone swaps names concurrently.
            volume._instance_delete()
            return {}

        volume, ready = None, False
        if released:
            try:
                volume, keep = self.volume(job)
                ready = self.cache_ready(volume, keep)
            except Exception:
                # Do not turn a verified termination into a live GPU if the
                # volume has expired, was cleaned or isn't readable yet.
                reason = reason or "暂未核实任务卷或缓存，请稍后刷新"
        result = dict(sandboxId=box.object_id, status=status, released=released,
                      logs=logs(box, volume), cacheReady=ready)
        if reason:
            result["reason"] = reason
        return result


def dispatch(request):
    # The CLI config path chooses the local file, never credentials, profile,
    # API endpoint or Environment from the inherited process environment.
    for key in list(os.environ):
        if key.startswith("MODAL_") and key != "MODAL_CONFIG_PATH":
            del os.environ[key]
    profile = request.get("profile")
    if request["action"] != "profiles":
        require(isinstance(profile, str) and 0 < len(profile) <= 128, "请选择本机 Modal 配置")
        os.environ["MODAL_PROFILE"] = profile

    import modal
    from modal.config import config_profiles, _config_active_profile

    profiles = [p for p in config_profiles() if 0 < len(p) <= 128 and p.isprintable() and redact(p) == p]
    if request["action"] == "profiles":
        default = _config_active_profile()
        return {"profiles": profiles, "version": modal.__version__, **({"profile": default} if default in profiles else {})}
    require(profile in profiles, "指定的 Modal 配置不存在，请刷新")
    target = identity(request["action"] == "probe")
    if request["action"] == "probe":
        return target
    require(request.get("owner") == target["owner"], "工作区、环境或凭证已变化，请切回原配置")
    return Workspace(modal, **target).execute(request)


def error_message(exc):
    if isinstance(exc, Problem):
        return str(exc)
    # SDK errors may contain secret values, file names or signed URLs.
    message = str(exc).lower()
    if "payment method" in message or "credit card" in message:
        return "Modal 要求先验证付款方式，请检查工作区账单"
    if "spend limit" in message or "budget" in message:
        return "Modal 工作区或环境达到消费上限"
    return {
        "AuthError": "Modal 凭证无效或已过期，请重新验证本机配置",
        "InvalidError": "Modal 配置或请求参数无效",
        "PermissionDeniedError": "当前账号没有对应工作区或资源的操作权限",
        "ResourceExhaustedError": "Modal 资源或额度不足，请检查显卡可用性和账单",
        "AlreadyExistsError": "任务资源已存在，请先核实原任务，勿重复提交",
        "NotFoundError": "指定的 Modal 环境或任务资源不存在",
        "FileNotFoundError": "任务文件尚不可用，请稍后重试",
        "FileExistsError": "文件已存在，已拒绝覆盖",
        "ImageBuildError": "运行镜像构建失败，请检查 requirements.txt",
        "ImportError": "Modal SDK 不兼容，请检查本机 CLI 版本",
        "ModuleNotFoundError": "未找到 Modal SDK，请检查本机 CLI 环境",
        "JSONDecodeError": "Modal 请求格式错误",
    }.get(type(exc).__name__, "Modal 请求失败，请检查本机配置和网络，核实云端状态后再操作")


if __name__ == "__main__":
    # Silence SDK output (including diagnostics emitted during shutdown).
    reply = os.dup(1)
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    request = {}
    try:
        request = json.load(sys.stdin)
        response = dispatch(request)
    except Exception as exc:
        response = {"error": error_message(exc)}
        if isinstance(request, dict) and request.get("action") == "run" and not request.get("_sandbox_requested"):
            response["unsubmitted"] = True
            response["volumeUnverified"] = bool(request.get("_allocation_started"))
    with os.fdopen(reply, "w", encoding="utf-8") as out:
        print(json.dumps(response, ensure_ascii=False, separators=(",", ":")), file=out)
