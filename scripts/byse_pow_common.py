"""Shared Byse helpers (extracted from byse-pow-experiment.py)."""
import base64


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

