/**
 * Test-only helpers for the regression suite (v2.8.0): a Provider factory
 * with an injectable search(), so the engine's real scoring/gating logic
 * runs against scripted responses without any network.
 */
import type {
  Provider,
  ProviderSearchResult,
  ProviderKind,
} from '../../src/providers/types';

export const providerForTest = (
  id: string,
  kind: ProviderKind | undefined,
  lang: 'ar' | 'en',
  searchImpl?: (q: string) => Promise<ProviderSearchResult[]>,
): Provider => ({
  id,
  name: id,
  lang,
  kind,
  mainUrl: 'https://test.example',
  async search(q) {
    return searchImpl ? searchImpl(q) : [];
  },
  async load() {
    return null;
  },
  async loadLinks() {},
});
