/**
 * Headless WebView cluster that clears Cloudflare challenges for the
 * provider engine — and then each cleared host KEEPS its WebView as an
 * HTTP fetch proxy. Mount ONCE at the app root (next to
 * DownloadResolverHost).
 *
 * Why a persistent per-host WebView? Two hard lessons from the field:
 *
 *  1. `cf_clearance` is HttpOnly — `document.cookie` never contains it,
 *     so replaying the request with mined cookies still hit 403. The only
 *     component that can ever SEND that cookie is the WebView itself, so
 *     every later request to a cleared host runs as an in-page
 *     `fetch(url, {credentials:'include'})` and the HTML comes back over
 *     the bridge (see `webviewFetch` in cloudflare.ts).
 *  2. The poll used to be injected with `injectedJavaScript`, which runs
 *     ONCE per WebView — when Cloudflare auto-cleared the challenge it
 *     reloaded the page, the poll died with the old document, and
 *     `cf-cleared` was never reported. The script now rides
 *     `injectedJavaScriptBeforeContentLoaded`, which re-runs on EVERY
 *     navigation.
 *
 * Multiple challenged hosts stay alive simultaneously (the engine queries
 * all Arabic sites in parallel) — one hidden WebView per cleared host,
 * capped, LRU-evicted.
 *
 * v2.6.28 — FULLY HEADLESS, replicating CloudStream's `CloudflareKiller`
 * (app/src/main/java/com/lagradost/cloudstream3/network/CloudflareKiller.kt
 * in the reference repo): that interceptor spins a programmatic WebView
 * OUTSIDE the view hierarchy — the challenge is solved with NO visible
 * UI anywhere, and if it does not clear the request simply fails with a
 * debug warning; the provider is skipped, nothing is ever shown to the
 * user. Every reveal variant we shipped (v2.6.24 fullscreen modal,
 * v2.6.26 non-blocking card, v2.6.27 collapsed banner) still RENDERED
 * INSIDE THE PLAYER — reported as a forbidden "WebView in the player",
 * never solved the interactive challenge on the field device, and
 * overlaid the controls during watch parties. So the reveal system is
 * GONE: this component renders a 1×1, fully transparent, touch-through
 * View at the app ROOT (never inside any screen), challenges solve
 * invisibly, failed solves fail silently, and a challenged provider is
 * simply skipped while the rest of the engine serves the content. The
 * CookieManager-first short-circuit CloudStream does before solving is
 * covered by http.ts routing already-solved hosts through the in-page
 * proxy (cookies ride along on every fetch).
 *
 * v2.6.25: the module-level solve registry runs one lane PER HOST in
 * PARALLEL (the old single-flight queue serialized one provider behind another
 * behind shahid4u — the engine's parallel Arabic queries died as
 * provider-timeouts before their solve ever started).
 *
 * v2.6.26: settle events carry the settling HOST so only that lane's
 * entry is dropped, and the solver WebView presents the system
 * WebView's real User-Agent instead of a spoofed, aging Chrome version.
 */

import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import {
  dropProxySession,
  reportCloudflareFailed,
  reportCloudflareSolved,
  reportEvalResult,
  reportFetchResult,
  reportProxyGone,
  setCloudflareListener,
  setCloudflareProxyListener,
  type ProxyEvalCommand,
  type ProxyFetchCommand,
  type WebViewFetchResponse,
} from '@/src/providers/cloudflare';

interface SessionEntry {
  host: string;
  /** Page the WebView is parked on (the solved URL). */
  url: string;
  /** false while the challenge is still clearing. */
  solved: boolean;
  lastUsed: number;
}

/** Max simultaneously-live proxy WebViews (4 CF Arabic sites + embeds). */
const MAX_SESSIONS = 6;

/**
 * Injected BEFORE every page load (`injectedJavaScriptBeforeContentLoaded`
 * re-runs on each navigation). Installs:
 *  - the challenge poll (posts cf-cleared / cf-timeout),
 *  - `window.__flickFetch(req)` — the in-page HTTP proxy used after
 *    clearing: same-origin fetch with credentials → HttpOnly cookies ride
 *    along, which is the ONLY way RN code can ever send cf_clearance.
 */
const BOOT_JS = `
  (function () {
    function post(msg) {
      try { window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {}
    }
    window.__flickFetch = function (req) {
      try {
        var banned = { referer: 1, 'user-agent': 1, origin: 1, cookie: 1, host: 1, 'accept-encoding': 1 };
        var headers = {};
        Object.keys(req.headers || {}).forEach(function (k) {
          if (!banned[k.toLowerCase()]) headers[k] = req.headers[k];
        });
        fetch(req.url, {
          method: req.method || 'GET',
          headers: headers,
          body: req.body || undefined,
          credentials: 'include',
          redirect: 'follow'
        }).then(function (r) {
          return r.text().then(function (t) {
            var h = {};
            try { r.headers.forEach(function (v, k) { h[k] = v; }); } catch (e) {}
            post({ type: 'fetch-resp', id: req.id, resp: { status: r.status, ok: r.ok, url: r.url, text: t, headers: h } });
          });
        }).catch(function () {
          post({ type: 'fetch-resp', id: req.id, resp: null });
        });
      } catch (e) {
        post({ type: 'fetch-resp', id: req.id, resp: null });
      }
    };
    // v2.6.36 — run an async JS snippet in THIS page's context and post
    // the awaited result. The YouTube PO-token engine uses it to execute
    // the BotGuard attestation flow against the page's own environment
    // (real DOM, real cookies, same-origin fetch, the page's TLS stack).
    window.__flickEval = function (req) {
      Promise.resolve()
        .then(function () { return eval(req.code); })
        .then(function (result) {
          post({ type: 'eval-resp', id: req.id, ok: true, result: result === undefined ? null : result });
        })
        .catch(function (e) {
          post({ type: 'eval-resp', id: req.id, ok: false, error: String(e && e.message || e) });
        });
    };
    var challenged = function (t) {
      return /just a moment|attention required|cloudflare/i.test(t) || !!window._cf_chl_opt;
    };
    var cleared = function () {
      // v2.6.29: an EMPTY document is NOT a clearance. This script runs
      // via injectedJavaScriptBeforeContentLoaded — at injection time the
      // challenge page hasn't parsed yet, document.title is '' and
      // _cf_chl_opt is still undefined, so the old check reported
      // cf-cleared BEFORE the challenge even rendered. The engine then
      // replayed through a WebView with no clearance, burned a failed
      // round-trip, and re-solved in a loop. Wait for the document to
      // actually parse (the interval keeps polling), THEN judge by the
      // title/flags.
      if (document.readyState === 'loading') return false;
      return !challenged(document.title || '');
    };
    if (cleared()) {
      post({ type: 'cf-cleared', cookies: document.cookie });
      return;
    }
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (cleared()) {
        clearInterval(timer);
        post({ type: 'cf-cleared', cookies: document.cookie });
      } else if (tries > 90) {
        clearInterval(timer);
        post({ type: 'cf-timeout' });
      }
    }, 1000);
  })();
  true;
`;

export const CloudflareHost = () => {
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const entriesRef = useRef<SessionEntry[]>([]);
  const webRefs = useRef<Map<string, WebView | null>>(new Map());

  const setEntriesSync = (next: SessionEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
  };

  /** Remove ONE host's unsolved entry (that lane settled and failed). */
  const dropUnsolvedHost = (host: string) => {
    const entry = entriesRef.current.find((e) => e.host === host);
    if (!entry || entry.solved) return;
    setEntriesSync(entriesRef.current.filter((e) => e.host !== host));
  };

  /** Remove unsolved entries (legacy settle event without a host). */
  const dropUnsolved = () => {
    setEntriesSync(entriesRef.current.filter((e) => e.solved));
  };

  /** LRU eviction so at most MAX_SESSIONS proxy WebViews stay live. */
  const evictIfNeeded = (list: SessionEntry[]): SessionEntry[] => {
    const solved = list.filter((e) => e.solved);
    if (solved.length <= MAX_SESSIONS) return list;
    const lru = [...solved].sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (!lru) return list;
    webRefs.current.delete(lru.host);
    dropProxySession(lru.host); // keep the module registry in sync
    return list.filter((e) => e.host !== lru.host);
  };

  useEffect(() => {
    setCloudflareListener((req, settledHost) => {
      if (req) {
        const host = hostOfUrl(req.url);
        if (!host) return;
        const existing = entriesRef.current.find((e) => e.host === host);
        if (existing && existing.solved) {
          // Re-solve (clearance expired or was never valid): re-navigate
          // the SAME WebView to the challenged URL — the entry goes back
          // to unsolved until its poll reports cf-cleared again.
          const reEntry: SessionEntry = {
            ...existing,
            url: req.url,
            solved: false,
            lastUsed: Date.now(),
          };
          setEntriesSync(
            entriesRef.current.map((e) => (e.host === host ? reEntry : e)),
          );
        } else {
          const entry: SessionEntry = {
            host,
            url: req.url,
            solved: false,
            lastUsed: Date.now(),
          };
          const next = existing
            ? entriesRef.current.map((e) => (e.host === host ? entry : e))
            : evictIfNeeded([...entriesRef.current, entry]);
          setEntriesSync(next);
        }
        // v2.6.28: no reveal — the challenge runs INVISIBLY (the CloudStream
        // CloudflareKiller contract). A stuck solve just times out and the
        // provider fails.
      } else if (settledHost) {
        // That lane settled: drop only ITS unsolved entry (failed or
        // dismissed). Other lanes' WebViews keep solving.
        dropUnsolvedHost(settledHost);
      } else {
        // Legacy settle event (no host): conservative old behavior.
        dropUnsolved();
      }
    });

    setCloudflareProxyListener((cmd) => {
      if (!cmd) return;
      if (cmd.kind === 'eval') {
        const host = hostOfUrl((cmd as ProxyEvalCommand).url);
        const entry = host ? entriesRef.current.find((e) => e.host === host) : null;
        if (entry) entry.lastUsed = Date.now();
        const ref = host ? webRefs.current.get(host) : null;
        if (!ref) {
          reportEvalResult(cmd.id, null);
          return;
        }
        const payload = JSON.stringify({ id: cmd.id, code: cmd.code });
        ref.injectJavaScript(
          `window.__flickEval && window.__flickEval(${payload}); true;`,
        );
        return;
      }
      if (cmd.kind !== 'fetch') return;
      const host = hostOfUrl(cmd.url);
      const entry = entriesRef.current.find((e) => e.host === host);
      if (entry) entry.lastUsed = Date.now();
      const ref = host ? webRefs.current.get(host) : null;
      if (!ref) {
        reportFetchResult(cmd.id, null);
        return;
      }
      const payload = JSON.stringify({
        id: cmd.id,
        url: cmd.url,
        method: cmd.method ?? 'GET',
        body: cmd.body ?? null,
        headers: cmd.headers ?? {},
      });
      ref.injectJavaScript(
        `window.__flickFetch && window.__flickFetch(${payload}); true;`,
      );
    });

    return () => {
      setCloudflareListener(null);
      setCloudflareProxyListener(null);
      reportProxyGone();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!entries.length) return null;

  const markSolved = (host: string, cookies: string) => {
    const entry = entriesRef.current.find((e) => e.host === host);
    if (!entry || entry.solved) return; // already settled once
    // State FIRST: reportCloudflareSolved synchronously dispatches the
    // module's settle event for this host, which drops ITS unsolved
    // entry — by then it is already solved, so it survives.
    setEntriesSync(
      entriesRef.current.map((e) =>
        e.host === host ? { ...e, solved: true } : e,
      ),
    );
    reportCloudflareSolved(entry.url, cookies);
  };

  const markFailed = (host: string) => {
    const entry = entriesRef.current.find((e) => e.host === host);
    if (!entry || entry.solved) return;
    reportCloudflareFailed(entry.url);
    dropUnsolvedHost(host);
  };

  return (
    // 1×1 transparent touch-through View OUTSIDE every screen: the
    // solving WebViews live here, invisible and unreachable — the
    // CloudStream programmatic-WebView contract (never in the view
    // hierarchy, so never in the player).
    <View style={styles.hidden} pointerEvents="none">
      {entries.map((entry) => {
        const handleWebMessage = (nativeEvent: {
          data: string;
        }) => {
          try {
            const data = JSON.parse(nativeEvent.data) as {
              type: string;
              cookies?: string;
              id?: number;
              ok?: boolean;
              result?: unknown;
              error?: string;
              resp?: WebViewFetchResponse | null;
            };
            if (data.type === 'cf-cleared') {
              markSolved(entry.host, data.cookies ?? '');
            } else if (data.type === 'cf-timeout') {
              markFailed(entry.host);
            } else if (data.type === 'eval-resp' && data.id != null) {
              reportEvalResult(
                data.id,
                (data as { ok?: boolean; result?: unknown }).ok
                  ? (data as { result?: unknown }).result ?? null
                  : null,
              );
            } else if (data.type === 'fetch-resp' && data.id != null) {
              reportFetchResult(data.id, data.resp ?? null);
            }
          } catch {
            // Non-JSON message from the page — ignore.
          }
        };
        const handleNav = (e: WebViewNavigation) => {
          // Belt-and-braces: some challenge clears navigate without a
          // reload; the injected poll is the primary detector. Never
          // treat a page still on a challenge URL as cleared — a
          // mid-challenge false positive used to "solve" the host with
          // no clearance, 403 every proxied request, and re-solve in a
          // loop.
          if (
            !entry.solved &&
            e.title &&
            !e.loading &&
            !/cdn-cgi|challenge/i.test(e.url ?? '') &&
            !/just a moment|attention required|cloudflare/i.test(e.title)
          ) {
            markSolved(entry.host, '');
          }
        };
        return (
          <WebView
            key={entry.host}
            ref={(r) => {
              webRefs.current.set(entry.host, r);
            }}
            source={{ uri: entry.url }}
            // No `userAgent` override (v2.6.26): the spoofed
            // Chrome/131-on-Android-13 UA was 2 years stale by Dec 2026
            // and did not match the WebView's real JS engine / TLS
            // stack — Cloudflare weighs exactly that mismatch when
            // deciding challenge difficulty, so the old override made
            // auto-clears rarer. The system WebView presents its true,
            // current identity instead — same call CloudStream makes
            // ("Cloudflare needs default user agent", CloudflareKiller
            // passes userAgent = null). cf_clearance stays valid because
            // every request for a cleared host runs inside THIS WebView
            // (see `webviewFetch`).
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            incognito={false}
            injectedJavaScriptBeforeContentLoaded={BOOT_JS}
            style={styles.hiddenWebview}
            onError={() => markFailed(entry.host)}
            onHttpError={() => {
              // 403/503 on the challenge page itself: the poller decides.
            }}
            onNavigationStateChange={handleNav}
            onMessage={(event) => handleWebMessage(event.nativeEvent)}
          />
        );
      })}
    </View>
  );
};

const hostOfUrl = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

const styles = StyleSheet.create({
  /** 1×1, transparent, touch-through — see the render comment. */
  hidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 1,
    height: 1,
    opacity: 0,
  },
  hiddenWebview: {
    flex: 1,
    opacity: 0,
  },
});
