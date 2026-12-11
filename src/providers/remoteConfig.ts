/**
 * Remote provider configuration — translation of CloudStream's
 * `ProvidersInfoJson.overrideWithNewData` idea (GPL-3.0).
 *
 * A single JSON file (hosted on GitHub raw, like the built-in server list)
 * lets you disable a broken provider, swap its mainUrl, or reorder
 * priorities WITHOUT an app release. Local defaults apply when the remote
 * file is unreachable.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { httpJson } from './http';

/**
 * Remote provider overrides live in the repo itself (raw GitHub):
 * when a site flips domains again, editing THIS file (or providers.json on
 * a branch) fixes every installed app without a new release.
 */
export const PROVIDERS_CONFIG_URL =
  'https://raw.githubusercontent.com/abdalhajzein-art/Flickv4/main/providers.json';

const CACHE_KEY = 'flick.providers.remoteConfig.v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export interface RemoteProviderOverride {
  id: string;
  /** false disables the provider entirely (site dead, broken…). */
  enabled?: boolean;
  /** Swap the base URL (domain seized / moved). */
  mainUrl?: string;
  /** Override the built-in sort priority. */
  priority?: number;
}

interface CachedConfig {
  fetchedAt: number;
  overrides: RemoteProviderOverride[];
}

const DEFAULTS: RemoteProviderOverride[] = [
  // v2.6.41 — the WebView-bound and dead sources are GONE from the code:
  //   faselhd/cimanow (CF-walled: every resolve needed the hidden WebView
  //   solve, which stalls Watch-Party sync — dropped per the stability
  //   strategy), akwam (drama catalog purged), videasy (chain 404s),
  //   vidzee (API hosts answer 520). vidrock stays: direct JSON API.
  // v2.7.0 — the external-servers lane is BACK as tier 1 for foreign
  //   content (see src/providers/strategy.ts): every `embed:*` server
  //   below is field-verified alive (2026-12, real embed URLs probed).
  //   Kill-switch any of them from here without a release.
  { id: 'vidrock', enabled: true, priority: 9 },
  { id: 'embed:rive', enabled: true, priority: 10 },
  { id: 'embed:vidlink', enabled: true, priority: 10 },
  { id: 'embed:vidsrc', enabled: true, priority: 9, mainUrl: 'https://vidsrc.to' },
  { id: 'embed:vidfast', enabled: true, priority: 9 },
  { id: 'embed:cinejoy', enabled: true, priority: 8, mainUrl: 'https://cinejoy.pk' },
  { id: 'embed:cinesrc', enabled: true, priority: 7 },
  { id: 'embed:videasy', enabled: true, priority: 6, mainUrl: 'https://player.videasy.net' },
  { id: 'embed:screenscape', enabled: true, priority: 5 },
  // cineplay's domain is dead (connection refused on every variant,
  // field-verified 2026-12) — keep the entry so remoteConfig can flip it
  // back the moment the family rotates to a new domain.
  { id: 'embed:cineplay', enabled: false },
  { id: 'arabseed', enabled: true, mainUrl: 'https://m.myseed.tv', priority: 9 },
  // v2.6.29: wecima.tips is gone (CF-walled/dead — the family rotated
  // again); the live domain is wecima.energy, verified 2026-12 with the
  // provider's new-theme selectors.
  { id: 'mycima', enabled: true, mainUrl: 'https://wecima.energy', priority: 6 },
  // v2.6.36: the official-source fallbacks for golden-age drama.
  { id: 'youtube', enabled: true },
  { id: 'dailymotion', enabled: true },
  // v2.6.36 — OPTIONAL self-hosted PO-token server for YouTube extraction
  // (brainicism/bgutil-ytdlp-pot-provider on your own infra). Enable by
  // pointing this entry at your server, e.g.
  //   { "id": "potServer", "mainUrl": "http://192.168.1.10:4416" }
  // Without it, the on-device BotGuard minting inside the hidden WebView
  // already does the job standalone.
  // { id: 'potServer', mainUrl: '' },
];

export const loadRemoteConfig = async (): Promise<RemoteProviderOverride[]> => {
  // Try the cache first (fresh enough → no network).
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as CachedConfig;
      if (Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return cached.overrides.length ? cached.overrides : DEFAULTS;
      }
    }
  } catch {
    // fall through to remote fetch
  }

  if (!PROVIDERS_CONFIG_URL) return DEFAULTS;

  // v2.6.29: short timeout + DEFAULTS on failure. This fetch sits on the
  // engine's critical path (getActiveProviders awaits it before ANY
  // provider starts searching) — raw.githubusercontent.com being slow or
  // blocked (common on Arab ISPs) used to stall the first resolve cycle
  // for the full 20s default timeout before falling back.
  const remote = await httpJson<RemoteProviderOverride[]>(
    PROVIDERS_CONFIG_URL,
    { timeoutMs: 8_000 },
  );
  const overrides = Array.isArray(remote) && remote.length ? remote : DEFAULTS;
  try {
    await AsyncStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ fetchedAt: Date.now(), overrides } satisfies CachedConfig),
    );
  } catch {
    // Cache write failure is non-fatal.
  }
  return overrides;
};

export const applyOverrides = <T extends { id: string; priority?: number }>(
  items: T[],
  overrides: RemoteProviderOverride[],
  getMainUrl: (item: T) => string,
  setMainUrl: (item: T, url: string) => T,
): { active: T[]; disabledIds: Set<string> } => {
  const disabledIds = new Set<string>();
  const active: T[] = [];
  for (const item of items) {
    const o = overrides.find((x) => x.id === item.id);
    if (o?.enabled === false) {
      disabledIds.add(item.id);
      continue;
    }
    let next = item;
    if (o?.mainUrl) next = setMainUrl(next, o.mainUrl);
    if (typeof o?.priority === 'number') next = { ...next, priority: o.priority };
    active.push(next);
  }
  return { active, disabledIds };
};
