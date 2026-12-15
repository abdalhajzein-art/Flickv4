/**
 * v4.5.3 — the updater's plan-B lane, deliberately free of every
 * react-native/expo import so the offline regression suite can
 * exercise it under plain Node with an injected `fetch`.
 *
 * WHY THIS EXISTS: the primary lane is an UNAUTHENTICATED call to
 * api.github.com (/repos/:o/:r/releases/latest) — a 60-requests-per-hour
 * per-IP budget that carrier CGNAT shares across whole neighborhoods.
 * The field report behind v4.5.3: the app hit that limit exactly while
 * the user was hammering "Check again" waiting for a release, the fetch
 * returned 403, and `checkForUpdates()` answered with `EMPTY_INFO()` —
 * which rendered "You're up to date / Version 4.5.1 is the latest /
 * No release notes available" while a real release with three APKs sat
 * published on GitHub. A failed check must NEVER masquerade as
 * "up to date".
 *
 * Plan B reads the same truth the release workflow itself gates on —
 * the one-line tracked version.txt (plus CHANGELOG.md for notes) —
 * straight from raw.githubusercontent.com: a separate CDN-backed
 * service with its own generous rate budget, no authentication, and
 * no per-IP API quota. APK URLs are synthesized from the CI's
 * deterministic asset naming (Flick-<ver>-<abi>.apk under
 * releases/download/v<ver>/) because that lane never sees the release
 * object or its asset list.
 */

/** Minimal structural types so this module never depends on DOM/RN lib
 *  declarations beyond the `RequestInit`/`Response` shapes tsconfig's
 *  `lib` already provides. */
export interface FetchLikeResponse {
  ok: boolean;
  text: () => Promise<string>;
}
export type FetchLike = (
  url: string,
  init?: RequestInit,
) => Promise<FetchLikeResponse>;

const escapeRegExp = (raw: string): string =>
  raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Turn `1.2.3` (or `v1.2.3`) into a comparable integer:
 * `MAJOR * 1_000_000 + MINOR * 1_000 + PATCH`. Pre-release suffixes are
 * ignored so a `-beta` tag equals its stable counterpart — same
 * semantics the updater lane always used.
 */
export const parseVersion = (version: string): number => {
  const clean = version.replace(/^v/, '').split('-')[0];
  const parts = clean.split('.').map((p) => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2];
};

/** Returns 1 if a > b, -1 if a < b, 0 if equal. */
export const compareVersions = (a: string, b: string): number => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (pa > pb) return 1;
  if (pa < pb) return -1;
  return 0;
};

/**
 * Parses the tracked `version.txt` body: `4.5.3\n` → `4.5.3`. Tolerates
 * surrounding whitespace and a leading `v`; anything that isn't a bare
 * x.y.z (1–3 numeric groups) is rejected with `null` — a CI gate, not a
 * version, must never reach the update prompt.
 */
export const parseVersionTxt = (raw: string): string | null => {
  const clean = raw.trim().replace(/^v/, '');
  return /^\d+(\.\d+){0,2}$/.test(clean) ? clean : null;
};

/**
 * Extracts the `## <version>` section of a CHANGELOG.md body (up to the
 * next `## ` heading), mirroring the release workflow's awk extraction
 * (`^## <ver>` followed by end-of-line, space, em-dash or hyphen) so
 * the fallback lane shows the same notes the release page does.
 * Returns `''` when the section is absent — callers own the "no notes"
 * fallback. The prefix trap matters: version `4.5` must NOT match a
 * `## 4.5.3` heading, which is exactly why the separator class is
 * anchored after the escaped version.
 */
export const extractChangelogSection = (
  md: string,
  version: string,
): string => {
  const headingRe = new RegExp(
    `^## ${escapeRegExp(version)}([ \u2014-]|$)`,
  );
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (inSection) break; // the next section begins — stop collecting
      inSection = headingRe.test(line);
      continue;
    }
    if (inSection) out.push(line);
  }
  return out.join('\n').trim();
};

/** The per-ABI APKs the release workflow always uploads, in preference
 *  order. Kept in sync with .github/workflows/build.yml's "Rename APKs"
 *  step — the GitHub API normally lists these assets, but this lane
 *  never talks to the API. */
const SHIPPED_APKS = ['arm64-v8a', 'armeabi-v7a'] as const;

/**
 * Synthesizes the release APK download URL for this device from the
 * deterministic CI naming scheme. The first device ABI that maps to a
 * shipped APK wins (arm64 phones get the half-size arm64 build); any
 * other ABI list (x86 emulators, empty, generic families only) falls
 * back to the universal APK.
 */
export const synthApkUrl = (
  owner: string,
  repo: string,
  version: string,
  abis: string[],
): string => {
  const base = `https://github.com/${owner}/${repo}/releases/download/v${version}`;
  const abi = abis
    .map((a) => String(a).trim().toLowerCase())
    .find((a) => (SHIPPED_APKS as readonly string[]).includes(a));
  if (abi) return `${base}/Flick-${version}-${abi}.apk`;
  return `${base}/Flick-${version}-universal.apk`;
};

/** The release web page for a version, synthesizable without the API. */
export const releaseTagUrl = (
  owner: string,
  repo: string,
  version: string,
): string => `https://github.com/${owner}/${repo}/releases/tag/v${version}`;

export interface RawFallbackResult {
  /** Bare x.y.z parsed from the tracked version.txt. */
  version: string;
  /** The `## <version>` CHANGELOG section ('' when unavailable). */
  notes: string;
}

/**
 * Resolves the latest released version WITHOUT the GitHub API:
 * `version.txt` from the `main` branch over the raw CDN. Notes are
 * best-effort — a CHANGELOG fetch failure never fails the lane, the
 * version alone drives the update decision.
 *
 * Every URL carries a `?t=<now>` cache-buster: raw.githubusercontent
 * sits behind a ~5-minute Fastly cache and field ISP proxies cache
 * harder; a check that runs a handful of times a day always deserves
 * the origin's answer.
 *
 * Returns `null` when the lane cannot produce a trustworthy version —
 * callers must surface that as a FAILED check, never as "up to date".
 */
export const resolveLatestFromRaw = async (
  owner: string,
  repo: string,
  fetchFn: FetchLike = fetch,
): Promise<RawFallbackResult | null> => {
  const bust = Date.now();
  const rawBase = `https://raw.githubusercontent.com/${owner}/${repo}/main`;
  try {
    const versionRes = await fetchFn(`${rawBase}/version.txt?t=${bust}`);
    if (!versionRes.ok) return null;
    const version = parseVersionTxt(await versionRes.text());
    if (!version) return null;

    let notes = '';
    try {
      const changelogRes = await fetchFn(`${rawBase}/CHANGELOG.md?t=${bust}`);
      if (changelogRes.ok) {
        notes = extractChangelogSection(await changelogRes.text(), version);
      }
    } catch {
      // Notes are decoration; the version is the verdict.
    }
    return { version, notes };
  } catch {
    return null;
  }
};
