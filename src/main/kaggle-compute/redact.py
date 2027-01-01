"""Kaggle log and error filtering. Keep the rules in sync with redact.ts."""
import base64
import re

_MASK = "[已隐藏]"
_FIELD = re.compile(
    r"""\b(?:authorization|cookie|(?:access|refresh)[ \t_-]*token|tokens?|password|secret|signature|api[ \t_-]*key|bearer)\b"""
    r"""(?=(?:["']?[ \t]*[:=]|[ \t]*["']|[ \t]*$))|\b(?:api[ \t_-]*key|bearer)\b(?=[ \t])""", re.I)
_BASIC = re.compile(r"\bbasic[ \t]+([a-z0-9+/]+={0,2})(?![a-z0-9+/=])", re.I)
_RAW = re.compile(r"\b(?:ak-|as-|sk-|ghp_|github_pat_|hf_)[\w-]*|KG[AR]T_\S*|[a-f\d]{32}|(?:https?://|/Users/|/home/).*", re.I)
_MARKERS = ("authorization cookie access_token refresh_token token tokens password secret signature "
            "apikey api_key bearer kgat_ kgrt_ hf_ ak- as- sk- ghp_ github_pat_ "
            "basic https:// http:// /users/ /home/ -----begin").split()
_PREFIXES = {m[:i] for m in _MARKERS for i in range(1,len(m))} - set(_MARKERS)


def _basic(match):
    value = match[1]
    try:
        data = base64.b64decode(value + "="*(-len(value)%4), validate=True)
        if base64.b64encode(data).decode().rstrip("=") == value.rstrip("=") and ":" in data.decode():
            return _MASK
    except ValueError:
        pass
    return match[0]


def _continuation(value):
    value = value.strip()
    if not value or value.lower() in ("basic","bearer"):
        return "value"
    if value in ("''", '""'):
        return "value"
    if value[0] in ("'",'"') and value[0] not in re.sub(r"\\.", "", value[1:]):
        return value[0]
    return ""


# Hold only the undecidable suffix. The rest of the record can be shown immediately.
_TAIL = re.compile(r"\bbasic(?:[ \t]+[a-z0-9+/]*={0,2})?$|\b(?:api|access|refresh)[ \t_-]*[a-z]*$"
                   r"|\b[\w:/-]+$|[a-f0-9]+$", re.I)
_METRIC = re.compile(r"^[\w./-]+(?:\s*[:=]\s*|\s+)[+-]?\d")
_NUMBER = re.compile(r"""^(?:\d+|'\d+'|"\d+")(?=[\s,;}\]]|$)""")


def _hold(text):
    tail = text[-256:]
    m = _TAIL.search(tail)
    if not m:
        return 0
    word = re.sub(r"^(api|access|refresh)[ \t_-]+", r"\1_", m[0].lower())
    if (word in _PREFIXES or word in _MARKERS or word.startswith("basic ")
            or re.fullmatch("[a-f0-9]{1,31}",word)):
        return len(m[0])
    return 0


class LogFilter:
    """Keep undecidable transport fragments private, preserving display boundaries."""
    def __init__(self):
        self.parts = []
        self.state = self.prefix = ""
        self.cut = False
        self.size = self.held = 0

    def _emit(self, hard):
        parts, self.parts = self.parts, []
        self.held = 0
        text = "".join(parts)
        for field in _FIELD.finditer(text):
            rest = text[field.end():]
            value = re.sub(r"""^["']?[ \t]*[:=]""", "", rest).strip()
            if field[0].lower() in ("token","tokens") and _NUMBER.match(value):
                continue
            self.state = _continuation(value) or ("" if hard else "fragment")
            text = text[:field.start()] + _MASK
            break
        clean = _RAW.sub(_MASK, _BASIC.sub(_basic,text))
        if clean != text and not hard:
            self.state = "fragment"
        if clean == "".join(parts):
            clean = "\n".join(parts)
        return clean + "\n" if clean else ""

    def feed(self, record, newline=False, final=False, idle=False):
        hard = newline or final
        scan = self.prefix + record
        self.prefix = scan[-10:]
        self.size = self.size + len(record) if self.state or self.parts else len(record)
        if self.size > 65536 or re.search(r"-----BEGIN ",scan,re.I):
            self.cut = True
            return _MASK
        if idle:
            # Finish a normal metric without carrying numeric fragments into later records.
            if _METRIC.match("".join(self.parts)) and not _FIELD.search("".join(self.parts)):
                return self._emit(True)
            self.parts.clear()
            self.held = 0
            self.state = "fragment"
            return _MASK + "\n"
        result = ""
        if self.parts:
            previous = "".join(self.parts)
            merged = previous + record
            # Join only a possible split marker, digest, scheme, or token value.
            start = len(previous) - _hold(previous)
            candidate = merged[start:]
            cont = (re.search(r"(?i)(?<!refresh )(?<!access )\btokens?\s+$",previous) or _hold(candidate) == len(candidate) or _FIELD.match(candidate)
                    or _RAW.match(candidate) or _BASIC.match(candidate) or re.match(r"(?i)^(tokens?|secret|password)\w",candidate)
                    or re.match(r"(?i)^tokens?\s*[:=]",previous))
            if not cont and len(self.parts)>1 and re.fullmatch(r"[a-f0-9]+",previous,re.I):
                suffix=self.parts[-1]+record
                if _hold(suffix)==len(suffix) or _FIELD.match(suffix) or _RAW.match(suffix):
                    result="\n".join(self.parts[:-1])+"\n"
                    self.parts=self.parts[-1:]
                    cont=True
            if not cont or (_METRIC.match(record) and (_METRIC.match(previous) or _BASIC.search(previous))) or (_FIELD.match(record) and not _FIELD.match(candidate)):
                result = self._emit(False)
        if self.state in ("'",'"'):
            if self.state in re.sub(r"\\.", "", record):
                self.state = ""
            return result
        if self.state == "value":
            self.state = _continuation(record.lstrip(" \t:=")) or ("" if hard else "fragment")
            return result
        if self.state == "fragment":
            if not _METRIC.match(record) and not _FIELD.match(record):
                if hard:
                    self.state = ""
                return result
            self.state = ""
        if record:
            self.parts.append(record)
        if not self.parts:
            return result
        text = "".join(self.parts)
        if not final and (_hold(text) or re.search(r"(?i)(?<!refresh )(?<!access )\btokens?\s+$",text) or re.search(r"""(?i)\btokens?\s*[:=]\s*["']?\d*$""",text)):
            if not _RAW.search(text) and not re.match(r"(?i)^(epoch|accuracy|loss|step)\s+\d+$",text):
                self.held = len(text)
                return result
        return result + self._emit(hard)


def redact(text, owner=""):
    filt = LogFilter()
    result = []
    for line in text.split("\n"):
        result.append(filt.feed(line))
        if filt.cut:
            break
    if filt.held and not filt.cut:
        result.append(filt.feed("",final=True))
    text = "".join(result).removesuffix("\n")
    if owner:
        text = re.sub(re.escape(owner), "***", text, flags=re.I)
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text)
