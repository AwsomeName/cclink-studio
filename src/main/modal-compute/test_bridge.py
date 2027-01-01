"""Offline bridge contract. Run with the Modal CLI's Python, -I -B test_bridge.py."""

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

SOURCE = Path(__file__).with_name("bridge.py")
spec = importlib.util.spec_from_file_location("bridge", SOURCE)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
JOB = "studio-" + "a" * 24
OTHER = "studio-" + "b" * 24
OWNER = "0" * 64
NETWORK_GUARD = """
import sys
def deny_network(event, args):
    if event in ('socket.connect', 'socket.getaddrinfo', 'socket.sendto'):
        raise AssertionError('offline test')
sys.addaudithook(deny_network)
"""


def state(phase, reason=None, code=None):
    return NS(state=NS(value=phase), termination_reason=NS(value=reason) if reason else None, exit_code=code)


class Missing(Exception):
    pass


class Volume:
    def __init__(self, name):
        self.object_id = "vo-" + name
        self.data = {}
        self.deleted = False

    def hydrate(self):
        return self

    def read_file(self, path):
        if path not in self.data:
            raise FileNotFoundError(path)
        data = self.data[path]
        yield data[:3]
        yield data[3:]

    def iterdir(self, path, *, recursive):
        for name, data in self.data.items():
            if name.startswith(path + "/"):
                yield NS(type=NS(name="FILE"), size=len(data))

    def with_mount_options(self, **options):
        return self, options

    def batch_upload(self):
        return nullcontext(self)

    def put_file(self, stream, name):
        self.data[name] = stream.read()

    def _instance_delete(self):
        self.deleted = True


class Offline(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="studio-modal-test-")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.stage = self.work / "inputs"
        self.dest = self.work / "results"
        (self.stage / "pkg").mkdir(parents=True)
        self.dest.mkdir()
        (self.stage / "pkg/task.py").write_text("""
from pathlib import Path
import os
print('hello', os.environ['STUDIO_JOB_ID'])
print('token=as-synthetic')
folder = Path(os.environ['STUDIO_OUTPUT']) / 'nested'
folder.mkdir()
(folder / '结果.bin').write_bytes(Path('data.bin').read_bytes())
(Path(os.environ['STUDIO_CACHE']) / 'checkpoint').write_bytes(b'weights')
""")
        (self.stage / "data.bin").write_bytes(b"payload")
        self.sdk = Mock()
        self.sdk.exception.NotFoundError = Missing
        self.remote = bridge.Workspace(self.sdk, OWNER, "dev")
        self.volumes = {}
        self.boxes = {}

        def create(name, *, environment_name, allow_existing):
            self.assertEqual(environment_name, "dev")
            self.assertFalse(allow_existing)
            if name in self.volumes:
                raise FileExistsError()
            self.volumes[name] = Volume(name)

        def submit(*args, **kw):
            box = Mock(object_id="sb-" + kw["name"])
            box.status.return_value = state("ready")
            box.get_tags.return_value = kw["tags"]
            box.logs.tail.return_value = []
            self.boxes[kw["name"]] = box
            return box

        def lookup(app, name, *, environment_name, include_terminated):
            self.assertEqual((app, environment_name, include_terminated), (bridge.APP, "dev", True))
            if name not in self.boxes:
                raise Missing()
            return self.boxes[name]

        self.sdk.Volume.objects.create.side_effect = create
        self.sdk.Volume.from_name.side_effect = lambda name, **kw: self.volumes[name]
        self.sdk.Sandbox.create.side_effect = submit
        self.sdk.Sandbox.from_name.side_effect = lookup

    def run_job(self, job=JOB, **options):
        req = dict(action="run", id=job, stage=str(self.stage), script="pkg/task.py",
                   gpu="A100-80GB", minutes=5, keepCache=True)
        result = self.remote.execute({**req, **options})
        self.assertEqual(result, dict(sandboxId="sb-" + job))
        self.box = self.boxes[job]
        self.volume = self.volumes["cclink-" + job]

    def action(self, name, **opts):
        return self.remote.execute(dict(id=JOB, action=name, **opts))

    def simulate_entrypoint(self):
        args, kw = self.sdk.Sandbox.create.call_args
        disk = self.work / "volume"
        disk.mkdir()
        env = {key: value.replace("/studio/", str(disk) + "/") for key, value in kw["env"].items()}
        # Do not issue a host-wide sync in the local simulation.
        result = subprocess.run([sys.executable, *args[1:4], "import os; os.sync=lambda:None\n" + args[4], *args[5:]],
                                cwd=self.stage, env=env, capture_output=True, timeout=10)
        for path in disk.rglob("*"):
            if path.is_file():
                self.volume.data[path.relative_to(disk).as_posix()] = path.read_bytes()
        reason = "failed" if result.returncode else "exited"
        self.box.status.return_value = state("terminated", reason, result.returncode)
        return result

    def test_entrypoint_recovery_fetch_and_cleanup(self):
        (self.stage / "requirements.txt").write_text("example==1")
        self.run_job()
        self.sdk.Image.debian_slim.return_value.pip_install_from_requirements.assert_called_once_with(
            str(self.stage / "requirements.txt"))
        args, kw = self.sdk.Sandbox.create.call_args
        self.assertEqual((kw["timeout"], kw["gpu"], kw["workdir"]), (300, "A100-80GB", "/project"))
        self.assertNotIn(OWNER, repr((args, kw)))
        result = self.simulate_entrypoint()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(b"synthetic", result.stdout)
        self.assertNotIn(b"synthetic", self.volume.data[bridge.LOG])
        status = self.action("status")
        self.assertEqual(status["sandboxId"], self.box.object_id)
        self.assertEqual(status["status"], "succeeded")
        self.assertTrue(status["released"] and status["cacheReady"])
        self.assertIn("hello " + JOB, status["logs"])
        self.assertNotIn("synthetic", status["logs"])
        self.assertEqual(self.action("fetch", stage=str(self.dest)), {"files": ["nested/结果.bin"]})
        self.assertEqual((self.dest / "nested/结果.bin").read_bytes(), b"payload")
        self.assertEqual(self.action("clean"), {})
        self.assertTrue(self.volume.deleted)
        self.sdk.Sandbox.create.assert_called_once()

    def test_nonzero_exit_no_manifest_no_cache(self):
        (self.stage / "pkg/task.py").write_text("print('oops'); raise SystemExit(17)")
        self.run_job(keepCache=False)
        self.assertEqual(self.simulate_entrypoint().returncode, 17)
        self.assertNotIn(bridge.MANIFEST, self.volume.data)
        status = self.action("status")
        self.assertEqual(status["status"], "failed")
        self.assertFalse(status["cacheReady"])
        with self.assertRaises(bridge.Problem):
            self.action("fetch", stage=str(self.dest))

    def test_incomplete_submission_does_not_retry_or_delete(self):
        build = self.sdk.Image.debian_slim.return_value.add_local_dir.return_value.build
        build.side_effect = RuntimeError("image failed")
        with self.assertRaises(RuntimeError):
            self.run_job()
        self.sdk.Volume.objects.create.assert_not_called()
        build.side_effect = None
        submit = self.sdk.Sandbox.create.side_effect

        def lost_response(*args, **kw):
            submit(*args, **kw)
            raise TimeoutError()

        self.sdk.Sandbox.create.side_effect = lost_response
        with self.assertRaises(TimeoutError):
            self.run_job()
        status = self.action("status")
        self.assertEqual(status["sandboxId"], "sb-" + JOB)
        self.assertFalse(status["released"])
        self.assertFalse(self.volumes["cclink-" + JOB].deleted)
        self.sdk.Sandbox.create.assert_called_once()

    def test_cache_is_retained_only_when_nonempty_and_mounted_read_only(self):
        self.run_job()
        old = self.volume
        self.box.status.return_value = state("terminated", "preempted")
        self.assertFalse(self.action("status")["cacheReady"])
        old.data["cache/checkpoint"] = b"saved"
        self.assertTrue(self.action("status")["cacheReady"])
        self.run_job(OTHER, cache=JOB)
        mounts = self.sdk.Sandbox.create.call_args.kwargs["volumes"]
        self.assertEqual(mounts["/previous"], (old, dict(read_only=True, sub_path="/cache")))
        self.assertIsNot(mounts["/studio"], old)

    def test_stop_needs_actual_acknowledgement(self):
        self.assertEqual(self.action("status")["status"], "unknown")
        self.assertEqual(self.action("stop")["sandboxId"], "")
        self.run_job()
        self.box.logs.tail.return_value = [NS(message="progress\n"), NS(message="Bearer private-data")]
        self.box.status.side_effect = [state("ready"), state("terminating")]
        status = self.action("stop")
        self.assertEqual(status["status"], "running")
        self.assertFalse(status["released"])
        self.assertIn("progress", status["logs"])
        self.assertNotIn("private-data", status["logs"])
        self.box.status.side_effect = None
        with self.assertRaises(bridge.Problem):
            self.action("clean")
        self.box.status.return_value = state("terminated", "user_terminated")
        self.assertEqual(self.action("stop")["status"], "stopped")
        self.box.terminate.assert_called_once()
        for reason in ("timeout", "preempted", "spend_limit"):
            self.box.status.return_value = state("terminated", reason)
            self.assertEqual(self.action("status")["status"], "interrupted")

    def test_foreign_resources_and_duplicates(self):
        self.run_job()
        with self.assertRaises(FileExistsError):
            self.run_job()
        self.sdk.Sandbox.create.assert_called_once()
        with self.assertRaises(bridge.Problem):
            self.action("stop", sandboxId="sb-foreign")
        self.box.get_tags.return_value = {}
        with self.assertRaises(bridge.Problem):
            self.action("stop")
        self.box.terminate.assert_not_called()
        self.box.get_tags.return_value = self.sdk.Sandbox.create.call_args.kwargs["tags"]
        self.box.status.return_value = state("terminated", "exited", 0)
        self.volume.object_id = "vo-replacement"
        with self.assertRaises(bridge.Problem):
            self.action("clean")
        self.assertFalse(self.volume.deleted)

    def test_invalid_inputs_before_volume_creation(self):
        for opts in (dict(gpu="T4:2"), dict(minutes=61), dict(script="../task.py"), dict(job="foreign")):
            with self.assertRaises(bridge.Problem):
                self.run_job(**opts)
        (self.stage / "link").symlink_to(self.work)
        with self.assertRaises(bridge.Problem):
            self.run_job()
        self.sdk.Volume.objects.create.assert_not_called()

    def test_untrusted_manifest_and_existing_paths(self):
        self.run_job()
        self.box.status.return_value = state("terminated", "exited", 0)
        valid = dict(path="result", size=4, sha256=hashlib.sha256(b"data").hexdigest())
        self.volume.data["output/result"] = b"data"
        for i, files in enumerate([
            [{**valid, "path": bad}] for bad in ("../other", "/abs", "p/../x", ".git/config", "p\\x")
        ] + [[valid, valid], [{**valid, "size": 5}], [{**valid, "sha256": "0" * 64}]]):
            target = self.dest / str(i)
            target.mkdir()
            self.volume.data[bridge.MANIFEST] = json.dumps(dict(id=JOB, files=files)).encode()
            with self.assertRaises(bridge.Problem):
                self.action("fetch", stage=str(target))
        self.assertFalse((self.dest / "other").exists())
        self.volume.data[bridge.MANIFEST] = json.dumps(dict(id=JOB, files=[valid])).encode()
        (self.dest / "result").write_bytes(b"original")
        with self.assertRaises(bridge.Problem):
            self.action("fetch", stage=str(self.dest))
        self.assertEqual((self.dest / "result").read_bytes(), b"original")
        link = self.work / "symlink"
        link.symlink_to(self.dest)
        with self.assertRaises(bridge.Problem):
            self.action("fetch", stage=str(link))

    def test_nested_symlink_substituted_during_download(self):
        self.run_job()
        self.box.status.return_value = state("terminated", "exited", 0)
        files = [dict(path=path, size=0, sha256=hashlib.sha256(b"").hexdigest())
                 for path in ("first", "sub/second")]
        self.volume.data[bridge.MANIFEST] = json.dumps(dict(id=JOB, files=files)).encode()
        original = self.volume.read_file

        def replace_parent(path):
            if path == "output/first":
                (self.dest / "sub").symlink_to(self.work)
                return []
            return original(path)

        self.volume.read_file = replace_parent
        with self.assertRaises(OSError):
            self.action("fetch", stage=str(self.dest))
        self.assertFalse((self.work / "second").exists())


@unittest.skipUnless(importlib.util.find_spec("modal"), "requires the local Modal CLI Python")
class CliContract(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="studio-modal-cli-")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.config = self.home / ".modal.toml"
        self.config.write_text("""
[personal]
active = true
environment = "dev"
token_id = "ak-personal"
token_secret = "as-personal"
[shared]
environment = "team"
token_id = "ak-shared"
token_secret = "as-shared"
""")
        self.config.chmod(0o600)

    def call(self, request, setup=""):
        env = dict(HOME=str(self.home), MODAL_CONFIG_PATH=str(self.config),
                   MODAL_PROFILE="personal", MODAL_TOKEN_ID="ak-override", MODAL_TOKEN_SECRET="as-override",
                   MODAL_ENVIRONMENT="wrong", MODAL_SERVER_URL="https://invalid.example")
        source = SOURCE.read_text()
        if setup:
            source = source.replace("    import modal\n", "    import modal\n" + setup + "\n")
        result = subprocess.run([sys.executable, "-I", "-B", "-c", NETWORK_GUARD + source],
                                cwd=self.home, env=env, input=json.dumps(request),
                                text=True, timeout=10, capture_output=True, check=True)
        self.assertFalse(result.stderr)
        self.assertEqual(len(result.stdout.splitlines()), 1)
        for value in ("ak-", "as-", "leaked", "traceback"):
            self.assertNotIn(value, result.stdout.lower())
        return json.loads(result.stdout)

    # Keep the SDK profile reader, async synchronizer and RPC message types real.
    # Replace transport and remote environment hydration before any SDK method.
    transport = """
    from modal.config import config
    from modal.client import _Client
    from modal_proto import api_pb2
    from types import SimpleNamespace as NS
    from modal.environments import Environment
    async def token_info(req):
        assert isinstance(req, api_pb2.TokenInfoGetRequest)
        assert config.get("token_secret") != "as-override"
        assert "invalid.example" not in config.get("server_url")
        print("leaked SDK stdout")
        print("leaked SDK stderr", file=sys.stderr)
        return api_pb2.TokenInfoGetResponse(token_id=config.get("token_id"),
                                             workspace_name="example", workspace_id="ws-unit")
    async def client():
        async def members(req):
            return NS(members=["private-member", "second"] if config.get("environment") == "team" else ["one"])
        return NS(_stub=NS(TokenInfoGet=token_info, WorkspaceMembersList=members))
    _Client.from_env = client
    Environment.from_context = lambda: NS(hydrate=lambda: NS(name=config.get("environment"), object_id="en-unit"))
"""

    def test_cli_profile_and_identity(self):
        initial = self.config.read_bytes()
        profiles = self.call(dict(action="profiles"))
        self.assertRegex(profiles.pop("version"), r"^\d+\.")
        self.assertEqual(profiles,
                         dict(profiles=["personal", "shared"], profile="personal"))
        probe = self.call(dict(action="probe", profile="shared"), self.transport)
        self.assertEqual(probe, dict(account="example", environment="team", shared=True,
                                     owner=bridge.fingerprint("ws-unit", "en-unit", "ak-shared")))
        self.assertIn("error", self.call(dict(action="probe", profile="missing")))
        self.assertFalse(self.call(dict(action="probe", profile="personal"), self.transport)["shared"])
        mismatch = self.call(dict(action="clean", id=JOB, profile="personal", owner=probe["owner"]), self.transport)
        self.assertIn("已变化", mismatch["error"])
        self.assertEqual(initial, self.config.read_bytes())

    def simulated_run(self, failure):
        stage = self.home / "stage"
        stage.mkdir()
        (stage / "test.py").write_text("pass")
        setup = self.transport + """
    from unittest.mock import Mock, MagicMock
    modal.App = modal.Image = Mock()
    modal.Volume = MagicMock()
    modal.Volume.from_name.return_value.hydrate.return_value.object_id = "vo-test"
    modal.Sandbox = Mock()
""" + failure
        return self.call(dict(action="run", id=JOB, profile="shared",
                              owner=bridge.fingerprint("ws-unit", "en-unit", "ak-shared"),
                              stage=str(stage), gpu="T4", minutes=1, script="test.py"), setup)

    def test_volume_failure_is_not_a_lost_gpu_receipt(self):
        result = self.simulated_run('    modal.Volume.objects.create.side_effect = TimeoutError("upload timeout")')
        self.assertTrue(result["unsubmitted"])
        self.assertTrue(result["volumeUnverified"])

    def test_missing_sandbox_receipt_must_not_imply_no_gpu(self):
        result = self.simulated_run('    modal.Sandbox.create.side_effect = TimeoutError("lost receipt")')
        self.assertIn("error", result)
        self.assertNotIn("unsubmitted", result)

    def test_cli_safe_error(self):
        result = self.call(dict(action="probe", profile="shared"),
                           '    raise ValueError("payment method as-leaked")')
        self.assertIn("付款方式", result["error"])
        self.config.write_text("invalid as-leaked")
        self.assertIn("error", self.call(dict(action="profiles")))

    def test_sdk_methods_in_installed_cli(self):
        setup = """
    import inspect
    image = modal.Image.debian_slim(python_version="3.11").add_local_dir(os.getcwd(), remote_path="/project")
    volume = modal.Volume.from_name("cclink-test", environment_name="dev")
    assert callable(volume._instance_delete)
    volume.with_mount_options(read_only=True, sub_path="/cache")
    inspect.signature(modal.Sandbox.create).bind("python", "-c", "pass", app=None, name="test",
        tags={}, image=image, workdir="/project", gpu="L4", timeout=60, volumes={"/studio": volume}, env={})
    inspect.signature(modal.Sandbox.from_name).bind(APP, "test", environment_name="dev", include_terminated=True)
    assert all(hasattr(modal.Sandbox, attr) for attr in ("logs", "status", "terminate", "get_tags"))
"""
        self.assertEqual(self.call(dict(action="profiles"), setup)["profile"], "personal")


if __name__ == "__main__":
    unittest.main()
