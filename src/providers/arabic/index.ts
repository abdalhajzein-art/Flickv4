/** Arabic provider index — v2.6.48.
 *
 * The CF-walled sites (faselhd, cimanow), the purged catalog
 * (akwam), and now shahid4u are gone: shahid4u's every domain
 * answers 403 (field-verified 2026-12 — the family rotated again and
 * left nothing reachable). Every provider here resolves WITHOUT
 * WebView — arabseed/myseed, wecima serve their streams as direct
 * MP4/HLS via plain HTTP + the ArtPlayer/vids.php gateways, and
 * youtube/dailymotion are the official-source tiers for golden-age
 * drama the pirate sites don't carry.
 *
 * Resolution order (v2.6.48): arabseed → dailymotion → mycima →
 * youtube — the last tier is the wrong-content-risk tier and runs
 * only when the three before it found nothing.
 */
import type { Provider } from '../types';
import { mycimaProvider } from './mycima';
import { arabseedProvider } from './arabseed';
import { youtubeProvider } from './youtube';
import { dailymotionProvider } from './dailymotion';

export const arabicProviders: Provider[] = [
  arabseedProvider,
  mycimaProvider,
  // v2.6.36: the second official-source fallback for golden-age drama.
  // v2.6.48: tier 2 (before mycima and youtube).
  dailymotionProvider,
  // v2.6.48: tier 4 — the absolute last resort (wrong-content risk
  // quarantined behind every live source).
  youtubeProvider,
];
