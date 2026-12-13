#!/usr/bin/env python3
"""v3.2.1 — Byse (voe-SPA) FULL extraction experiment.

Complete reverse-engineered wire contract of the «سيرفر 3» SPA behind
m.myseed.tv watch pages (fpgvjbo5k8c8rd.org and siblings, 2026-12):

  1. POST /api/videos/<code>/embed/captcha        {}
       -> {pow_nonce, pow_difficulty, pow_token, expires_in}
  2. solve custom hashcash (pow-BVoJR6z4.js: 4-word state + 512-word
     PRNG, gr(nonce+":"+s) needs >= difficulty leading zero BITS)
  3. POST /api/videos/<code>/embed/captcha/verify  {pow_token, solution}
       -> {status:"ok", token, expires_in:1800}
  4. GET  /api/videos/<code>/embed/playback
         header: X-Captcha-Token: <token>
       -> {..., playback: {key_parts, version, iv, payload}, files, ...}
  5. AES-GCM decrypt: key = concat(base64url(part) for part in
     ys(key_parts, version)) — ys picks parts[a-1], parts[b-1] where
     (a, b) = (version, 31-version) when both indices are in range,
     else all parts. iv/payload are base64url.
       -> {sources: [{quality, label, mime_type, url, ...}], tracks, poster_url}
"""

import base64
import json
import sys
import urllib.request

M32 = 0xFFFFFFFF


def rotl(t, e):
    return ((t << e) | (t >> (32 - e))) & M32


def imul(t, e):
    return (t * e) & M32


def ye(t):
    t[0] = (t[0] + t[1]) & M32
    t[3] = rotl(t[3] ^ t[0], 16)
    t[2] = (t[2] + t[3]) & M32
    t[1] = rotl(t[1] ^ t[2], 12)
    t[0] = (t[0] + t[1]) & M32
    t[3] = rotl(t[3] ^ t[0], 8)
    t[2] = (t[2] + t[3]) & M32
    t[1] = rotl(t[1] ^ t[2], 7)


def gr(t):
    e = [1779033703, 3144134277, 1013904242, 2773480762]
    for i in range(len(t)):
        e[0] = (e[0] + t[i]) & M32
        e[0] = rotl(e[0], 7)
        ye(e)
    for _ in range(8):
        ye(e)
    r = [0] * 512
    for i in range(512):
        ye(e)
        r[i] = (e[0] ^ e[2]) & M32
    for _ in range(2):
        for s in range(512):
            a = r[s] & 511
            c = (r[s] + r[a]) & M32
            c = rotl(c, 13)
            c = (c ^ imul(r[(s + 1) & 511], 2654435761)) & M32
            r[s] = c
            e[0] = (e[0] ^ c) & M32
            ye(e)
    n = [0] * 8
    for i in range(8):
        ye(e)
        s = e[0]
        a = i * 64
        for c_ in range(64):
            d = r[a + c_]
            s = (s + d) & M32
            s = rotl(s, 5)
            s = (s ^ imul(d, 2246822519)) & M32
        n[i] = (s ^ e[2]) & M32
    return n


def wr(t):
    e = 0
    for w in t:
        if w == 0:
            e += 32
            continue
        return e + (32 - w.bit_length())
    return e


def solve_pow(nonce, diff, limit=5_000_000):
    prefix = [ord(c) & 255 for c in (nonce + ":")]
    for s in range(limit):
        d = gr(prefix + [ord(c) & 255 for c in str(s)])
        if wr(d) >= diff:
            return s
    return None


def b64url_decode(s):
    s = s.replace("-", "+").replace("_", "/")
    s += "=" * ((4 - len(s) % 4) % 4)
    return base64.b64decode(s)


def derive_key(version, key_parts):
    """ys + xs from videoPagesBundle: swap-index selection then concat."""
    parts = [p for p in key_parts if isinstance(p, str) and p]
    swap = []
    try:
        n = int(str(version).strip())
        if 1 <= n <= 20:
            a, b = n, 31 - n
            if 1 <= a <= len(parts) and 1 <= b <= len(parts):
                swap = [a, b]
    except (ValueError, TypeError):
        swap = []
    chosen = [parts[i - 1] for i in swap if 1 <= i <= len(parts)] if swap else []
    chosen = [p for p in chosen if p] or parts
    return b"".join(b64url_decode(p) for p in chosen)


def call(url, method="POST", body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read().decode()[:4000]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:4000]


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else "https://fpgvjbo5k8c8rd.org"
    code = sys.argv[2] if len(sys.argv) > 2 else "ux0huyzhvkb8"
    ua = (
        "Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"
    )
    common = {
        "User-Agent": ua,
        "Content-Type": "application/json",
        "Origin": base,
        "Referer": f"{base}/wmp/{code}",
    }

    # 1) challenge
    st, body = call(f"{base}/api/videos/{code}/embed/captcha", body={}, headers=common)
    if st != 200:
        print("challenge failed:", st, body[:200])
        return
    ch = json.loads(body)
    print("challenge: difficulty =", ch["pow_difficulty"])

    # 2) solve
    s = solve_pow(ch["pow_nonce"], ch["pow_difficulty"])
    print("pow solved: s =", s)

    # 3) verify
    st, body = call(
        f"{base}/api/videos/{code}/embed/captcha/verify",
        body={"pow_token": ch["pow_token"], "solution": str(s)},
        headers=common,
    )
    v = json.loads(body)
    if v.get("status") != "ok":
        print("verify failed:", st, body[:200])
        return
    token = v["token"]
    print("verify: token ok, expires in", v.get("expires_in"), "s")

    # 4) playback configuration
    st, body = call(
        f"{base}/api/videos/{code}/embed/playback",
        method="GET",
        headers={**common, "X-Captcha-Token": token},
    )
    if st != 200:
        print("playback failed:", st, body[:300])
        return
    data = json.loads(body)
    pb = data.get("playback") or {}
    print("playback: keys =", list(data.keys())[:10])
    print("  playback fields:", {k: (v2[:40] if isinstance(v2, str) else v2) for k, v2 in pb.items() if k != "payload"})
    payload = pb.get("payload")
    if not payload:
        print("  no encrypted payload! files:", json.dumps(data.get("files", []))[:300])
        return

    # 5) decrypt AES-GCM
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = derive_key(pb.get("version"), pb.get("key_parts", []))
    iv = b64url_decode(pb["iv"])
    ct = b64url_decode(payload)
    try:
        plain = AESGCM(key).decrypt(iv, ct, None)
        cfg = json.loads(plain.decode())
        print("\n*** فك التشفير نجح! ***")
        for src in cfg.get("sources", []):
            print("  ▶", src.get("label") or src.get("quality"), "|", src.get("mime_type"), "|", src.get("url", "")[:110])
    except Exception as e:
        print("decrypt failed:", type(e).__name__, str(e)[:200])
        print("key bytes:", len(key), "iv:", len(iv), "ct:", len(ct))


if __name__ == "__main__":
    main()
