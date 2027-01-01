import importlib.util
import json
import os
from pathlib import Path
import sys
import subprocess
import tempfile
from types import SimpleNamespace as Obj
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("bridge",Path(__file__).with_name("bridge.py"))
b = importlib.util.module_from_spec(spec)
REDACTION = (Path(__file__).with_name("redact.py")).read_text()
spec.loader.exec_module(b)
ID = "studio-kg-"+"a"*24


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.stage = self.root/"stage"
        self.stage.mkdir()
        with b.directory(self.root) as fd:
            root_id = b.identity(fd)
        self.q = dict(op="stage",id=ID,script="main.py",owner="example",root=d.name,rootId=root_id,
                      stage=str(self.stage),minutes=60,gpu="NvidiaTeslaT4",is_private=True,public=False)
        (self.root/"main.py").write_text("raise RuntimeError('never locally executed')")


class TestBridge(Base):
    def test_private(self):
        for flags in [dict(is_private=False),dict(public=True),dict(public=0)]:
            with self.assertRaises(b.Invalid):
                b.execute({**self.q,**flags},None)

    def test_write_handshake(self):
        source=REDACTION + "\n" + Path(b.__file__).read_text().split('if __name__ == "__main__":')[0]
        # Use the actual pipe protocol with an offline kernel stub.
        source += """
from types import SimpleNamespace as Obj
rpc = Obj(save_kernel=lambda *a,**kw: Obj(ref="example/"+ID,version_number=1,kernel_id=1,error="",
        invalid_dataset_sources=[],invalid_model_sources=[],invalid_kernel_sources=[],invalid_competition_sources=[]))
def stub_push(*a,**kw):
    with api.build_kaggle_client() as client:
        return client.kernels.kernels_api_client.save_kernel()
api = Obj(kernels_push=stub_push, build_kaggle_client=lambda:contextlib.nullcontext(Obj(kernels=Obj(kernels_api_client=rpc))))
def authenticate(q):
    return api, {}
def missing(call):
    return True
"""
        source += "ID = "+repr(ID)+"\nmain()"
        q=dict(self.q,**b.stage(self.q),requestId="id")
        q["op"]="push"
        for answer,expected in [("",["write","error"]),("ok\n",["write","result"])]:
            result=subprocess.run([sys.executable,"-I","-B","-c",source],input=json.dumps(q)+"\n"+answer,
                                  text=True,capture_output=True,timeout=5,check=True)
            self.assertEqual([json.loads(line)["kind"] for line in result.stdout.splitlines()],expected)
        q["sourceHash"]="wrong"
        result=subprocess.run([sys.executable,"-I","-B","-c",source],input=json.dumps(q)+"\n",
                              text=True,capture_output=True,timeout=5,check=True)
        self.assertEqual(json.loads(result.stdout)["kind"],"error")

    def test_paths(self):
        for path in ("a/.git/b","../x","/a","a\\b","a/%2e","x.pem","ACCESS_TOKEN","access_token.txt","nested/ACCESS_TOKEN-old","kaggle.json",
                     "xSecret.jpg","id_rsa","id_ed25519","id_ecdsa","credentials","y.p12","y.pfx","y.key","y.kdbx"):
            with self.assertRaises(b.Invalid):
                b.safe(path,True)
        for names in [["a","A"],["x","x/y"],["é","é"]]:
            with self.assertRaises(b.Invalid):
                b.unique(names)
        p = self.root/"main.py"
        (self.root/"sym").symlink_to(p)
        os.link(p,self.root/"hard")
        for n in ("sym","hard"):
            with self.assertRaises((OSError,b.Invalid)):
                b.local(self.root,n)

    def test_limit(self):
        (self.root/"main.py").write_bytes(b"x"*(b.MB+1))
        with self.assertRaises(b.Invalid):
            b.stage(self.q)

    def test_stage(self):
        (self.root/"lib").mkdir()
        (self.root/"lib/x").write_bytes(b"abc")
        self.q.update(uploads=["lib/x"],parentHash="1"*64)
        res = b.stage(self.q)
        src = (self.stage/"main.py").read_text()
        compile(src,"bootstrap","exec")
        self.assertEqual(res["bundleHash"],b.digest((self.stage/"data"/(ID+".bin")).read_bytes()))
        for var in ("STUDIO_CHECKPOINT","STUDIO_RESUME_DIR","STUDIO_OUTPUT"):
            self.assertIn(var,src)

    def test_private_resume_bootstrap(self):
        mount=self.root/"input"
        prior=mount/"prior"
        ck=prior/"studio-checkpoint"
        ck.mkdir(parents=True)
        (ck/"step").write_bytes(b"7")
        manifest=json.dumps({"id":"prior","files":{"studio-checkpoint/step":[1,b.digest(b"7")]}}).encode()
        (prior/"studio-manifest.json").write_bytes(manifest)
        work=self.root/"working"
        work.mkdir()
        (self.root/"part").write_text("3")
        (self.root/"main.py").write_text(
            "from pathlib import Path\nimport os\n"
            "step=int((Path(os.environ['STUDIO_RESUME_DIR'])/'step').read_text())\n"
            "n=str(step+int(Path('part').read_text()))\n"
            "for var in ['STUDIO_OUTPUT','STUDIO_CHECKPOINT']:\n"
            "    (Path(os.environ[var])/'value').write_text(n)\n"
        )
        self.q.update(uploads=["part"],parentHash=b.digest(manifest))
        b.stage(self.q)
        (self.stage/"data").rename(mount/"bundle")
        # Replace only the two mount points in this isolated test script.
        script=(self.stage/"main.py").read_text().replace("/kaggle/",str(self.root)+"/")
        cmd=[sys.executable,"-I","-B","-c",script]
        subprocess.run(cmd,cwd=work,env={"HOME":str(self.root)},check=True)
        result=json.loads((work/"studio-manifest.json").read_bytes())
        self.assertEqual(result["id"],ID)
        for name in ["studio-output/value","studio-checkpoint/value"]:
            self.assertEqual(result["files"][name],[2,b.digest(b"10")])

    def test_sse(self):
        r = Obj(headers={"Content-Type":"text/event-stream"},iter_content=lambda n:[
            b'data: {"data":"hi',b'!"}\n\ndata: END_OF_LOG\ndata: no\n'])
        self.assertEqual(list(b.log_events(r)),["hi!"])
        r.headers = {}
        r.iter_content = lambda n:[b'[{"data":"a"},{"data":"b"}]']
        self.assertEqual(list(b.log_events(r)),["a","b"])
        for secret in ["KGAT_abc","KGRT_key","f"*32,"Authorization: abc","Cookie: xyz","-----BEGIN PRIVATE KEY-----\nabc"]:
            self.assertEqual(b.redact(secret),"[已隐藏]")

    def test_secret_prefixes(self):
        for raw in ["hf_"+"z"*34,"ghp_abc","sk-proj-test","Signature=abc","github_pat_example"]:
            frames=[]
            out=b.log_tail([raw[:2],raw[2:]+"\n"],dict(owner="example",follow=True),frames.append)
            self.assertEqual(out["text"].strip(),"[已隐藏]")
            self.assertNotIn(raw,str(frames))

    def test_event_lines(self):
        for kind in ["text/event-stream","application/json"]:
            frames=[]
            body=[{"data":"epoch 1"},{"data":"epoch 2"},{"data":"epoch 3"}]
            def chunks(_):
                if kind=="text/event-stream":
                    for event in body:
                        line=("data: "+json.dumps(event)+"\n").encode()
                        yield line[:10]
                        yield line[10:]
                        self.assertTrue(frames)
                else:
                    yield json.dumps(body).encode()
            events=b.log_events(Obj(headers={"Content-Type":kind},iter_content=chunks))
            out=b.log_tail(events,dict(owner="example",follow=True),frames.append)
            self.assertEqual(out["text"].splitlines(),[e["data"] for e in body])
            self.assertEqual(frames[-1],out)

    def test_record_secrets(self):
        for kind in ["text/event-stream","application/json"]:
            for parts,secret in [(["Authorization: ","DEMO_VALUE"],"DEMO_VALUE"),
                                 (["KG","AT_","DEMO_SUFFIX","REST"],"DEMO_SUFFIX"),
                                 (["a"*16,"b"*16],"a"*16),
                                 (["-----BE","GIN PRIVATE ","KEY-----","private-data"],"private-data"),
                                 (["KGAT_demo","-----BE","GIN PRIVATE KEY-----\n","block-body\n"],"block-body"),
                                 (["hf_","a"*70000,"DEMO_END"],"DEMO_END")]:
                with self.subTest(kind=kind,secret=secret):
                    body=[{"data":x} for x in parts]
                    chunks=[("data: "+json.dumps(x)+"\n").encode() for x in body] if kind.startswith("text/") else [json.dumps(body).encode()]
                    events=b.log_events(Obj(headers={"Content-Type":kind},iter_content=lambda _:chunks))
                    frames=[]
                    out=b.log_tail(events,dict(owner="example",follow=True),frames.append)
                    self.assertFalse(any(secret in x["text"] for x in [*frames,out]))
                    self.assertIn("[已隐藏]",out["text"])

    def test_failed_identity(self):
        with patch.object(b,"authenticate",return_value=(Obj(dataset_status=lambda _: "failed"),{})),patch.object(b,"dataset_info",return_value=12):
            for op in ("datasetStatus", "deleteDataset"):
                with self.assertRaises(b.Invalid):
                    b.execute(dict(self.q,op=op,datasetId=12,bundleHash="abc"),None)
            result=b.execute(dict(self.q,op="datasetStatus",datasetSent=True),None)
            self.assertEqual(result["datasetId"],12)

    def test_push_folder(self):
        q=self.q
        q.update(b.stage(q))
        def push(path,**kwargs):
            self.assertTrue(Path(path).is_relative_to(self.stage))
            raise InterruptedError()
        with patch.object(b,"missing",return_value=True),self.assertRaises(InterruptedError):
            b.push(Obj(kernels_push=push,build_kaggle_client=None),q)

    def test_idle_fragment_is_not_released(self):
        f = b.LogFilter()
        self.assertEqual(f.feed("INFO API "), "")
        self.assertEqual(f.feed("",idle=True), "[已隐藏]\n")
        self.assertNotIn("offline-example",f.feed("key: offline-example"))
        self.assertEqual(f.feed("epoch 2"),"epoch 2\n")
        f.feed("loss=0.42")
        self.assertEqual(f.feed("",idle=True), "loss=0.42\n")

    def test_record_partitions(self):
        import random
        rng = random.Random(20270102)
        cases = json.loads(Path(__file__).with_name("redact-cases.json").read_text())
        for case in cases:
            values = case.get("hide", [])
            # Reconstruct the original line, keeping explicit value boundaries.
            lines = case["lines"]
            if values:
                separator = "\n" if lines[0] in ("refresh token", "f") else ""
                lines = [separator.join(lines)]
            for line in lines:
                forbidden = {v[i:i+6] for v in values for i in range(max(1,len(v)-5))}
                splits = [(i,) for i in range(1,len(line))]
                splits += [sorted(rng.sample(range(1,len(line)),2)) for _ in range(8)]
                for cuts in splits:
                    parts = [line[a:b] for a,b in zip([0,*cuts],[*cuts,len(line)])]
                    rows = [{"data":p} for p in parts]
                    for kind in ("text/event-stream","application/json"):
                        payload = ("".join("data: "+json.dumps(row)+"\n" for row in rows)
                                   if kind.startswith("text/") else json.dumps(rows)).encode()
                        stream = Obj(headers={"Content-Type":kind},iter_content=lambda _:
                                     (payload[i:i+7] for i in range(0,len(payload),7)))
                        frames = []
                        result = b.log_tail(b.log_events(stream),dict(owner="someone",follow=True),frames.append)
                        for frame in [*frames,result]:
                            text = frame["text"].replace("\n","")
                            self.assertFalse(any(v in text for v in forbidden),(kind,parts,text))
                        if not values:
                            self.assertEqual(result["text"].replace("\n",""),line,(kind,parts))

    def test_redaction_table(self):
        cases=json.loads(Path(__file__).with_name("redact-cases.json").read_text())
        for case in cases:
            lines=case["lines"]+["epoch 9 loss=0.25"]
            for kind in ("plain","text/event-stream","application/json"):
                with self.subTest(lines=lines,kind=kind):
                    frames=[]
                    if kind=="plain":
                        text=b.redact("\n".join(lines))
                    else:
                        rows=[{"data":line} for line in lines]
                        chunks=[("data: "+json.dumps(row)+"\n").encode() for row in rows] if kind.startswith("text/") else [json.dumps(rows).encode()]
                        events=b.log_events(Obj(headers={"Content-Type":kind},iter_content=lambda _:chunks))
                        text=b.log_tail(events,dict(owner="someone",follow=True),frames.append)["text"]
                    if "hide" in case:
                        self.assertIn("[已隐藏]",text)
                        for value in case["hide"]:
                            self.assertNotIn(value,text)
                            self.assertTrue(all(value not in f["text"] for f in frames))
                    else:
                        self.assertIn("\n".join(case["lines"]),text)
                    if not case.get("cut"):
                        self.assertIn(lines[-1],text)

    def test_api_key_and_metrics(self):
        for key in ["API key","API   key","API_key","api-key","apikey"]:
            for sep in [":"," = ","  "]:
                self.assertNotIn("offline-example",b.redact(key+sep+"offline-example"))
        self.assertNotIn("dXNlcjpwYXNz",b.redact("Basic dXNlcjpwYXNz"))
        self.assertEqual(b.redact("Basic CNN epoch 1"),"Basic CNN epoch 1")

    def test_after_mask(self):
        for mime in ["text/event-stream","application/json"]:
            for parts in [["https://example.invalid/abc"],["API ","ke","y: ","offline-example"],["api  ","  key=offline-example"],["KGAT_","offline-example"],["Authorization: ","offline-example"]]:
                with self.subTest(mime=mime,parts=parts):
                    rows=[{"data":d} for d in ["epoch 1",*parts,"epoch 2","accuracy 98%","Basic CNN"]]
                    chunks=[("data: "+json.dumps(row)+"\n").encode() for row in rows] if mime.startswith("text/") else [json.dumps(rows).encode()]
                    events=b.log_events(Obj(headers={"Content-Type":mime},iter_content=lambda _:chunks))
                    frames=[]
                    result=b.log_tail(events,dict(owner="someone",follow=True),frames.append)
                    self.assertNotIn("offline-example",str([result,*frames]))
                    self.assertEqual(result["text"].splitlines(),["epoch 1","[已隐藏]","epoch 2","accuracy 98%","Basic CNN"])

    @unittest.skipUnless(sys.platform=="darwin","Darwin exclusive rename")
    def test_replaced_parent(self):
        parent=self.root/"results"
        parent.mkdir()
        stage=parent/"stage"
        stage.mkdir()
        with b.directory(stage) as fd:
            self.q.update(stage=str(stage),stageId=b.identity(fd),output="results/job",tree=b.digest(b"{}"))
        with tempfile.TemporaryDirectory() as other:
            moved=Path(other)/"moved"
            def swap():
                parent.rename(moved)
                parent.mkdir()
            with self.assertRaises(b.Invalid):
                b.publish(self.q,swap)
            self.assertFalse((moved/"job").exists())

    def test_tail(self):
        frames = []
        chunks = ["x"*70000+"\nKG", "AT_hidden\n-----BEGIN RSA PRIV","ATE KEY-----\n", "leak\n"]
        out=b.log_tail(chunks,dict(owner="example",follow=True),frames.append)
        self.assertTrue(out["truncated"])
        self.assertLessEqual(len(out["text"].encode()),65536)
        for text in [out,*frames]:
            self.assertNotIn("leak",text["text"])
            self.assertNotIn("hidden",text["text"])

    @unittest.skipUnless(sys.platform=="darwin","Darwin exclusive rename")
    def test_exclusive_publish_and_recovery(self):
        q=self.q
        (self.stage/"file").write_bytes(b"42")
        with b.directory(self.stage) as fd:
            q.update(stageId=b.identity(fd),output="out",
                      tree=b.digest(json.dumps({"file":[2,b.digest(b"42")]}).encode()))
        target=self.root/"out"
        target.mkdir()
        with self.assertRaises(b.Invalid):
            b.publish(q)
        self.assertEqual(list(target.iterdir()),[])
        target.rmdir()
        def refuse():
            raise PermissionError()
        with self.assertRaises(PermissionError):
            b.publish(q,refuse)
        self.assertFalse(target.exists())
        self.assertTrue(b.publish(q))
        q.pop("stage")
        self.assertTrue(b.publish(q))
        (target/"file").write_bytes(b"24")
        with self.assertRaises(b.Invalid):
            b.publish(q)

    def test_quota(self):
        dt = b.datetime.timedelta
        gpu = Obj(time_used=dt(hours=4),total_time_allowed=dt(hours=30),time_reserved=dt(hours=1))
        result=b.quota(Obj(gpu_quota=gpu,tpu_quota=None,quota_refresh_time=None))
        self.assertEqual(result["gpu"]["remainingSec"],26*3600)
        self.assertIsNone(result["tpu"])

    def test_download(self):
        with patch.object(b,"pages",return_value={"studio-manifest.json":"manifest","studio-output/../a":"a"}), \
             patch.object(b,"download",side_effect=lambda u,n,f: (f.write(json.dumps({"id":ID,"files":{"studio-output/../a":[1,"a"*64]}}).encode()),"a"*64)):
            with self.assertRaises(b.Invalid):
                b.output(None,self.q)


@unittest.skipUnless(importlib.util.find_spec("kagglesdk"),"requires isolated SDK")
class TestSDK(Base):
    def setUp(self):
        super().setUp()
        env=patch.dict(os.environ,{"HOME":str(self.root)},clear=True)
        env.start()
        self.addCleanup(env.stop)
        offline=patch("requests.sessions.Session.send",side_effect=AssertionError("network"))
        offline.start()
        self.addCleanup(offline.stop)
        import kaggle
        self.api=kaggle.api

    def test_legacy_401_probe(self):
        import requests
        from kagglesdk.kaggle_http_client import KaggleHttpClient
        with patch.dict(self.api.config_values, dict(username="example",key="x"*32,auth_method="LEGACY_API_KEY"),clear=True), \
             patch.object(KaggleHttpClient,"_try_fill_auth"), patch.object(self.api,"quota_view") as quota:
            quota.side_effect=requests.HTTPError(response=Obj(status_code=401))
            _,info=b.authenticate({"op":"probe"})
            self.assertTrue(info["version"])
            self.assertNotIn("owner",info)
            quota.side_effect=requests.HTTPError(response=Obj(status_code=403))
            with self.assertRaises(requests.HTTPError):
                b.authenticate({"op":"probe"})

    def test_oauth_401(self):
        import kagglesdk, requests
        creds = kagglesdk.KaggleCredentials.__new__(kagglesdk.KaggleCredentials)
        error=requests.HTTPError(response=Obj(status_code=401))
        with patch.object(kagglesdk.KaggleCredentials,"delete") as delete, \
             patch.object(kagglesdk.KaggleCredentials,"load",return_value=creds), \
             patch.object(creds,"get_access_token",side_effect=error):
            b.protect_credentials(kagglesdk.KaggleCredentials)
            self.assertFalse(self.api._authenticate_with_oauth_creds())
            delete.assert_not_called()

    def test_push_request(self):
        q=self.q
        q.update(b.stage(q),dataset="other/input",resumeFrom=ID,parent=dict(id=ID,owner="example",kernelId=1))
        with patch.object(b,"missing",return_value=True),patch.object(b,"kernel_info",return_value=1), \
             patch.object(self.api,"kernels_status",return_value=Obj(status=Obj(name="COMPLETE"))), \
             patch.object(self.api,"build_kaggle_client") as build:
            save=build.return_value.__enter__.return_value.kernels.kernels_api_client.save_kernel
            save.return_value=Obj(ref=b.ref(q),kernel_id=1,version_number=1,error="",invalid_dataset_sources=[],
                invalid_competition_sources=[],invalid_model_sources=[],invalid_kernel_sources=[])
            def deny():
                raise b.Invalid("disabled")
            with self.assertRaisesRegex(b.Invalid,"disabled"):
                b.push(self.api,q,deny)
            save.assert_not_called()
            for gpu in ("NvidiaTeslaT4","CPU"):
                q["gpu"]=gpu
                b.push(self.api,q)
                req=save.call_args.args[0]
                wire=req.to_dict()
                self.assertIs(wire["isPrivate"],True)
                self.assertIs(wire["enableInternet"],False)
                self.assertEqual(wire.get("machineShape"),None if gpu=="CPU" else gpu)
                self.assertTrue(req.is_private)
                self.assertFalse(req.enable_internet)
                self.assertEqual(req.enable_gpu,gpu!="CPU")
                self.assertEqual(req.kernel_data_sources,[b.ref(q)])
                self.assertEqual(req.dataset_data_sources,["other/input"])
                self.assertEqual(req.session_timeout_seconds,3600)

    def test_revoke_before_delete(self):
        def deny():
            raise b.Invalid("disabled")
        q=dict(self.q,datasetSent=True,datasetId=12,bundleHash="abc",kernelId=7,status="ERROR")
        with patch.object(b,"authenticate",return_value=(self.api,{})),patch.object(b,"missing",return_value=False), \
             patch.object(b,"kernel_info",return_value=7),patch.object(self.api,"build_kaggle_client") as build, \
             patch.object(self.api,"kernels_status",return_value=Obj(status=Obj(name="ERROR"))):
            for op in ("deleteDataset","deleteKernel"):
                with self.assertRaisesRegex(b.Invalid,"disabled"):
                    b.execute(dict(q,op=op),None,deny)
            sdk=build.return_value.__enter__.return_value
            sdk.datasets.dataset_api_client.delete_dataset.assert_not_called()
            sdk.kernels.kernels_api_client.delete_kernel.assert_not_called()

    def test_revoke_during_upload_or_retry(self):
        import requests
        (self.root/"x").write_bytes(b"abc")
        self.api.config_values[self.api.CONFIG_NAME_USER]="example"
        for until in (0,1):
            with self.subTest(until=until):
                folder=self.root/str(until)
                folder.mkdir()
                q=dict(self.q,stage=str(folder),uploads=["x"])
                q.update(b.stage(q))
                enabled=True
                def check():
                    if not enabled:
                        raise b.Invalid("disabled")
                def upload(*args):
                    nonlocal enabled
                    enabled=bool(until)
                def create(*args):
                    nonlocal enabled
                    enabled=False
                    raise requests.ConnectionError()
                with patch.object(b,"missing",return_value=True),patch.object(self.api,"upload_files",side_effect=upload), \
                     patch.object(self.api,"dataset_status",side_effect=requests.HTTPError()),patch("time.sleep"), \
                     patch.object(self.api,"build_kaggle_client") as build:
                    rpc=build.return_value.__enter__.return_value.datasets.dataset_api_client.create_dataset
                    rpc.side_effect=create
                    with self.assertRaises(b.Invalid):
                        b.create_dataset(self.api,q,check)
                    self.assertEqual(rpc.call_count,until)

    def test_dataset_request(self):
        import requests
        self.q.update(uploads=["x"])
        (self.root/"x").write_bytes(b"private")
        self.q.update(b.stage(self.q))
        self.api.config_values[self.api.CONFIG_NAME_USER]="example"
        with patch.object(b,"missing",return_value=True),patch.object(self.api,"upload_files"), \
             patch.object(self.api,"dataset_status",side_effect=requests.HTTPError()), \
             patch.object(self.api,"build_kaggle_client") as build:
            create=build.return_value.__enter__.return_value.datasets.dataset_api_client.create_dataset
            create.return_value=Obj(error="",ref=b.ref(self.q,True))
            self.assertTrue(b.create_dataset(self.api,self.q))
            req=create.call_args.args[0]
            self.assertTrue(req.is_private)
            self.assertIs(req.to_dict()["isPrivate"],True)
            self.assertEqual(req.license_name,"unknown")
            self.assertIn(self.q["bundleHash"],req.description)

    def test_rejects_untrusted_redirect(self):
        with self.assertRaises(b.Invalid):
            b.download("https://storage.googleapis.com.evil.invalid/file",1,None)

    def test_pages(self):
        with patch.object(self.api,"build_kaggle_client") as build:
            call=build.return_value.__enter__.return_value.kernels.kernels_api_client.list_kernel_session_output
            page=Obj(files=[Obj(file_name="out",url="u")],next_page_token="next")
            call.side_effect=[page,Obj(files=[],next_page_token="")]
            self.assertEqual(b.pages(self.api,self.q),{"out":"u"})
            call.side_effect=[page,page]
            with self.assertRaises(b.Invalid):
                b.pages(self.api,self.q)


if __name__=="__main__":
    unittest.main()
