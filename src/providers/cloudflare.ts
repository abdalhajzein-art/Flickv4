/**
 * Cloudflare challenge solving — TypeScript translation of CloudStream's
 * `CloudflareKiller` strategy (GPL-3.0), adapted to React Native.
 *
 * v2.6.24: the WebView is no longer just a "cookie miner" — it stays
 * mounted after clearing a challenge and acts as an HTTP FETCH PROXY for
 * that host. Two hard lessons from the field drove this:
 *
 *  1. `cf_clearance` is an HttpOnly cookie — `document.cookie` in the
 *     WebView NEVER contains it, so replaying the request with the mined
 *     cookies still hit 403. The only component that can send the
 *     clearance cookie is the WebView itself, so requests for cleared
 *     hosts are executed as in-page `fetch()`es (with
 *     `credentials: 'include'`) and the HTML is posted back over the
 *     RN bridge.
 *  2. The poll script injected via `injectedJavaScript` only ran on the
 *     FIRST page load — when the challenge auto-cleared, Cloudflare
 *     RELOADS the page, and the poll died with the old document, so
 *     `cf-cleared` was never reported. The injection now uses
 *     `injectedJavaScriptBeforeContentLoaded`, which runs on EVERY
 *     navigation.
 *
 * Solve flow:
 *   1. `solveCloudflare(url)` publishes a solve request (module-level).
 *   2. `<CloudflareHost />` (app root) receives it, opens an off-screen
 *      WebView on the challenged URL with the engine's User-Agent, waits
 *      for the challenge to clear, then keeps the WebView alive as a
 *      fetch proxy for that host.
 *   3. `http.ts` routes every request to a proxied host through
 *      `webviewFetch()` — real cookies, real TLS, real JS engine.
 *
 * Single-flight: concurrent challenges on the same host share one solve.
 */

import { storeCookies } from './http';

interface SolveRequest {
  url: string;
  resolve: (ok: boolean) => void;
  startedAt: number;
}

/**
 * Solve events. `(req)` = a lane started solving; `(null, host)` = the
 * lane for `host` settled (solved or failed). The host on the settle
 * event matters: v2.6.26 fixed the parallel-lane massacre where ANY lane
 * settling made <CloudflareHost /> drop EVERY unsolved entry — including
 * OTHER lanes' WebViews that were still mid-challenge, killing their
 * solves (their promises then hung to the 45s timeout and the provider
 * died — the reported "verify dialog appears again and again, content
 * never plays" loop).
 */
type Listener = (req: SolveRequest | null, host?: string) => void;

/** A fetch request the WebView proxy should run in-page. */
export interface ProxyFetchCommand {
  kind: 'fetch';
  id: number;
  url: string;
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
}

/**
 * v2.6.36 — an EVAL command for the proxy. The YouTube PO-token engine
 * needs more than plain fetches: it must RUN JavaScript inside the
 * WebView's page (BotGuard runs against the page's real DOM/window, and
 * the innertube player call must go out over the WebView's own TLS stack
 * with its cookies). Same command/response pattern as ProxyFetchCommand.
 */
export interface ProxyEvalCommand {
  kind: 'eval';
  id: number;
  /** Host whose WebView should run it (routing key, like ProxyFetchCommand.url). */
  url: string;
  /** JS expression that evaluates to a Promise; its awaited result is
   * posted back (must be JSON-serializable). */
  code: string;
}

export type ProxyListener = (
  cmd: ProxyFetchCommand | ProxyEvalCommand | null,
) => void;

export interface WebViewFetchResponse {
  status: number;
  ok: boolean;
  url: string;
  text: string;
  headers: Record<string, string>;
}

let listener: Listener | null = null;
let proxyListener: ProxyListener | null = null;

export const setCloudflareListener = (l: Listener | null): void => {
  listener = l;
  // A solve may have been requested before the host mounted: hand the
  // listener every live lane's pending request.
  if (l) for (const lane of lanes.values()) if (lane.pending) l(lane.pending);
};

export const setCloudflareProxyListener = (l: ProxyListener | null): void => {
  proxyListener = l;
};

/** Hosts currently being solved (for UI status) — one per parallel lane. */
export const currentCloudflareHosts = (): string[] => {
  const out: string[] = [];
  for (const lane of lanes.values()) if (lane.pending) out.push(lane.host);
  return out;
};

/** Back-compat: the (single) host being solved, if any. */
export const currentCloudflareHost = (): string | null =>
  currentCloudflareHosts()[0] ?? null;

// ------------------------------------------------------------- proxy layer
/** Hosts whose challenge was cleared and whose WebView is alive. */
const proxySessions = new Set<string>();
interface PendingFetch {
  resolve: (resp: WebViewFetchResponse | null) => void;
}
const pendingFetches = new Map<number, PendingFetch>();
let fetchSeq = 0;

export const hasProxySession = (host: string): boolean =>
  proxySessions.has(host);

export const registerProxySession = (host: string): void => {
  proxySessions.add(host);
};

export const dropProxySession = (host: string): void => {
  proxySessions.delete(host);
};

/**
 * Run `url` inside the cleared host's WebView (same-origin in-page fetch
 * with cookies). Resolves `null` when no proxy session exists for the
 * host or the WebView did not answer in time — callers fall back to the
 * native fetch path.
 */
export const webviewFetch = (
  url: string,
  opts: {
    method?: 'GET' | 'POST';
    body?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<WebViewFetchResponse | null> =>
  new Promise((resolve) => {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      resolve(null);
      return;
    }
    if (!proxySessions.has(host) || !proxyListener) {
      resolve(null);
      return;
    }
    const id = ++fetchSeq;
    const timer = setTimeout(() => {
      pendingFetches.delete(id);
      resolve(null);
    }, opts.timeoutMs ?? 30_000);
    pendingFetches.set(id, {
      resolve: (resp) => {
        clearTimeout(timer);
        resolve(resp);
      },
    });
    proxyListener({
      kind: 'fetch',
      id,
      url,
      ...(opts.method && opts.method !== 'GET' ? { method: opts.method } : {}),
      ...(opts.body ? { body: opts.body } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
  });

/** The WebView answered an in-page fetch — hand the response back. */
export const reportFetchResult = (
  id: number,
  resp: WebViewFetchResponse | null,
): void => {
  const entry = pendingFetches.get(id);
  if (!entry) return;
  pendingFetches.delete(id);
  entry.resolve(resp);
};

// ---------------------------------------------------------- eval lane (v2.6.36)
interface PendingEval {
  resolve: (result: unknown | null) => void;
}
const pendingEvals = new Map<number, PendingEval>();
let evalSeq = 0;

/**
 * Run `code` (a JS expression evaluating to a Promise) inside the page
 * of `url`'s host WebView and get the awaited JSON result back.
 *
 * Unlike webviewFetch, this requires the host's WebView to already hold a
 * LOADED page (the code runs in that page's context — its globals, its
 * cookies, its origin). Callers ensure that via `ensureWebViewSession`.
 */
export const webviewEval = (
  url: string,
  code: string,
  timeoutMs = 30_000,
): Promise<unknown | null> =>
  new Promise((resolve) => {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      resolve(null);
      return;
    }
    if (!proxySessions.has(host) || !proxyListener) {
      resolve(null);
      return;
    }
    const id = ++evalSeq + 1_000_000; // avoid colliding with fetch ids
    const timer = setTimeout(() => {
      pendingEvals.delete(id);
      resolve(null);
    }, timeoutMs);
    pendingEvals.set(id, {
      resolve: (result) => {
        clearTimeout(timer);
        resolve(result);
      },
    });
    proxyListener({ kind: 'eval', id, url, code });
  });

/** The WebView answered an eval — hand the result back. */
export const reportEvalResult = (
  id: number,
  result: unknown | null,
): void => {
  const entry = pendingEvals.get(id);
  if (!entry) return;
  pendingEvals.delete(id);
  entry.resolve(result);
};

/** Every pending eval fails (e.g. the WebView went away). */
const failAllEvals = (): void => {
  for (const [, entry] of pendingEvals) entry.resolve(null);
  pendingEvals.clear();
};

/** Every pending proxied fetch fails (e.g. the WebView went away). */
const failAllFetches = (): void => {
  for (const [, entry] of pendingFetches) entry.resolve(null);
  pendingFetches.clear();
  failAllEvals();
};

// --------------------------------------------------------------- solve flow
/**
 * Ask the mounted <CloudflareHost /> to clear a challenge on `url`.
 * Resolves false if no host is mounted (web preview / Node scripts), it
 * times out, or the challenge stays unsolved — callers simply surface
 * their normal error. A solve request must NEVER settle later than its
 * timeout: a hanging promise stalls the whole provider cycle (the
 * "Searching sources… 3/9 forever" bug).
 *
 * v2.6.25: solves for DIFFERENT hosts now run in PARALLEL — one lane per
 * host. The old single `pending` + global queue serialized the engine's
 * parallel provider queries: one host's solve held others' in
 * a queue for up to 45s each (135s worst case), while the registry's
 * per-provider cap is 75s — the 2nd/3rd Arabic sites timed out before
 * their solve ever STARTED. That was the reported "Arabic works only
 * from one site" pattern: whichever CF site won the race worked, the
 * rest died as provider-timeouts. Requests to the SAME host still share
 * one solve (piggyback), and each lane's timeout only ever settles its
 * own requests.
 */
export const solveCloudflare = (url: string, timeoutMs = 45_000): Promise<boolean> =>
  new Promise((resolve) => {
    // NOTE: no "already has a proxy session → true" shortcut here. If the
    // native client still hit a challenge while a session exists, the
    // clearance has EXPIRED (or the WebView never got it) — the solve must
    // run again so the host component re-navigates that WebView and
    // refreshes the clearance. Concurrent requests to the same host
    // piggyback on that host's pending solve below anyway.
    try {
      new URL(url);
    } catch {
      resolve(false);
      return;
    }
    // No WebView host mounted (headless scripts, web preview) — nothing
    // can ever solve this. Fail fast instead of queueing for 45s.
    if (!listener) {
      resolve(false);
      return;
    }

    const host = new URL(url).host;
    const lane = laneFor(host);

    const armTimeout = () => {
      setTimeout(() => {
        // Still queued in the lane? Drop this request only.
        const idx = lane.queue.findIndex((q) => q.resolve === resolve);
        if (idx >= 0) {
          lane.queue.splice(idx, 1);
          resolve(false);
          return;
        }
        // This request is the lane's pending solve (direct or chained).
        if (lane.pending && laneServes(lane.pending, resolve)) {
          completeLane(lane, false);
          return;
        }
        resolve(false);
      }, timeoutMs);
    };

    // Same-host requests piggyback on the lane's running solve.
    if (lane.pending) {
      const original = lane.pending.resolve;
      let done = false;
      lane.pending.resolve = (ok) => {
        if (done) return;
        done = true;
        original(ok);
        resolve(ok);
      };
      armTimeout();
      return;
    }
    lane.queue.push({ url, resolve, startedAt: 0 });
    pumpLane(lane);
    armTimeout();
  });

// ------------------------------------------------------------------ lanes
/** One solve lane per host: { pending, queue } — solves for different
 *  hosts proceed concurrently, solves for the same host stay shared. */
interface SolveLane {
  host: string;
  pending: SolveRequest | null;
  queue: SolveRequest[];
}
const lanes = new Map<string, SolveLane>();

const laneFor = (host: string): SolveLane => {
  let lane = lanes.get(host);
  if (!lane) {
    lane = { host, pending: null, queue: [] };
    lanes.set(host, lane);
  }
  return lane;
};

const pumpLane = (lane: SolveLane): void => {
  if (lane.pending || !lane.queue.length) return;
  lane.pending = lane.queue.shift()!;
  lane.pending.startedAt = Date.now();
  listener?.(lane.pending);
};

/** Does the lane's pending solve (possibly via a piggyback chain) serve `resolve`? */
const laneServes = (p: NonNullable<SolveRequest>, resolve: (ok: boolean) => void): boolean => {
  if (p.resolve === resolve) return true;
  // Piggyback chains wrap the original resolver; walk one level.
  const chain = p.resolve as unknown as { chain?: (ok: boolean) => void } | ((ok: boolean) => void);
  return typeof chain === 'function' && chain === resolve;
};

const completeLane = (lane: SolveLane, ok: boolean): void => {
  const current = lane.pending;
  lane.pending = null;
  // `lane.host` tells the UI to drop ONLY this lane's unsolved entry —
  // other lanes' WebViews keep solving (see the Listener doc above).
  listener?.(null, lane.host);
  current?.resolve(ok);
  pumpLane(lane);
};

/** Called by <CloudflareHost /> when the WebView cleared the challenge. */
export const reportCloudflareSolved = (url: string, cookies: string): void => {
  storeCookies(url, [cookies]);
  // The WebView stays mounted — from now on it serves this host's HTTP.
  let host = '';
  try {
    host = new URL(url).host;
    proxySessions.add(host);
  } catch {
    /* keep going without the proxy */
  }
  const lane = host ? lanes.get(host) : undefined;
  if (lane) {
    completeLane(lane, true);
  } else {
    // No lane recorded for this host (shouldn't happen) — nothing to
    // complete; the proxy session alone is the useful outcome.
  }
};

/** Called by <CloudflareHost /> when the WebView failed / timed out. */
export const reportCloudflareFailed = (url?: string): void => {
  let host = '';
  if (url) {
    try {
      host = new URL(url).host;
      proxySessions.delete(host);
    } catch {
      /* ignore */
    }
  }
  const lane = host ? lanes.get(host) : undefined;
  if (lane) completeLane(lane, false);
  else listener?.(null);
};

/** The proxy WebView is gone (unmount) — fail pending fetches. */
export const reportProxyGone = (): void => {
  proxySessions.clear();
  failAllFetches();
};

/**
 * Heuristic: does this HTML look like an interstitial challenge?
 * (Kept as a helper for providers that want to double-check.)
 */
export const isCloudflareChallengeHtml = (html: string): boolean =>
  html.includes('Just a moment') ||
  /challenge-platform|cf_chl_opt/.test(html);
