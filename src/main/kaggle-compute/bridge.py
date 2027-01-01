"""Single-use Kaggle CLI adapter. Only the framed pipe is visible to Studio."""
import base64
import contextlib
import ctypes
import datetime
import hashlib
import fcntl
import importlib.metadata
import inspect
import json
import os
from pathlib import Path
import re
import stat
import sys
import unicodedata
from urllib.parse import urlsplit, urljoin

# Studio embeds the redaction prefix for python -c. Load it here for file-based use.
if "__file__" in globals():
    import runpy
    _filters = runpy.run_path(str(Path(__file__).with_name("redact.py")))
    LogFilter, redact = _filters["LogFilter"], _filters["redact"]

MB = 1024 * 1024
SENSITIVE = re.compile(r"kaggle\.json|access_token.*|.*(?:credentials|secret).*|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|kdbx)", re.I)
FINAL = ("COMPLETE", "ERROR", "CANCEL_ACKNOWLEDGED")


class Invalid(Exception):
    pass


def require(condition, message="资源身份、版本或内容校验未通过"):
    if not condition:
        raise Invalid(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe(name, upload=False):
    require(0 < len(name) <= 512 and not re.search(r"[\x00-\x1f\x7f:\\<>%]", name))
    for part in name.split("/"):
        require(part and part.strip() == part and not part.startswith(".") and len(part.encode()) <= 255)
        require(not upload or not SENSITIVE.fullmatch(part), "清单包含敏感文件")
    return name


def unique(names, upload=False):
    seen = set()
    for name in names:
        key = unicodedata.normalize("NFC", safe(name, upload)).casefold()
        require(key not in seen, "文件重名")
        seen.add(key)
    for name in seen:
        parts = name.split("/")
        require(all("/".join(parts[:i]) not in seen for i in range(1, len(parts))))


@contextlib.contextmanager
def directory(root, parts=(), create=False):
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    fd = os.open(root, flags)
    try:
        for part in parts:
            if create:
                with contextlib.suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=fd)
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def identity(fd):
    st = os.fstat(fd)
    return f"{st.st_dev}:{st.st_ino}"


def local(root, name, writing=False, expected=None):
    *parts, leaf = safe(name).split("/")
    with directory(root) as base:
        if expected:
            require(expected == identity(base))
        with contextlib.ExitStack() as stack:
            fd = base
            for part in parts:
                if writing:
                    with contextlib.suppress(FileExistsError):
                        os.mkdir(part, 0o700, dir_fd=fd)
                fd = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY, dir_fd=fd)
                stack.callback(os.close, fd)
            flags = os.O_WRONLY | os.O_EXCL | os.O_CREAT if writing else os.O_RDONLY
            f = os.fdopen(os.open(leaf, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=fd),
                          "wb" if writing else "rb")
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                f.close()
                raise Invalid("不能使用链接或特殊文件")
            return f


# Only this fixed bootstrap runs on Kaggle. Names and lengths are in verified
# metadata, never interpreted as commands or taken from a remote archive.
BOOT = '''
import os, sys, runpy, json, base64, tempfile, hashlib, io
from pathlib import Path
def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()
def mount(name, expected):
    paths = [p for p in Path('/kaggle/input').rglob(name) if p.is_file() and sha(p)==expected]
    if len(paths)!=1:
        raise RuntimeError('Missing or ambiguous Studio input')
    return paths[0]
out, ck = [Path('/kaggle/working') / n for n in ('studio-output','studio-checkpoint')]
out.mkdir()
ck.mkdir()
os.environ.update(STUDIO_OUTPUT=str(out),STUDIO_CHECKPOINT=str(ck))
os.environ.pop('STUDIO_RESUME_DIR',None)
if parent:
    resume = mount('studio-manifest.json', parent)
    resume = resume.parent/'studio-checkpoint'
    for n,(size,h) in json.loads((resume.parent/'studio-manifest.json').read_text())['files'].items():
        if n.startswith('studio-checkpoint/') and sha(resume.parent/n)!=h:
            raise RuntimeError('Invalid checkpoint')
    os.environ['STUDIO_RESUME_DIR']=str(resume)
with tempfile.TemporaryDirectory() as root:
    with (mount(job+'.bin',bundle).open('rb') if bundle else io.BytesIO(base64.b64decode(code))) as src:
        for n,size,h in files:
            p=Path(root)/n
            p.parent.mkdir(exist_ok=True,parents=True)
            data=src.read(size)
            if len(data)!=size or hashlib.sha256(data).hexdigest()!=h:
                raise RuntimeError('Invalid input')
            p.write_bytes(data)
    os.chdir(root)
    sys.path[:0]=[str(Path(script).parent.resolve()),root]
    sys.argv=[script]
    try:
        runpy.run_path(script,run_name='__main__')
    finally:
        os.chdir('/kaggle/working')
        results={}
        for folder in (out,ck):
            if folder.is_symlink():
                raise RuntimeError('Invalid output')
            for p in folder.rglob('*'):
                if p.is_symlink() or not (p.is_file() or p.is_dir()):
                    raise RuntimeError('Invalid output')
                if p.is_file():
                    results[str(p.relative_to(folder.parent))]=[p.stat().st_size,sha(p)]
        Path('studio-manifest.json').write_text(json.dumps(dict(id=job,files=results)))
'''


def stage(q):
    names = [q["script"], *q.get("uploads", [])]
    require(len(names) <= 64 and names[0].endswith(".py"))
    unique(names, True)
    stage = Path(q["stage"])
    folder = stage / "data"
    folder.mkdir(mode=0o700)
    entries, size, code = [], 0, ""
    sha = hashlib.sha256()
    with local(folder, q["id"]+".bin", True) as dst:
        for i, name in enumerate(names):
            with local(q["root"], name, expected=q["rootId"]) as f:
                limit = MB if not i else 64 * MB
                data = f.read(limit+1)
                size += len(data)
                require(len(data) <= limit and size <= 256 * MB, "上传文件超限")
                if not i:
                    data.decode("utf-8")
                entries.append([name, len(data), digest(data)])
                if len(names) == 1:
                    code = base64.b64encode(data).decode()
                else:
                    sha.update(data)
                    dst.write(data)
    bundle = sha.hexdigest() if len(names) > 1 else ""
    args = [q["id"], names[0], entries, bundle, code, q.get("parentHash")]
    source = "job,script,files,bundle,code,parent=" + repr(args) + BOOT
    with local(stage, "main.py", True) as f:
        f.write(source.encode())
    return dict(sourceHash=digest(source.encode()), bundleHash=bundle,
                inputsHash=digest(json.dumps(entries).encode()))


def account(api):
    method = api.get_config_value(api.CONFIG_NAME_AUTH_METHOD)
    owner = api.get_config_value(api.CONFIG_NAME_USER)
    token = api.get_config_value(api.CONFIG_NAME_TOKEN)
    if not owner or not re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}", owner):
        return None
    if method in ("ACCESS_TOKEN", "OAUTH"):
        if not token or api._introspect_token(token)[0] != owner:
            return None
    elif method == "LEGACY_API_KEY" and not token:
        # Pin Basic auth for this process, including clients constructed later.
        from kagglesdk.kaggle_http_client import KaggleHttpClient
        from kagglesdk import get_access_token_from_env
        if get_access_token_from_env()[0] or not api.get_config_value(api.CONFIG_NAME_KEY):
            return None
        def basic(http):
            http._session.auth = (owner, api.get_config_value(api.CONFIG_NAME_KEY))
            http._signed_in = True
        KaggleHttpClient._try_fill_auth = basic
        api.quota_view()
    else:
        return None
    return dict(owner=owner, auth=method)


def protect_credentials(credentials):
    credentials.delete = lambda self: None


def authenticate(q):
    version, sdk = [importlib.metadata.version(n) for n in ("kaggle", "kagglesdk")]
    from packaging.version import Version
    require(sys.version_info >= (3, 11) and Version(version) >= Version("2.2.6")
            and Version("0.1.40") <= Version(sdk) < Version("1"), "请更新 Kaggle CLI 和 SDK")
    import kagglesdk
    protect_credentials(kagglesdk.KaggleCredentials)
    # Import triggers authentication. Serialize refresh/cache writes across
    # short-lived CLI children without keeping the lock for the log stream.
    with directory(Path.home()) as fd:
        fcntl.flock(fd, fcntl.LOCK_EX)
        from kaggle import api
        try:
            who = account(api)
        except Exception as exc:
            if q["op"] != "probe" or getattr(getattr(exc, "response", None), "status_code", None) != 401:
                raise
            who = None
    from kagglesdk.kernels.types.kernels_api_service import ApiSaveKernelRequest
    require({"timeout","acc","no_run"} <= set(inspect.signature(api.kernels_push).parameters)
            and all(hasattr(ApiSaveKernelRequest(), key) for key in
                    ("is_private","enable_internet","session_timeout_seconds","kernel_data_sources","machine_shape")),
            "Kaggle SDK 接口不兼容")
    if q["op"] == "probe":
        return api, dict(version=version, sdk=sdk, **(who or {}))
    require(who and who["owner"] == q.get("owner"), "账号已变化，请重新检测")
    return api, who


def quota(value):
    def sec(v):
        return None if v is None else v.total_seconds()
    def budget(b):
        if b is None:
            return None
        used, reserved, total = map(sec, (b.time_used, b.time_reserved, b.total_time_allowed))
        return dict(usedSec=used, reservedSec=reserved, totalSec=total,
                    remainingSec=None if None in (total, used) else max(0, total-used))
    when = value.quota_refresh_time
    if when and not when.tzinfo:
        when = when.replace(tzinfo=datetime.timezone.utc)
    return dict(gpu=budget(value.gpu_quota), tpu=budget(value.tpu_quota),
                refreshAt=when.isoformat() if when else None)


def ref(q, dataset=False):
    return q["owner"] + "/" + (q["id"].replace("studio-kg-", "studio-in-") if dataset else q["id"])


def sources(q):
    datasets = [ref(q, True)] if q.get("bundleHash") else []
    if q.get("dataset"):
        datasets.append(q["dataset"])
    parents = [q["owner"]+"/"+q["resumeFrom"]] if q.get("resumeFrom") else []
    return datasets, parents


def dataset_info(api, q):
    from kagglesdk.datasets.types.dataset_api_service import ApiGetDatasetRequest
    req = ApiGetDatasetRequest()
    req.owner_slug, req.dataset_slug = ref(q, True).split("/")
    with api.build_kaggle_client() as client:
        m = client.datasets.dataset_api_client.get_dataset(req)
    require(m.description == "CCLink Studio input " + q["bundleHash"] and m.ref == ref(q, True) and m.owner_ref == q["owner"] and m.is_private is True
            and m.id > 0 and m.current_version_number == 1 and m.id == q.get("datasetId", m.id))
    return m.id


def kernel_info(api, q):
    from kagglesdk.kernels.types.kernels_api_service import ApiGetKernelRequest
    req = ApiGetKernelRequest()
    req.user_name, req.kernel_slug = q["owner"], q["id"]
    with api.build_kaggle_client() as client:
        k = client.kernels.kernels_api_client.get_kernel(req)
    m = k.metadata
    datasets, parents = sources(q)
    require(m.ref == ref(q) and m.is_private is True and m.current_version_number == 1
            and m.id > 0 and m.id == q.get("kernelId", m.id)
            and digest(k.blob.source.encode()) == q["sourceHash"]
            and sorted(m.dataset_data_sources) == sorted(datasets)
            and sorted(m.kernel_data_sources) == sorted(parents)
            and m.enable_internet == q.get("enableInternet", False))
    return m.id


def missing(call):
    try:
        call()
    except Exception as e:
        if getattr(getattr(e, "response", None), "status_code", None) == 404:
            return True
        raise
    return False


@contextlib.contextmanager
def guard_rpc(api, method, before_write):
    # Only this isolated request uses this API instance. Guard the actual RPC:
    # dataset_create_new uploads first and passes this method to with_retry.
    build = api.build_kaggle_client

    @contextlib.contextmanager
    def client():
        with build() as sdk:
            target = (sdk.datasets.dataset_api_client if method.endswith("_dataset")
                      else sdk.kernels.kernels_api_client)
            invoke = getattr(target, method)

            def checked(*args, **kwargs):
                before_write()
                return invoke(*args, **kwargs)

            setattr(target, method, checked)
            try:
                yield sdk
            finally:
                setattr(target, method, invoke)

    api.build_kaggle_client = client
    try:
        yield
    finally:
        api.build_kaggle_client = build


def create_dataset(api, q, before_write=lambda: None, before_upload=lambda: None):
    require(missing(lambda: dataset_info(api, q)), "同名数据集已存在")
    folder = Path(q["stage"]) / "data"
    name = q["id"]+".bin"
    require(os.listdir(folder) == [name])
    with local(folder, name) as f:
        require(hashlib.file_digest(f, "sha256").hexdigest() == q["bundleHash"])
    meta = dict(id=ref(q, True),description="CCLink Studio input " + q["bundleHash"], title=ref(q, True).split("/")[1], licenses=[dict(name="unknown")])
    (folder/"dataset-metadata.json").write_text(json.dumps(meta))
    before_upload()
    with guard_rpc(api, "create_dataset", before_write):
        r = api.dataset_create_new(str(folder), public=False, quiet=True, convert_to_csv=False, dir_mode="skip")
    require(not r.error and r.ref == ref(q, True))
    return True


def push(api, q, before_write=lambda: None):
    require(missing(lambda: kernel_info(api, q)), "同名任务已存在")
    if q.get("bundleHash"):
        require(dataset_info(api, q) == q["datasetId"] and api.dataset_status(ref(q, True)) == "ready")
    if q.get("resumeFrom"):
        parent = q["parent"]
        require(parent["owner"] == q["owner"] and parent["id"] == q["resumeFrom"]
                and kernel_info(api, parent) == parent["kernelId"]
                and api.kernels_status(ref(parent)+"/1").status.name == "COMPLETE")
    with local(q["stage"], "main.py") as f:
        code = f.read(2*MB)
    require(digest(code) == q["sourceHash"] and type(q["minutes"]) is int and 1 <= q["minutes"] <= 720)
    datasets, parents = sources(q)
    gpu = q["gpu"] == "NvidiaTeslaT4"
    meta = dict(id=ref(q), title=q["id"], code_file="main.py", language="python", kernel_type="script",
                is_private=True, enable_gpu=gpu, enable_tpu=False, enable_internet=q.get("enableInternet") is True,
                dataset_sources=datasets, kernel_sources=parents)
    folder = q["stage"]
    (Path(folder)/"kernel-metadata.json").write_text(json.dumps(meta))
    with guard_rpc(api, "save_kernel", before_write):
        r = api.kernels_push(folder, timeout=str(q["minutes"]*60), acc=q["gpu"] if gpu else None, no_run=False)
    require(not r.error and not r.invalid_dataset_sources and not r.invalid_kernel_sources
            and not r.invalid_model_sources and not r.invalid_competition_sources
            and r.ref == ref(q) and r.version_number == 1 and r.kernel_id > 0)
    return r.kernel_id


def pages(api, q):
    from kagglesdk.kernels.types.kernels_api_service import ApiListKernelSessionOutputRequest
    req = ApiListKernelSessionOutputRequest()
    req.user_name, req.kernel_slug, req.version_label, req.page_size = q["owner"], q["id"], "v1", 20
    seen, files = set(), {}
    with api.build_kaggle_client() as client:
        for _ in range(100):
            page = client.kernels.kernels_api_client.list_kernel_session_output(req)
            for item in page.files:
                name = safe(item.file_name)
                require(name not in files and len(files) <= 1000)
                files[name] = item.url
            token = page.next_page_token
            if not token:
                unique(files)
                return files
            require(token not in seen and len(token) <= 256)
            seen.add(token)
            req.page_token = token
    raise Invalid("输出分页超限")


def download(url, limit, dest):
    import requests
    with requests.Session() as session:
        session.trust_env = False
        for _ in range(4):
            p = urlsplit(url)
            require(p.scheme == "https" and p.port in (None,443) and p.username is None
                    and p.hostname in ("storage.googleapis.com","www.kaggle.com","api.kaggle.com")
                    and "\\" not in url, "未验证的下载地址")
            session.cookies.clear()
            with session.get(url, stream=True, allow_redirects=False, timeout=45) as r:
                if r.is_redirect:
                    url = urljoin(url, r.headers["Location"])
                    continue
                require(r.status_code == 200)
                sha, size = hashlib.sha256(), 0
                for data in r.iter_content(65536):
                    size += len(data)
                    require(size <= limit, "下载超限")
                    sha.update(data)
                    dest.write(data)
                return [size, sha.hexdigest()]
    raise Invalid("下载跳转次数过多")


def output(api, q):
    from io import BytesIO
    urls = pages(api, q)
    buf = BytesIO()
    manifest = download(urls.pop("studio-manifest.json"), MB, buf)[1]
    data = json.loads(buf.getvalue())
    require(data["id"] == q["id"] and manifest == q.get("manifest", manifest))
    items = data["files"]
    require(set(items) == {n for n in urls if n.startswith(("studio-output/","studio-checkpoint/"))})
    results, total, checkpoint = {}, 0, False
    for name, (size, sha) in items.items():
        require(type(size) is int and 0 <= size <= 2048*MB and re.fullmatch("[a-f0-9]{64}", sha))
        if name.startswith("studio-checkpoint/"):
            checkpoint |= size > 0
            continue
        total += size
        require(total <= 4096*MB)
        rel = safe(name[len("studio-output/"):])
        results[rel] = [size, sha]
        if q.get("stage"):
            with local(q["stage"], rel, True, q["stageId"]) as f:
                require(download(urls[name], size, f) == [size, sha])
    return dict(manifest=manifest, checkpoint=checkpoint, outputs=len(results),
                tree=digest(json.dumps(results, sort_keys=True).encode()))


def publish(q, before_write=lambda: None):
    root = Path(q["root"])
    parts = safe(q["output"]).split("/")
    stage = q.get("stage")
    folder = Path(stage) if stage else root/q["output"]
    with directory(root) as base, directory(root, parts[:-1]) as parent, directory(folder) as src:
        require(identity(base) == q["rootId"] and identity(src) == q["stageId"])
        files = {}
        for p in folder.rglob("*"):
            require(not p.is_symlink())
            if p.is_dir():
                continue
            rel = safe(str(p.relative_to(folder)))
            with local(folder, rel, expected=q["stageId"]) as f:
                files[rel] = [os.fstat(f.fileno()).st_size, hashlib.file_digest(f, "sha256").hexdigest()]
        require(digest(json.dumps(files, sort_keys=True).encode()) == q["tree"])
        if stage:
            # Reopen from the original root after authorization. A held parent
            # descriptor alone can still point to a directory moved elsewhere.
            rename = ctypes.CDLL(None, use_errno=True).renameatx_np
            before_write()
            with directory(root) as current, directory(root, parts[:-1]) as dest:
                require(identity(current)==q["rootId"] and identity(parent)==identity(dest))
                st = os.stat(folder.name, dir_fd=dest, follow_symlinks=False)
                require(f"{st.st_dev}:{st.st_ino}" == q["stageId"])
                require(rename(dest, os.fsencode(folder.name), dest, os.fsencode(parts[-1]), 4) == 0,
                        "结果目录已存在或不能排他写入")
            with directory(root, parts) as result:
                require(identity(result)==q["stageId"])
    return True


class LogEvent(str):
    """A complete platform record, unlike an arbitrary transport fragment."""


def log_events(response):
    if response.headers.get("Content-Type","").lower().startswith("text/event-stream"):
        pending = b""
        for chunk in response.iter_content(1024):
            pending += chunk
            require(len(pending) <= MB)
            while b"\n" in pending:
                line, pending = pending.split(b"\n",1)
                if not line.startswith(b"data:"):
                    continue
                raw = line[5:].strip().decode(errors="replace")
                if raw == "END_OF_LOG":
                    return
                try:
                    yield LogEvent(json.loads(raw)["data"])
                except (ValueError, KeyError, TypeError):
                    yield LogEvent(raw)
    else:
        body = bytearray()
        for chunk in response.iter_content(65536):
            body.extend(chunk)
            require(len(body) <= 16*MB, "持久化日志超限")
        try:
            arr = json.loads(body)
        except ValueError:
            yield body.decode(errors="replace")
            return
        for event in arr if isinstance(arr, list) else [arr]:
            yield LogEvent(event.get("data",""))


def logs(api, q, emit):
    with api.build_kaggle_client() as client:
        http = client._http_client
        http._init_session()
        url = http._endpoint + "/v1/kernels/logs/stream/" + ref(q)
        with http._session.get(url, stream=True, headers={"Accept":"text/event-stream, */*"},
                               params={"versionLabel":"v1"}, timeout=85) as r:
            r.raise_for_status()
            return log_tail(log_events(r),q,emit)


def log_tail(events, q, emit):
    """Serialize idle expiry and stream delivery. No raw context leaves the filter."""
    import threading
    import time
    limit = 65536
    tail = bytearray()
    last, cut, dirty = None, False, False
    filt = LogFilter()
    lock = threading.Lock()
    timer = None
    deadline = 0

    def snapshot():
        return dict(text=tail.decode(errors="ignore"),truncated=cut,untrusted=True)

    def append(text):
        nonlocal cut, dirty
        if not text:
            return
        dirty = True
        text = re.sub(re.escape(q["owner"]), "***", text, flags=re.I)
        tail.extend(re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text).encode())
        if len(tail)>limit:
            cut = True
            del tail[:-limit]

    def expire():
        nonlocal timer
        with lock:
            if not timer:
                return
            timer = None
            if not filt.held:
                return
            remaining = deadline-time.monotonic()
            if remaining>0:
                arm(remaining)
            else:
                append(filt.feed("",idle=True))
                emit(snapshot())

    def arm(seconds):
        nonlocal timer
        timer = threading.Timer(seconds,expire)
        timer.daemon = True
        timer.start()

    pending = ""
    try:
        for chunk in events:
            with lock:
                pieces = chunk.split("\n")
                for i,piece in enumerate(pieces):
                    pending += piece
                    newline = i<len(pieces)-1
                    if not newline and not isinstance(chunk,LogEvent) and len(pending)<=limit:
                        continue
                    if pending or newline:
                        append(filt.feed(pending,newline=newline))
                        pending = ""
                    if filt.cut:
                        cut = True
                        emit(snapshot())
                        return snapshot()
                now = time.monotonic()
                if filt.held:
                    deadline = now+2
                    if timer is None:
                        arm(2)
                if dirty and (last is None or now-last > .25):
                    emit(snapshot())
                    last, dirty = now, False
                if not q.get("follow") and now-q["since"] > 8:
                    pending, cut = "", True
                    break
    finally:
        with lock:
            if timer:
                timer.cancel()
                timer = None
    if pending or filt.held:
        append(filt.feed(pending,final=True))
    cut |= filt.cut
    if dirty:
        emit(snapshot())
    return snapshot()


def execute(q, emit, before_write=lambda: None, before_upload=lambda: None):
    import time
    op = q["op"]
    require(q.get("is_private") is True and q.get("public") is False, "只允许私有资源")
    if op not in ("probe","quota"):
        require(re.fullmatch("studio-kg-[a-f0-9]{24}", q["id"]))
    if op == "stage":
        return stage(q)
    if op == "publish":
        try:
            return publish(q, before_write)
        except (Invalid, NotADirectoryError):
            if not q.get("stage"):
                raise Invalid("取回目录冲突")
            raise
    api, who = authenticate(q)
    if op == "probe":
        return who
    if op == "quota":
        return quota(api.quota_view())
    if op == "createDataset":
        return create_dataset(api, q, before_write, before_upload)
    if op == "datasetStatus":
        require(q.get("datasetSent") is True)
        try:
            state = api.dataset_status(ref(q, True))
        except Exception as exc:
            if not q.get("datasetId") or getattr(getattr(exc,"response",None),"status_code",None) != 404:
                raise
            state = "deleted"
        return dict(state=state, datasetId=dataset_info(api, q) if state in ("ready","failed") else None)
    if op == "push":
        return push(api, q, before_write)
    if op == "deleteDataset":
        require(q.get("datasetSent") is True and q.get("datasetId") and q.get("bundleHash") and q.get("dataset") != ref(q, True))
        if not missing(lambda: dataset_info(api, q)):
            with guard_rpc(api, "delete_dataset", before_write):
                require(api.dataset_delete(*ref(q, True).split("/"), no_confirm=True))
        require(missing(lambda: dataset_info(api, q)), "数据集删除待核实")
        return True
    try:
        kid = kernel_info(api, q)
    except Exception as exc:
        if (op in ("status","deleteKernel") and q.get("kernelId")
                and getattr(getattr(exc,"response",None),"status_code",None) == 404):
            return True if op == "deleteKernel" else dict(missing=True)
        raise
    if op == "logs":
        q["since"] = time.monotonic()
        return logs(api, q, emit)
    state = api.kernels_status(ref(q)+"/1")
    if op == "status":
        return dict(kernelId=kid,status=state.status.name,reason=redact(state.failure_message or "",q["owner"])[:500])
    if op == "output":
        require(state.status.name == "COMPLETE")
        return output(api, q)
    if op == "deleteKernel":
        require(kid == q["kernelId"] and state.status.name in FINAL and state.status.name == q["status"])
        kernel_info(api,q)
        with guard_rpc(api, "delete_kernel", before_write):
            api.kernels_delete(ref(q),no_confirm=True)
        require(missing(lambda: kernel_info(api, q)), "任务删除待核实")
        return True
    raise Invalid("不支持的请求")


def main():
    out = os.fdopen(os.dup(1), "w", encoding="utf8")
    with open(os.devnull,"w") as null:
        os.dup2(null.fileno(),1)
        os.dup2(null.fileno(),2)
    q = json.loads(sys.stdin.readline())
    def send(kind, value):
        print(json.dumps(dict(v=1,requestId=q["requestId"],kind=kind,value=value),
                         ensure_ascii=False),file=out,flush=True)
    def before_write(kind="write"):
        send(kind, q["op"])
        require(sys.stdin.readline() == "ok\n", "写入授权已失效")
        if kind=="write" and q["op"] == "createDataset":
            send("dispatch", q["op"])
    try:
        send("result", execute(q, lambda item: send("log",item), before_write, lambda: before_write("upload")))
    except Invalid as exc:
        send("error",str(exc))
    except (Exception,SystemExit) as exc:
        response = getattr(exc,"response",None)
        status = getattr(response,"status_code",0)
        if status in (401,403) or isinstance(exc,SystemExit):
            send("error","请检查 Kaggle 登录和资源权限")
        elif status == 429:
            retry = response.headers.get("Retry-After","")
            send("error",dict(status=429, retryAfter=int(retry) if retry.isdigit() and len(retry)<10 else 60))
        else:
            send("error","Kaggle 操作失败，请检查文件、CLI、网络和资源状态")


if __name__ == "__main__":
    main()
