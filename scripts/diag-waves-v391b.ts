/**
 * v3.9.1 (b) — the FULL real path (youtubeProvider.resolveTmdb) for the
 * user's two shows, with the live lane diagnostics printed, plus today's
 * Invidious instance list health check. No mint exists in Node; the
 * question this answers: with the tokenless lane answering LOGIN_REQUIRED
 * from this datacenter IP, does the MIRROR lane (or any instance on
 * today's discovery list) hand back a URL whose bytes actually move.
 */
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => asStore.set(k, v),
  removeItem: async (k: string) => asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const {
  youtubeProvider,
  getYoutubeTrace,
} = require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const {
  resolveYouTubeViaMirrors,
  getMirrorDiagnostic,
} = require('../src/providers/arabic/ytMirrors') as typeof import('../src/providers/arabic/ytMirrors');

const SHOWS: Array<{ show: string; season: number; episode: number; year: number }> = [
  { show: 'أهل الراية', season: 1, episode: 1, year: 2008 },
  { show: 'ورود في تربة مالحة', season: 1, episode: 1, year: 2002 },
];

async function main(): Promise<void> {
  for (const s of SHOWS) {
    console.log(`\n■■■ ${s.show} S${s.season}E${s.episode} — resolveTmdb (REAL) ■■■`);
    const links: Array<{ source: string; name: string; url: string; type: string; quality: number }> = [];
    try {
      await youtubeProvider.resolveTmdb(
        {
          tmdbId: 1,
          title: s.show,
          year: s.year,
          mediaType: 'tv',
          season: s.season,
          episode: s.episode,
        } as never,
        (link) => links.push(link as never),
      );
    } catch (e) {
      console.log(`   resolveTmdb threw: ${e instanceof Error ? e.message : e}`);
    }
    const t = getYoutubeTrace();
    if (t) {
      console.log(`   names=${t.names.join('|')}`);
      console.log(`   queries=${t.queries.length} results=${t.results} matched=${t.matched}`);
      console.log(`   extractTried=${t.extractTried} extractOk=${t.extractOk}`);
      console.log(`   tokenless=${t.tokenless}`);
      console.log(`   mirror=${t.mirror} potServer=${t.potServer} mint=${t.mint}`);
    }
    console.log(`   emitted links: ${links.length}`);
    for (const l of links) {
      console.log(`     · ${l.type} q=${l.quality} :: ${l.url.slice(0, 110)}…`);
    }
  }

  // ── today's Invidious health: which instances actually serve? ──
  console.log('\n■■■ direct mirror attempts for known ids ■■■');
  for (const id of ['mdvsxRsXvFY', 'pCUJqqLxDzQ']) {
    const m = await resolveYouTubeViaMirrors(id, 10_000).catch(() => null);
    console.log(`   ${id} → ${m ? `${m.type} q=${m.quality} :: ${m.url.slice(0, 90)}…` : `NULL (${getMirrorDiagnostic()})`}`);
    if (m) {
      try {
        const res = await fetch(m.url, {
          headers: { Range: 'bytes=0-2047' },
          redirect: 'follow',
          signal: AbortSignal.timeout(15_000),
        });
        console.log(
          `     playback: HTTP ${res.status} ${res.headers.get('content-type') ?? ''}`,
        );
      } catch (e) {
        console.log(`     playback: threw ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  console.log('\n(done)');
}

void main();
