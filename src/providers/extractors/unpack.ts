/**
 * Shared `p,a,c,k,e,d` eval-packer utilities (the Dean Edwards packer used
 * by MixDrop, 1vid, VidSpeed, VidHide and most JWPlayer-flavoured embeds).
 *
 * React Native has no `eval`, so the packer preamble is inverted
 * algorithmically: every base-`a` token in the packed template is replaced
 * by its dictionary entry — exactly what `eval(function(p,a,c,k,e,d){…})`
 * does — and the decoded script is returned for ordinary regex parsing.
 */

export interface PackedScript {
  /** The decoded JavaScript (what eval would have executed). */
  decoded: string;
}

const DIGIT_VALUE = (ch: string): number => {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48; // 0-9
  if (code >= 97 && code <= 122) return code - 87; // a-z → 10..35
  return -1;
};

/** Unpack one packed template (no eval). */
export const unpackPacked = (p: string, a: number, k: string[]): string => {
  if (a < 2 || a > 36) return p;
  return p.replace(/\b\w+\b/g, (word) => {
    let value = 0;
    let valid = word.length > 0;
    for (const ch of word) {
      const d = DIGIT_VALUE(ch);
      if (d < 0 || d >= a) {
        valid = false;
        break;
      }
      value = value * a + d;
    }
    if (!valid) return word;
    const repl = k[value];
    return repl !== undefined && repl !== '' ? repl : word;
  });
};

/**
 * Every packed `eval(function(p,a,c,k,e,d){…}('…',A,C,'…'.split('|'),…))`
 * found in a page, decoded. MixDrop hides `MDCore.wurl`, the jw-family
 * hosts hide `sources:[{file:"…"}]` — both fall out of the same unpacker.
 */
export const unpackAllPacked = (pageText: string): PackedScript[] => {
  const out: PackedScript[] = [];
  const re =
    /\}\('((?:[^'\\]|\\.)*)',\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pageText)) !== null) {
    try {
      const decoded = unpackPacked(
        m[1],
        Number(m[2]),
        m[4].split('|'),
      );
      if (decoded) out.push({ decoded });
    } catch {
      // Malformed packer — skip it.
    }
  }
  return out;
};
