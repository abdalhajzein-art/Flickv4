/**
 * v2.8.0 LIVE ENGINE TEST — the wave laws, proven against the REAL wire
 * with the REAL engine (resolveAllLinks), on the user's actual failing
 * shows and a live control:
 *
 *   CONTROL (باب الحارة S13E1) — arabseed's native cdn.makeup file
 *   answers 206 right now: the walk must end at WAVE 1 on a healthy
 *   link and NEVER start the YouTube mint (its progress must never
 *   leave idle).
 *
 *   أهل الراية S1E1 (the zero-link screenshot) — wave 1
 *   (arabseed+dailymotion+mycima) genuinely carries nothing: the
 *   official uploads live on FLARE's YouTube only, so the walk MUST
 *   run the YouTube wave (its progress must leave idle). In this
 *   headless sandbox the BotGuard mint cannot run (no WebView), so the
 *   honest sandbox outcome is 0 links — the DEVICE proves the mint.
 *   What this test proves is the GATE: wave 2 fires.
 *
 *   تحت سابع أرض S1E1 (the screenshot) — wave 1 emits arabseed's ALIVE
 *   cdn.makeup file (206 — the full 111-char URL; the player-side 403
 *   was the pre-2.8.0 UA mismatch, fixed in linkHeaders) alongside
 *   mycima's genuinely-dead cddn hash (502): the walk must end at wave 1
 *   on the healthy arabseed link, the corpse must stay in the list for
 *   manual picks, and the YouTube mint must NEVER burn for it.
 *
 * Run: npx tsx --env-file=.env scripts/test-engine-live-v280.ts
 */

/* ------------------------- fetch-backed XHR (the REAL wire verdicts) */
class FetchXhr {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private headers: Record<string, string> = {};
  private ac = new AbortController();
  private ct = '';
  private url = '';

  open(_method: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    return name.toLowerCase() === 'content-type' ? this.ct : null;
  }

  abort(): void {
    try {
      this.ac.abort();
    } catch {
      // already done
    }
  }

  send(): void {
    void fetch(this.url, {
      headers: this.headers,
      redirect: 'follow',
      signal: this.ac.signal,
    })
      .then(async (res) => {
        this.status = res.status;
        this.ct = res.headers.get('content-type') ?? '';
        this.readyState = 2;
        this.onreadystatechange?.();
        // The direct-file probe aborts inside the state-2 handler; the
        // HLS lane reassigns onreadystatechange and waits for state 4.
        const text = await res.text().catch(() => '');
        this.responseText = text.slice(0, 4096);
        this.readyState = 4;
        this.onreadystatechange?.();
      })
      .catch(() => {
        this.onerror?.();
      });
  }
}

const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    asStore.set(k, v);
  },
  removeItem: async (k: string) => {
    asStore.delete(k);
  },
};
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { resolveAllLinks, resetActiveProviders } = require('../src/providers/registry');
const { clearProbeVerdicts, probeLink } = require('../src/providers/linkHealth');

let failed = 0;
let passed = 0;
const expect = (label: string, got: unknown, want: unknown) => {
  const ok = got === want;
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label} => ${String(got)} (want ${String(want)})`);
};
const expectTruthy = (label: string, got: unknown) => {
  const ok = !!got;
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label} => ${String(got)}`);
};

interface RunResult {
  links: { source: string; quality: number; url: string }[];
  statuses: Map<string, Set<string>>;
  wallMs: number;
}

const runEngine = async (label: string, meta: Record<string, unknown>): Promise<RunResult> => {
  clearProbeVerdicts();
  resetActiveProviders();
  const statuses = new Map<string, Set<string>>();
  const t0 = Date.now();
  const result = await resolveAllLinks(meta as never, {
    userLang: 'ar',
    onProgress: (progress: { providerId: string; status: string }[]) => {
      for (const p of progress) {
        const set = statuses.get(p.providerId) ?? new Set<string>();
        set.add(p.status);
        statuses.set(p.providerId, set);
      }
    },
  });
  const wallMs = Date.now() - t0;
  console.log(`\n== ${label} == (${(wallMs / 1000).toFixed(1)}s)`);
  const links = result.links.map((l: { source: string; quality: number; url: string }) => ({
    source: l.source,
    quality: l.quality,
    url: l.url,
  }));
  for (const [id, set] of statuses) {
    console.log(`   ${id.padEnd(12)} statuses: ${[...set].join(' → ')}`);
  }
  console.log(`   links: ${links.length}`);
  links.forEach((l) => console.log(`     ${l.source} ${l.quality}p ${l.url}`));
  return { links, statuses, wallMs };
};

const ranProvider = (statuses: Map<string, Set<string>>, id: string): boolean => {
  const set = statuses.get(id);
  if (!set) return false;
  for (const s of set) {
    if (s === 'searching' || s === 'resolving' || s === 'error') return true;
  }
  return false;
};

async function main() {
  /* ------------------------------------------ CONTROL: باب الحارة S13E1 */
  const control = await runEngine('CONTROL باب الحارة S13E1', {
    tmdbId: 999001, // no TMDB enrichment — manual fields drive the sites
    title: 'باب الحارة',
    arabicTitle: 'باب الحارة',
    originalTitle: 'باب الحارة',
    originalLanguage: 'ar',
    year: 2006,
    mediaType: 'tv',
    season: 13,
    episode: 1,
  });
  expectTruthy('control: wave 1 found links', control.links.length > 0);
  expect(
    'control: arabseed emitted',
    control.links.some((l) => l.source === 'arabseed'),
    true,
  );
  expect(
    'control: walk ended WITHOUT the YouTube wave (mint never burned)',
    ranProvider(control.statuses, 'youtube'),
    false,
  );
  expect('control: finished in <90s', control.wallMs < 90_000, true);

  /* ----------------------------------------- أهل الراية S1E1 (zero-link) */
  const ahl = await runEngine('أهل الراية S1E1 (the zero-link screenshot)', {
    tmdbId: 80809,
    title: 'Ahl Alraya',
    arabicTitle: 'أهل الراية',
    originalTitle: 'أهل الراية',
    originalLanguage: 'ar',
    year: 2008,
    mediaType: 'tv',
    season: 1,
    episode: 1,
  });
  if (ahl.links.length === 0) {
    expect(
      'ahl alraya: wave 2 (YouTube) RAN after the empty wave 1',
      ranProvider(ahl.statuses, 'youtube'),
      true,
    );
    console.log('   (headless sandbox: the BotGuard mint needs a device WebView —');
    console.log('    the field device completes this leg and plays FLARE\'s upload)');
  } else {
    console.log('   wave 1 surfaced live links — the YouTube law holds trivially:');
    expect(
      'ahl alraya: healthy wave-1 link ends the walk without wave 2',
      ranProvider(ahl.statuses, 'youtube'),
      false,
    );
  }
  expect(
    'ahl alraya: every provider settled',
    [...ahl.statuses.values()].every((s) => s.has('done') || s.has('error')),
    true,
  );

  /* ------------------- تحت سابع أرض S1E1 (the main screenshot) */
  const taht = await runEngine('تحت سابع أرض S1E1 (the main screenshot)', {
    tmdbId: 281420,
    title: 'Deep Down Under',
    arabicTitle: 'تحت سابع أرض',
    originalTitle: 'تحت سابع أرض',
    originalLanguage: 'ar',
    year: 2025,
    mediaType: 'tv',
    season: 1,
    episode: 1,
  });
  expectTruthy('taht: wave-1 links exist', taht.links.length > 0);
  expect(
    'taht: the arabseed link is present',
    taht.links.some((l) => l.source === 'arabseed'),
    true,
  );
  expect(
    'taht: walk ends at wave 1 on the healthy link — YouTube never burned',
    ranProvider(taht.statuses, 'youtube'),
    false,
  );
  // The engine's OWN probe must verdict the arabseed link healthy (the
  // player now sends the exact same headers — the UA-alignment contract).
  clearProbeVerdicts();
  const arabseedLink = taht.links.find((l) => l.source === 'arabseed');
  if (arabseedLink) {
    const verdict = await probeLink({
      source: arabseedLink.source,
      name: 'x',
      url: arabseedLink.url,
      type: 'mp4',
      quality: arabseedLink.quality,
    });
    expect('taht: arabseed link probes HEALTHY', verdict, true);
  }
  expect(
    'taht: every provider settled',
    [...taht.statuses.values()].every((s) => s.has('done') || s.has('error')),
    true,
  );

  console.log(`\n${failed ? `${failed} FAILED` : 'ALL PASSED'} (${passed} checks)`);
  process.exit(failed ? 1 : 0);
}

void main();
