/**
 * FlixQuest providers wrapped as engine providers.
 *
 * The legacy server list surfaced these as "servers" (Rive, VidLink,
 * VidSrc, CineJoy…) — in the unified engine they are just more providers
 * whose links land in the same flat, quality-sorted list as everyone
 * else's. Provider ids are prefixed `fq:` so remoteConfig can address
 * them (`{"id": "fq:rive", "enabled": false}`).
 */

import { FlixQuestService } from '@/src/services/FlixQuestService';
import type {
  ExtractorLink,
  Provider,
  ProviderSubtitleFile,
  TmdbDirectProvider,
  TmdbMeta,
} from '../types';
import { qualityFromLabel } from '../types';

let cached: TmdbDirectProvider[] | null = null;
let inflight: Promise<TmdbDirectProvider[]> | null = null;

const makeProvider = (providerId: string, name: string): TmdbDirectProvider => {
  const id = `fq:${providerId}`;
  return {
    id,
    name,
    lang: 'en',
    mainUrl: 'https://flixquest.xyz',
    priority: 5,

    async search() {
      return [];
    },
    async load() {
      return null;
    },

    async resolveTmdb(meta: TmdbMeta, onLink) {
      const sources = await FlixQuestService.listSources({
        providerId,
        tmdbId: meta.tmdbId,
        mediaType: meta.mediaType,
        season: meta.season,
        episode: meta.episode,
      });
      for (const source of sources) {
        if (!source.uri || !/^https?:\/\//i.test(source.uri)) continue;
        const quality = qualityFromLabel(source.name);
        const subtitles: ProviderSubtitleFile[] = (source.subtitles ?? [])
          .filter((s) => !!s.file)
          .map((s) => ({ label: s.label, url: s.file }));
        const link: ExtractorLink = {
          source: id,
          name: `${name}${quality ? ` · ${quality}p` : ''}`,
          url: source.uri,
          type: source.kind === 'hls' ? 'hls' : 'mp4',
          quality,
          headers: Object.keys(source.headers ?? {}).length
            ? source.headers
            : undefined,
          subtitles: subtitles.length ? subtitles : undefined,
          language: 'en',
        };
        onLink(link);
      }
    },

    async loadLinks() {
      // TMDB-direct.
    },
  };
};

/**
 * Every enabled FlixQuest provider as an engine provider. Cached for the
 * session; a failed provider-list fetch yields [] (the rest of the engine
 * still works — FlixQuest is additive, never load-bearing).
 */
export const getFlixQuestProviders = (): Promise<TmdbDirectProvider[]> => {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = FlixQuestService.listProviders()
    .then((providers) => {
      cached = providers.map((p) => makeProvider(p.id, (p.alias || p.name).trim() || p.id));
      return cached;
    })
    .catch(() => {
      return [] as TmdbDirectProvider[];
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
};

/** Test-time escape hatch. */
export const resetFlixQuestProviders = (): void => {
  cached = null;
};

export const flixquestStubProvider: Provider = {
  id: 'flixquest',
  name: 'FlixQuest',
  lang: 'en',
  mainUrl: 'https://flixquest.xyz',
  async search() {
    return [];
  },
  async load() {
    return null;
  },
  async loadLinks() {},
};
