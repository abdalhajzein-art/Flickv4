/**
 * v4.5.3 OFFLINE REGRESSION — the updater that stopped lying.
 *
 * The field report: v4.5.2 was published on GitHub (three APKs, full
 * notes, green CI), yet the app's update dialog said "You're up to
 * date / Version 4.5.1 is the latest / No release notes available".
 *
 * Root cause: the unauthenticated GitHub API call (60 req/hour per IP —
 * a budget carrier CGNAT shares across whole neighborhoods) failed
 * with 403, and `checkForUpdates()` answered that FAILURE with
 * `EMPTY_INFO()` — latestVersion = the app's OWN version, notes = ''.
 * The modal then parroted it all back as a fake "up to date".
 *
 * This suite pins the three-part fix:
 *   1. The RN-free `updateFallback` lane (raw.githubusercontent.com
 *      version.txt + CHANGELOG + synthesized APK URLs) — exercised
 *      here under plain Node with an injected fetch, no shims.
 *   2. `checkForUpdates()` wiring: API lane → raw lane → only then an
 *      honest `checkFailed: true`, plus a 15s fetch abort budget.
 *   3. The modal renders a failed check as an error ("تعذّر التحقّق"),
 *      never as "up to date", and the up-to-date line shows what
 *      GitHub actually reported, not the installed version echoed.
 *
 * Run: npm test
 */

import {
  parseVersionTxt,
  extractChangelogSection,
  synthApkUrl,
  releaseTagUrl,
  resolveLatestFromRaw,
  compareVersions,
} from '../src/services/updateFallback';

const fs = require('fs');
const path = require('path');

let failures = 0;
let checks = 0;
const ok = (label: string, cond: unknown): void => {
  checks += 1;
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures += 1;
    console.log(`  ✗ ${label}`);
  }
};

const read = (rel: string): string =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// ─────────────────────────── version.txt parsing ────────────────────────

ok(
  'parseVersionTxt: "4.5.3\\n" → "4.5.3"',
  parseVersionTxt('4.5.3\n') === '4.5.3',
);
ok(
  'parseVersionTxt: tolerates whitespace and a leading v',
  parseVersionTxt('  v4.5.2  ') === '4.5.2',
);
ok(
  'parseVersionTxt: two-group "4.5" is a valid bare version',
  parseVersionTxt('4.5') === '4.5',
);
ok('parseVersionTxt: empty body → null', parseVersionTxt('') === null);
ok(
  'parseVersionTxt: prose/garbage → null (a CI gate must never pass)',
  parseVersionTxt('no version here\n') === null,
);
ok(
  'parseVersionTxt: suffixed "4.5.3-beta" rejected (bare only)',
  parseVersionTxt('4.5.3-beta\n') === null,
);

// ──────────────────────── CHANGELOG extraction ──────────────────────────

const sampleMd = [
  '# Changelog',
  '',
  '## 4.5.3',
  '',
  '*2026-12-15*',
  '',
  'The updater stopped lying.',
  '',
  '## 4.5.2',
  '',
  'PiP exit + Continue-Watching identity.',
  '',
  '## 4.5.1',
  '',
  'Picker crash + trending + overlap.',
].join('\n');

ok(
  'extractChangelogSection: returns the section body, not the heading',
  extractChangelogSection(sampleMd, '4.5.3') ===
    '*2026-12-15*\n\nThe updater stopped lying.',
);
ok(
  'extractChangelogSection: stops at the next ## section',
  !extractChangelogSection(sampleMd, '4.5.3').includes('PiP'),
);
ok(
  'extractChangelogSection: heading with an em-dash suffix still matches',
  extractChangelogSection(
    '## 4.5.2 — إصلاحات الميدان\n\nbody text\n\n## 4.5.1\n\nold\n',
    '4.5.2',
  ) === 'body text',
);
ok(
  'extractChangelogSection: hyphen suffix matches (workflow awk parity)',
  extractChangelogSection('## 4.5.2 - x\n\nA\n', '4.5.2') === 'A',
);
ok(
  'extractChangelogSection: PREFIX TRAP — version "4.5" must not match "## 4.5.3"',
  extractChangelogSection(sampleMd, '4.5') === '',
);
ok(
  'extractChangelogSection: missing version → ""',
  extractChangelogSection(sampleMd, '9.9.9') === '',
);
ok(
  'extractChangelogSection: the REAL CHANGELOG has a 4.5.3 section with content',
  extractChangelogSection(read('CHANGELOG.md'), '4.5.3').length > 40,
);

// ───────────────────── synthesized APK URLs (no API lane) ───────────────

const O = 'abdalhajzein-art';
const R = 'Flickv4';

ok(
  'synthApkUrl: arm64 device gets the half-size arm64 APK',
  synthApkUrl(O, R, '4.5.3', ['arm64-v8a', 'armeabi-v7a', 'armeabi']) ===
    `https://github.com/${O}/${R}/releases/download/v4.5.3/Flick-4.5.3-arm64-v8a.apk`,
);
ok(
  'synthApkUrl: 32-bit device gets the v7 APK',
  synthApkUrl(O, R, '4.5.3', ['armeabi-v7a', 'armeabi']) ===
    `https://github.com/${O}/${R}/releases/download/v4.5.3/Flick-4.5.3-armeabi-v7a.apk`,
);
ok(
  'synthApkUrl: generic families only (arm/arm64, no v8a token) → universal',
  synthApkUrl(O, R, '4.5.3', ['arm64', 'arm']) ===
    `https://github.com/${O}/${R}/releases/download/v4.5.3/Flick-4.5.3-universal.apk`,
);
ok(
  'synthApkUrl: empty ABI list → universal',
  synthApkUrl(O, R, '4.5.3', []) ===
    `https://github.com/${O}/${R}/releases/download/v4.5.3/Flick-4.5.3-universal.apk`,
);
ok(
  'releaseTagUrl: synthesizes the release web page',
  releaseTagUrl(O, R, '4.5.3') ===
    `https://github.com/${O}/${R}/releases/tag/v4.5.3`,
);

// ────────────────── resolveLatestFromRaw with injected fetch ────────────

const res = (body: string, okStatus = true) => ({
  ok: okStatus,
  text: async () => body,
});

const fetchOk = (versionBody: string, mdBody: string) => (url: string) =>
  Promise.resolve(
    url.startsWith('https://raw.githubusercontent.com/') &&
      url.includes('/version.txt')
      ? res(versionBody)
      : url.includes('/CHANGELOG.md')
        ? res(mdBody)
        : res('', false),
  );

const versionTxtUrlSeen: string[] = [];
const recordingFetch = async (url: string) => {
  versionTxtUrlSeen.push(url);
  return fetchOk('4.5.3\n', sampleMd)(url);
};

void (async () => {
  ok(
    'resolveLatestFromRaw: version + changelog → both resolve',
    JSON.stringify(
      await resolveLatestFromRaw(O, R, recordingFetch as never),
    ) ===
      JSON.stringify({
        version: '4.5.3',
        notes: '*2026-12-15*\n\nThe updater stopped lying.',
      }),
  );
  ok(
    'resolveLatestFromRaw: raw URL is cache-busted (?t=)',
    versionTxtUrlSeen[0].includes('version.txt?t='),
  );
  ok(
    'resolveLatestFromRaw: notes are best-effort — a changelog 404 keeps the version',
    (await resolveLatestFromRaw(O, R, (url: string) =>
      url.includes('/version.txt')
        ? Promise.resolve(res('4.5.3\n'))
        : Promise.resolve(res('404', false)),
    ))?.version === '4.5.3',
  );
  ok(
    'resolveLatestFromRaw: a changelog fetch THROW keeps the version',
    (await resolveLatestFromRaw(O, R, (url: string) =>
      url.includes('/version.txt')
        ? Promise.resolve(res('4.5.3\n'))
        : Promise.reject(new Error('boom')),
    ))?.version === '4.5.3',
  );
  ok(
    'resolveLatestFromRaw: version.txt 404 → null (lane failed)',
    (await resolveLatestFromRaw(O, R, () =>
      Promise.resolve(res('404', false)),
    )) === null,
  );
  ok(
    'resolveLatestFromRaw: version.txt garbage body → null',
    (await resolveLatestFromRaw(O, R, () =>
      Promise.resolve(res('trigger: deploy')),
    )) === null,
  );
  ok(
    'resolveLatestFromRaw: network throw → null',
    (await resolveLatestFromRaw(O, R, () =>
      Promise.reject(new Error('rate limited 403')),
    )) === null,
  );

  // ─────────────────────── semver comparator parity ──────────────────────

  ok(
    'compareVersions: 4.5.2 > 4.5.1',
    compareVersions('4.5.2', '4.5.1') > 0,
  );
  ok(
    'compareVersions: 4.5.1 < 4.5.2',
    compareVersions('4.5.1', '4.5.2') < 0,
  );
  ok(
    'compareVersions: NUMERIC not lexicographic — 4.10.0 > 4.9.9',
    compareVersions('4.10.0', '4.9.9') > 0,
  );
  ok(
    'compareVersions: equal → 0; v-prefix and -beta are tolerated',
    compareVersions('v4.5.3-beta', '4.5.3') === 0,
  );

  // ─────────────────────── service + UI wiring ───────────────────────────

  const svc = read('src/services/UpdateService.ts');
  ok(
    'service: UpdateInfo carries the explicit checkFailed flag',
    svc.includes('checkFailed: boolean;'),
  );
  ok(
    'service: API failure falls back to the raw CDN lane before failing',
    svc.includes('resolveLatestFromRaw(') &&
      svc.includes("from '@/src/services/updateFallback'"),
  );
  ok(
    'service: BOTH lanes failing → checkFailed: true (never a fake up-to-date)',
    svc.includes('return { ...EMPTY_INFO(), checkFailed: true };'),
  );
  ok(
    'service: success paths stamp checkFailed: false',
    svc.includes('checkFailed: false,'),
  );
  ok(
    'service: every lane fetch has a 15s abort budget (no wedged splash)',
    svc.includes('FETCH_TIMEOUT_MS = 15_000') &&
      svc.includes('fetchWithTimeout(url'),
  );
  ok(
    'service: synthesizes the release page + per-ABI APK on the raw lane',
    svc.includes('releaseTagUrl(') && svc.includes('synthApkUrl('),
  );
  ok(
    'service: compareVersions re-exported from the RN-free module (compat)',
    svc.includes(
      "export { compareVersions } from '@/src/services/updateFallback';",
    ),
  );

  const modal = read('src/components/UpdateModal.tsx');
  ok(
    'modal: a checkFailed result renders the ERROR state, not up-to-date',
    modal.includes('result.checkFailed') && modal.includes("setState('error')"),
  );
  ok(
    'modal: the failed-check branch clears info so the primary button retries the check',
    modal.includes('setErrorTitle') &&
      /setInfo\(null\);[\s\S]*?setState\('error'\)/.test(modal),
  );
  ok(
    'modal: up-to-date line shows the REPORTED latest version, never the installed one parroted back',
    /info\?\.latestVersion \?\? info\?\.currentVersion/.test(modal) &&
      !/info\?\.currentVersion \?\? info\?\.latestVersion/.test(modal),
  );
  ok(
    'modal: initialUpdateInfo with checkFailed is not trusted as up-to-date',
    modal.includes('!initialUpdateInfo.checkFailed'),
  );

  const i18n = read('src/i18n/index.tsx');
  ok(
    'i18n: dedicated failed-check title + body exist (ar + en)',
    i18n.includes("'upd.checkFailed'") &&
      i18n.includes("'upd.checkFailedBody'") &&
      i18n.includes('تعذّر التحقّق من التحديث'),
  );

  // v4.6.0: the pin was 4.5.3 (a one-release hardcode that broke with
  // every bump). The general same-push rule: version.txt must match the
  // NEWEST CHANGELOG heading — the release workflow builds exactly that
  // number, so a drift means a release gated on the wrong version.
  const newestChangelog = /^##\s+(\d+\.\d+\.\d+)\s*$/m.exec(read('CHANGELOG.md'))?.[1];
  ok(
    'version.txt matches the newest CHANGELOG version (release gating: same-push rule)',
    !!newestChangelog && parseVersionTxt(read('version.txt')) === newestChangelog,
  );
  ok(
    'this suite is in the npm test chain',
    read('package.json').includes('test-updater-v453.ts'),
  );

  // ─────────────────────────────────────────────────────────────────────
  console.log(
    `\n${checks - failures}/${checks} checks passed` +
      (failures ? ` — ${failures} FAILING` : ''),
  );
  if (failures) process.exit(1);
})();
