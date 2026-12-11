#!/usr/bin/env python3
"""v3.2.1 — decrypt the PUBLIC Byse playback configuration.

Discovery (2026-12-11): GET /api/videos/<code>/ on the wmp host returns
the video info INCLUDING the encrypted playback object — key_parts,
iv and payload all public, NO PoW needed. The PoW gate only guards the
stream-token/download surface. AES-256-GCM with the key derived from
key_parts (ys/xs from videoPagesBundle--xdPQ1N1.js)."""

import json
import sys
import urllib.request

sys.path.insert(0, "/home/z/my-project/scripts")
from byse_pow_common import b64url_decode, derive_key  # noqa: E402

BASE = "https://fpgvjbo5k8c8rd.org"
CODE = sys.argv[1] if len(sys.argv) > 1 else "ux0huyzhvkb8"
UA = (
    "Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"
)
common = {
    "User-Agent": UA,
    "Content-Type": "application/json",
    "Origin": BASE,
    "Referer": f"{BASE}/wmp/{CODE}",
}


def main():
    req = urllib.request.Request(f"{BASE}/api/videos/{CODE}/", headers=common)
    with urllib.request.urlopen(req, timeout=25) as r:
        data = json.loads(r.read().decode())

    pb = data.get("playback") or {}
    fields = {
        k: (v[:50] if isinstance(v, str) else v)
        for k, v in pb.items()
        if k not in ("payload", "key_parts")
    }
    print("playback:", fields)
    print("key_parts:", len(pb.get("key_parts", [])))
    if not pb.get("payload"):
        print("no payload — fail")
        return

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = derive_key(pb.get("version"), pb.get("key_parts", []))
    print("derived key bytes:", len(key))
    try:
        plain = AESGCM(key).decrypt(b64url_decode(pb["iv"]), b64url_decode(pb["payload"]), None)
        cfg = json.loads(plain.decode())
    except Exception as e:
        print("decrypt failed:", type(e).__name__, str(e)[:150])
        return
    print("*** فك التشفير نجح — المصادر ***")
    for src in cfg.get("sources", []):
        print("  ▶", src.get("label") or src.get("quality"), "|", src.get("mime_type"), "|", (src.get("url") or "")[:140])
    if cfg.get("poster_url"):
        print("  poster:", cfg["poster_url"][:100])


if __name__ == "__main__":
    main()
