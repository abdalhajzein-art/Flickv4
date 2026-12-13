/** English (TMDB-keyed) provider index — v2.7.0.
 *
 * The external-servers lane now lives in `../embedServers` (embed-page
 * scrapers + the user's custom servers, `embed:*`/`custom:*` ids);
 * vidrock stays as the direct-API source. videasy (chain 404s) and
 * vidzee (API hosts answer 520) remain deleted.
 */
import type { Provider } from '../types';
import { vidrockProvider } from './vidrock';

export const englishProviders: Provider[] = [vidrockProvider];
