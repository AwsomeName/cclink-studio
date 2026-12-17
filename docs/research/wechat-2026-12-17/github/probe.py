"""Read only fixed, synthetic public GitHub test fixtures. Never touches WeChat or Studio."""
import base64
import collections
import hashlib
import io
import json
import re
import subprocess
import zipfile

SAMPLES = {
    "collection-100": "0b1f5974990975b2ca87f5c44ca94abb0343148b",
    "collection-86": "c959eb3c3013d8493b8d08e625055ae4257b98e2",
    "group-a": "2fc1e6ce7593a9a83f00810349bfb34bdd8dfac5",
    "group-a-later": "4fd730e289c7cad4a9df3448c97d531b1f4f5fe5",
    "interleave": "14f99a98e516aee64f93acbf385d83938d92ef52",
    "files-only": "41fa009d27062adb7add85aac4d2b2780fb8a32e",
    "text-note": "40f697658ff0a33ace4b2d0c6963996b5aa63559",
    "not-wechat": "8e1fbfe9b1053c70d2e782f12aaec6e92521e541",
}
STANDARD = "9504452e3a7982ca1978197fbce5e2f889d15d04"


def github_blob(repo, sha):
    response = subprocess.check_output(
        ["gh", "api", "-X", "GET", f"repos/{repo}/git/blobs/{sha}"], timeout=30
    )
    raw = base64.b64decode(json.loads(response)["content"])
    assert hashlib.sha1(b"blob %d\0" % len(raw) + raw).hexdigest() == sha
    return raw


def probe_zip(sha):
    raw = github_blob("freestylefly/WeChatBridge", sha)
    rows = []
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        entries = [f for f in z.infolist() if not f.is_dir()]
        assert sum(f.file_size for f in entries) < 1024 * 1024
        assert z.testzip() is None
        texts = [f for f in entries if f.filename.lower().endswith(".txt")]
        for f in texts:
            # The fixtures use minute precision. This expression is deliberately fixture-specific.
            body = z.read(f).decode("utf-8-sig").replace("\r\n", "\n")
            matches = list(re.finditer(r"(?m)^·([^\n]+)\n(\d{4}年\d{1,2}月\d{1,2}日 \d\d:\d\d)\n", body))
            for i, m in enumerate(matches):
                end = matches[i+1].start() if i+1 < len(matches) else len(body)
                rows.append((m[1], m[2], body[m.end():end].rstrip("\n")))
    return rows, dict(files=len(entries), txt=len(texts), headers=len(rows),
                      display_names=len({r[0] for r in rows}))


def probe_chatlab():
    md = github_blob("ChatLab/ChatLab", STANDARD).decode()
    examples = re.findall(r"```json\n(.*?)\n```", md.split("### 群聊示例")[1], re.S)
    report = {}
    for sample in examples[:2]:
        data = json.loads(sample)
        ids = {m["platformId"] for m in data["members"]}
        msgs = data["messages"]
        assert all(m["sender"] in ids for m in msgs)
        keys = {m["platformMessageId"] for m in msgs if "platformMessageId" in m}
        links = [m["replyToMessageId"] for m in msgs if "replyToMessageId" in m]
        assert all(k in keys for k in links)
        report[data["meta"]["type"]] = dict(platform=data["meta"]["platform"],
            members=len(ids), messages=len(msgs), ids=len(keys), resolved_replies=len(links))
    rows = [json.loads(line) for line in re.search(r"```jsonl\n(.*?)\n```", md, re.S)[1].splitlines() if line]
    report["jsonl"] = dict(collections.Counter(r["_type"] for r in rows))
    assert report["group"]["resolved_replies"] == 1 and report["private"]["ids"] == 0
    return report


def main():
    data, stats = {}, {}
    for name, sha in SAMPLES.items():
        data[name], stats[name] = probe_zip(sha)
    left, right = data["collection-100"], data["collection-86"]
    assert (len(left), len(right)) == (100, 86)
    assert not any(data[k] for k in ("text-note", "files-only", "not-wechat"))
    common = set(left) & set(right)
    collisions = {a[:2] for a in left} & {b[:2] for b in right}
    assert len(common) == 85 and len(collisions) == 86
    print(json.dumps(dict(weChatBridge=stats,
        same_conversation_hypothesis=dict(raw_rows=len(left+right),
            same_name_minute_body=len(common), unique_name_minute_body=len(set(left+right)),
            same_name_minute=len(collisions), unique_name_minute=len(set(x[:2] for x in left+right)),
            same_name_minute_different_body=len(collisions)-len(common)),
        chatlab=probe_chatlab()), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
