/**
 * v3.1.1 — the NEGATIVE-SEARCH SESSION CACHE.
 *
 * The ليل-then-everything-died field pattern: browsing a golden-age show
 * the Arab sites do not carry, then flipping through its episodes, re-fires
 * the SAME site searches (queriesFor is episode-independent for the site
 * lane — "رجال تحت الطربوش", not "…الحلقة 1") once per episode switch.
 * Thirty flips = thirty identical myseed/wecima search hits in minutes —
 * exactly the burst that makes a WordPress+Cloudflare site arm its bot
 * challenge on the user's IP, after which عرب سيد fails for EVERY show,
 * including the ones it carries (the reported "اشتغل شوية وبعدها بطل
 * ينجح").
 *
 * The law: a provider that searched a query, reached the wire, and
 * genuinely answered ZERO results does not re-search that same query for
 * NEG_TTL_MS. Only definitive empties are cached — a thrown/failed search
 * (network, challenge, timeout) must retry, because its "empty" is a lie.
 * Positive results are never cached: links and site pages are live
 * things. Session-scoped, capped, test-resettable.
 */

const NEG_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 300;

const negatives = new Map<string, number>(); // key -> expires-at (ms)

const key = (providerId: string, query: string): string =>
  `${providerId}|${query}`;

/** True when this provider+query was PROVEN empty recently. */
export const emptySearchRecently = (providerId: string, query: string): boolean => {
  const k = key(providerId, query);
  const expiry = negatives.get(k);
  if (expiry == null) return false;
  if (Date.now() > expiry) {
    negatives.delete(k);
    return false;
  }
  return true;
};

/** Remember a definitive zero-result search for the TTL window. */
export const rememberEmptySearch = (providerId: string, query: string): void => {
  if (negatives.size >= MAX_ENTRIES) {
    // Drop the soonest-expiring entry — cheap LRU-by-expiry.
    let soonest: string | null = null;
    let soonestAt = Infinity;
    for (const [k, at] of negatives) {
      if (at < soonestAt) {
        soonestAt = at;
        soonest = k;
      }
    }
    if (soonest) negatives.delete(soonest);
  }
  negatives.set(key(providerId, query), Date.now() + NEG_TTL_MS);
};

/** Test-only escape hatch. */
export const resetSearchCache = (): void => {
  negatives.clear();
};
