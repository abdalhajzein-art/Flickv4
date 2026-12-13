/**
 * v3.9.1 (b) — the FULL real path (youtubeProvider.resolveTmdb) for the
 * user's two shows, with the live lane diagnostics printed. v4.0.0: the
 * mirror lane is gone (every public instance 403/dead — live-verified
 * 2026-12-14), so this script now answers the remaining question: what
 * does the TRADITIONAL tokenless lane say, per client, from this IP.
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
      console.log(`   potServer=${t.potServer} mint=${t.mint}`);
    }
    console.log(`   emitted links: ${links.length}`);
    for (const l of links) {
      console.log(`     · ${l.type} q=${l.quality} :: ${l.url.slice(0, 110)}…`);
    }
  }

  console.log('\n(done)');
}

void main();
