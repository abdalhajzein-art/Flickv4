/**
 * Shared HTTP client for the provider engine.
 *
 * Wraps `fetch` with:
 *  - a stable User-Agent (PROVIDER_UA; the solver WebView uses its own
 *    real UA — requests for cleared hosts run inside that WebView, so
 *    cf_clearance's UA binding is satisfied there automatically);
 *  - per-domain cookie jar (in-memory + AsyncStorage persistence) so
 *    Cloudflare clearances solved once keep working for every later request;
 *  - Referer / Origin headers;
 *  - timeouts via AbortController (RN fetch has none by default);
 *  - automatic Cloudflare retry: a 403/503 challenge response triggers the
 *    solver once, then replays the request through the solved WebView.
 *
 * This is the TypeScript counterpart of CloudStream's `nicehttp` + cookie
 * handling in `CloudflareKiller` (GPL-3.0).
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  dropProxySession,
  hasProxySession,
  solveCloudflare,
  webviewFetch,
} from './cloudflare';

/**
 * UA for the native scraping client. v2.6.26: bumped from Chrome/131
 * (Dec 2024 — two years stale, and stale UAs make Cloudflare-adjacent
 * bot checks harder) to a current-era mobile Chrome. The solver WebView
 * does NOT spoof this anymore: it presents the system WebView's real UA,
 * and post-solve traffic runs inside that WebView anyway.
 */
export const PROVIDER_UA =
  'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';

const DEFAULT_TIMEOUT_MS = 20_000;
const CF_STORAGE_KEY = 'flick.providers.cfCookies.v1';

/** In-memory jar: host -> cookie name/value pairs. */
const jar = new Map<string, Record<string, string>>();
/** original host -> final host after redirects (cookie lookup aid). */
const hostRedirects = new Map<string, string>();
let hydrated = false;

/** `url`'s origin, or '' for anything URL() cannot parse. */
const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

export const cookieHeaderFor = (url: string): string => {
  const host = hostOf(url);
  if (!host) return '';
  // A redirect may have moved the cookie authority to another host.
  const finalHost = hostRedirects.get(host);
  const primary = jar.get(host) ?? {};
  const secondary = finalHost ? jar.get(finalHost) ?? {} : {};
  const merged = { ...secondary, ...primary };
  if (!Object.keys(merged).length) return '';
  return Object.entries(merged)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
};

export const storeCookies = (url: string, setCookieValues: string[]): void => {
  const host = hostOf(url);
  if (!host || !setCookieValues.length) return;
  const current = jar.get(host) ?? {};
  for (const raw of setCookieValues) {
    // WebView gives us `document.cookie` strings ("k=v; k2=v2"), Set-Cookie
    // style strings ("k=v; Path=/; …"), or plain "k=v". Handle them all.
    for (const part of raw.split(/,(?=[^;]+?=)/)) {
      const [pair] = part.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      if (value === '' || /expires=thu, 01 jan 1970/i.test(part)) {
        delete current[name];
      } else {
        current[name] = value;
      }
    }
  }
  jar.set(host, current);
  void persistJar();
};

const persistJar = async () => {
  try {
    await AsyncStorage.setItem(
      CF_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(jar)),
    );
  } catch {
    // Storage full / unavailable — cookies stay in memory for this session.
  }
};

export const hydrateCookieJar = async (): Promise<void> => {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = await AsyncStorage.getItem(CF_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Record<string, string>>;
    for (const [host, cookies] of Object.entries(parsed)) {
      jar.set(host, { ...(jar.get(host) ?? {}), ...cookies });
    }
  } catch {
    // Corrupt cache — start clean.
  }
};

export const clearCookieJar = async (): Promise<void> => {
  jar.clear();
  try {
    await AsyncStorage.removeItem(CF_STORAGE_KEY);
  } catch {
    // ignore
  }
};

export interface HttpOptions {
  headers?: Record<string, string>;
  referer?: string;
  timeoutMs?: number;
  /** Body for POST; string or URLSearchParams. */
  body?: string;
  method?: 'GET' | 'POST';
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  url: string;
  text: string;
  headers: Record<string, string>;
}

const looksLikeCloudflareChallenge = (res: Response, server: string | null): boolean =>
  (res.status === 403 || res.status === 503) &&
  !!server &&
  /cloudflare/i.test(server);

/**
 * Some Arab sites answer 200 OK with a tiny JS
 * snippet that immediately `window.location.replace`s to a `?ch=1&js=…`
 * URL — an anti-bot interstitial the plain HTTP client can never follow.
 * On the device the CF WebView solver executes that JS and lands on the
 * real page, exactly like CloudStream's WebViewResolver.
 */
const looksLikeJsRedirectChallenge = (status: number, text: string): boolean =>
  status === 200 &&
  text.length < 2500 &&
  /window\.location\.(replace|href\s*=)/i.test(text) === true &&
  /\?(ch|challenge|js)=/i.test(text) === true;

/** Body text of a Cloudflare challenge page (HTML or the JSON-less 403). */
const looksLikeCloudflareChallengeText = (text: string): boolean =>
  text.includes('Just a moment') ||
  /challenge-platform|cf_chl_opt|Attention Required/i.test(text);

const rawHeadersToMap = (res: Response): Record<string, string> => {
  const map: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    map[key.toLowerCase()] = value;
  });
  return map;
};

const doFetch = async (
  url: string,
  opts: HttpOptions,
  withCookies: boolean,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      'User-Agent': PROVIDER_UA,
      Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ar,en;q=0.8',
      // v3.4.0 — `new URL(referer).origin` throws on a malformed referer
      // (a provider handing us a relative or half-built URL would abort the
      // WHOLE request inside the header build). Derive it defensively.
      ...(opts.referer
        ? {
            Referer: opts.referer,
            ...(originOf(opts.referer)
              ? { Origin: originOf(opts.referer) as string }
              : {}),
          }
        : {}),
      ...opts.headers,
    };
    if (withCookies) {
      const cookie = cookieHeaderFor(url);
      if (cookie) headers.Cookie = cookie;
    }
    return await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

/**
 * GET/POST with cookie jar + one solve-and-retry for both interstitial
 * flavours (Cloudflare 403/503 and JS-redirect 200s). All provider
 * scraping goes through here.
 *
 * Hosts whose Cloudflare challenge was already cleared by the WebView
 * solver are routed THROUGH that WebView (`webviewFetch`) — the in-page
 * fetch carries the HttpOnly `cf_clearance` cookie and Chromium's TLS
 * stack, which the native client can never reproduce. Falls back to
 * the native path whenever no proxy session / no answer arrives.
 */
export const http = async (url: string, opts: HttpOptions = {}): Promise<HttpResponse> => {
  await hydrateCookieJar();

  const proxyHost = hostOf(url);
  if (proxyHost && hasProxySession(proxyHost)) {
    const proxied = await webviewFetch(url, {
      ...(opts.method && opts.method !== 'GET' ? { method: opts.method } : {}),
      ...(opts.body ? { body: opts.body } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
      timeoutMs: Math.max(opts.timeoutMs ?? 20_000, 20_000) + 10_000,
    });
    if (proxied) {
      if (
        (proxied.status === 403 || proxied.status === 503) &&
        looksLikeCloudflareChallengeText(proxied.text)
      ) {
        // The clearance EXPIRED in the WebView — drop the session so the
        // native 403 below re-triggers a fresh solve (which re-navigates
        // that WebView through the challenge).
        dropProxySession(proxyHost);
      } else {
        const finalHost = hostOf(proxied.url || '');
        if (finalHost && proxyHost && finalHost !== proxyHost) {
          hostRedirects.set(proxyHost, finalHost);
        }
        return proxied;
      }
    }
  }

  let res = await doFetch(url, opts, true);

  // Track redirect hops so cookies live under the host that actually set
  // them (e.g. wecima.tips → wecima.energy), and replay requests still
  // find them when they start from the original URL.
  const finalHost = hostOf(res.url || '');
  const startHost = hostOf(url);
  if (finalHost && startHost && finalHost !== startHost) {
    hostRedirects.set(startHost, finalHost);
  }

  // Persist any Set-Cookie the server handed us (under the FINAL host).
  const persist = (target: Response) => {
    const headerMap = rawHeadersToMap(target);
    if (typeof headerMap['set-cookie'] === 'string') {
      storeCookies(target.url || url, [headerMap['set-cookie']]);
    }
  };
  persist(res);

  let text = await res.text();
  let headerMap = rawHeadersToMap(res);

  const isCf = looksLikeCloudflareChallenge(res, headerMap['server'] ?? null);
  const isJs = looksLikeJsRedirectChallenge(res.status, text);
  if (isCf || isJs) {
    // Solve once on the FINAL url (the WebView must clear the challenge
    // on the host that issued it), then replay.
    const solved = await solveCloudflare(res.url || url).catch(() => false);
    if (solved) {
      // The solve registered a proxy session: the WebView holds the real
      // (HttpOnly) clearance, so replay THROUGH it — a native replay
      // would just hit the 403 again. Fall back to native when no
      // session answered (JS-redirect flavour on non-CF sites, web
      // preview, etc.).
      const replayHost = hostOf(url);
      const proxied =
        replayHost && hasProxySession(replayHost)
          ? await webviewFetch(url, {
              ...(opts.method && opts.method !== 'GET' ? { method: opts.method } : {}),
              ...(opts.body ? { body: opts.body } : {}),
              ...(opts.headers ? { headers: opts.headers } : {}),
              timeoutMs: Math.max(opts.timeoutMs ?? 20_000, 20_000) + 10_000,
            }).catch(() => null)
          : null;
      if (proxied) {
        const proxiedFinal = hostOf(proxied.url || '');
        if (proxiedFinal && replayHost && proxiedFinal !== replayHost) {
          hostRedirects.set(replayHost, proxiedFinal);
        }
        return proxied;
      }
      res = await doFetch(url, opts, true);
      text = await res.text();
      headerMap = rawHeadersToMap(res);
      persist(res);
    }
  }

  return {
    status: res.status,
    ok: res.ok,
    url: res.url || url,
    text,
    headers: headerMap,
  };
};

/** GET returning parsed HTML text. */
export const httpGet = (url: string, opts: HttpOptions = {}): Promise<HttpResponse> =>
  http(url, { ...opts, method: 'GET' });

/** POST with form-encoded body (WordPress AJAX endpoints love these). */
export const httpPostForm = (
  url: string,
  form: Record<string, string>,
  opts: HttpOptions = {},
): Promise<HttpResponse> => {
  const body = Object.entries(form)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return http(url, {
    ...opts,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      ...(opts.headers ?? {}),
    },
    body,
  });
};

/** GET JSON. Returns null on any error (providers must never throw the UI away). */
export const httpJson = async <T,>(
  url: string,
  opts: HttpOptions = {},
): Promise<T | null> => {
  try {
    const res = await httpGet(url, {
      headers: { Accept: 'application/json', ...(opts.headers ?? {}) },
      ...opts,
    });
    if (!res.ok) return null;
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
};
