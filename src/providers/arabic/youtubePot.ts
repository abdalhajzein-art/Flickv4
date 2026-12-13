/**
 * YouTube PO Token engine (v2.6.36) — the ROOT fix for the dead YouTube
 * extraction.
 *
 * Why this file exists: since late 2026 YouTube answers every tokenless
 * innertube /player call with LOGIN_REQUIRED / "Precondition check
 * failed" — the ANDROID_VR/IOS clients the v2.6.35 provider shipped are
 * dead (verified live: sandbox probe + the user's "دمج يوتيوب فشل"
 * report). The ONLY thing that still gets direct stream URLs is a request
 * carrying a **PO Token** minted by YouTube's own BotGuard attestation —
 * exactly what yt-dlp/NewPipe users run via the bgutil provider.
 *
 * This module ports that provider INTO the app, reusing the existing
 * hidden-WebView cluster (CloudflareHost):
 *
 *  1. `solveCloudflare('https://www.youtube.com/')` — no challenge there,
 *     so the WebView simply loads the YouTube homepage and the poll
 *     immediately registers it as a proxy host (the CF machinery doubles
 *     as a "load any site invisibly" facility).
 *  2. `webviewEval` runs the BotGuard flow INSIDE that page — the exact
 *     algorithm bgutils-js ships (homepage ytcfg + ytAtN challenge →
 *     interpreter script → BotGuard VM → snapshot → GenerateIT integrity
 *     token → WebPo minter → mint per videoId). The page gives us the
 *     real DOM the VM needs, YouTube's own cookies, and the same TLS
 *     stack + IP a real browser session uses.
 *  3. The /player call runs in the same page too (same-origin fetch with
 *     credentials) with `serviceIntegrityDimensions.poToken` — the
 *     streamingData that comes back carries `hlsManifestUrl` (native HLS
 *     ladder) and direct muxed formats.
 *
 * Fallback tier: a self-hosted bgutil-ytdlp-pot-provider server (docker
 * one-liner on your own infra), configured through the SAME remote
 * providers.json with `{"id":"potServer","mainUrl":"http://host:4416"}`.
 * The token is then minted server-side and the player call goes out over
 * the native HTTP client (the yt-dlp contract — a valid po token is what
 * matters, the TLS fingerprint is secondary).
 *
 * Nothing here ever renders a WebView to the user — playback stays in
 * the native player, watch-party sync and PiP untouched.
 */

import { solveCloudflare, webviewEval } from '../cloudflare';
import { http, httpJson } from '../http';
import { loadRemoteConfig } from '../remoteConfig';

const YT_HOME = 'https://www.youtube.com/';

/** How long a minted PO token is considered usable (bgutil uses 6h). */
const POT_TTL_MS = 5 * 60 * 60 * 1000;

/**
 * v2.8.0 — MINT SESSION HEALTH. The BotGuard mint's outcome is
 * session-constant (same hidden WebView, same youtube.com page, same
 * network) — when it totally fails twice in a row, further attempts in
 * the same session fail identically while burning 25-100s EACH
 * (the live-audited "retry button re-burns 90s and still says No
 * qualities" trap). Two consecutive total failures arm a cooldown; the
 * cooldown expires on its own (10 min — transient page/stale-session
 * failures clear, the v2.7.4 fresh-page retry keeps its meaning), and a
 * single success anywhere clears the state.
 */
const MINT_COOLDOWN_MS = 10 * 60 * 1000;
const MINT_FAILURES_BEFORE_COOLDOWN = 2;
let mintConsecutiveFailures = 0;
let mintCooldownUntil = 0;

/**
 * v3.5.0 — WHY the last mint attempt ended the way it did.
 *
 * The field trace (2026-12-12) proved the YouTube lane was dying in the
 * EXTRACTION step (0/14 extracted, 115 uploads matched) while reporting
 * only "0". Without the reason there is no way to tell a blocked WebView
 * from a refused attestation from a stale page. This records one short
 * string per attempt: 'webview-not-live', 'eval-null/timeout',
 * 'playability=LOGIN_REQUIRED reason=…', 'no-streams', 'cooldown', 'ok'.
 */
let lastMintDiagnostic: string | null = null;

export const getYouTubeMintDiagnostic = (): string | null =>
  lastMintDiagnostic;

export const isYouTubeMintInCooldown = (): boolean => mintInCooldown();

const mintInCooldown = (): boolean => Date.now() < mintCooldownUntil;

const recordMintOutcome = (ok: boolean): void => {
  if (ok) {
    mintConsecutiveFailures = 0;
    mintCooldownUntil = 0;
    return;
  }
  mintConsecutiveFailures += 1;
  if (mintConsecutiveFailures >= MINT_FAILURES_BEFORE_COOLDOWN) {
    mintCooldownUntil = Date.now() + MINT_COOLDOWN_MS;
  }
};

/** Test hook: reset the mint session-health state. */
export const resetYouTubeMintHealth = (): void => {
  mintConsecutiveFailures = 0;
  mintCooldownUntil = 0;
};

interface PotCacheEntry {
  poToken: string;
  visitorData: string | null;
  at: number;
  streams: YtPotStreams;
}

/** Per-videoId token cache (tokens are content-bound per YouTube's 2026 enforcement). */
const potCache = new Map<string, PotCacheEntry>();
const potCacheOrder: string[] = [];
const MAX_POT_CACHE = 24;

let ytSessionState: 'none' | 'starting' | 'live' | 'failed' = 'none';
let ytSessionPromise: Promise<boolean> | null = null;

const cachePot = (videoId: string, entry: PotCacheEntry): void => {
  potCache.set(videoId, entry);
  potCacheOrder.push(videoId);
  while (potCacheOrder.length > MAX_POT_CACHE) {
    const oldest = potCacheOrder.shift();
    if (oldest) potCache.delete(oldest);
  }
};

/** The mint result is usable only when it carries actual streams. */
const isUsablePot = (r: unknown): r is YtPotStreams => {
  if (!r || typeof (r as YtPotStreams).poToken !== 'string') return false;
  const streams = r as YtPotStreams;
  return !!streams.hls || (streams.formats?.length ?? 0) > 0;
};

/**
 * v2.8.0 — the eval caps are BUDGETED so the whole mint (solve + eval
 * + the one fresh-page retry) fits inside the YouTube provider's 120s
 * wall-clock lane (strategy.ts): 25s solve + 30s eval + 15s re-solve
 * + 30s eval = 100s worst case, where the pre-2.8.0 code could legally
 * burn 25 + 45 + 45 = 115s BEFORE its first retry — more than the
 * fleet's 45s provider cap, which is why a slow-but-working mint was
 * killed mid-flight and the lane reported failure.
 */
const MINT_EVAL_TIMEOUT_MS = 30_000;
const MINT_RETRY_SOLVE_TIMEOUT_MS = 15_000;

/**
 * Load youtube.com in a hidden WebView (via the existing solve machinery)
 * and keep it alive as an eval/fetch proxy. Instant for a non-challenged
 * host: the page loads, the poll sees a normal title, done.
 */
const ensureYoutubeWebView = (
  solveTimeoutMs = 25_000,
): Promise<boolean> => {
  if (ytSessionState === 'live') return Promise.resolve(true);
  if (ytSessionState === 'starting' && ytSessionPromise) return ytSessionPromise;
  ytSessionState = 'starting';
  ytSessionPromise = solveCloudflare(YT_HOME, solveTimeoutMs)
    .then((ok) => {
      ytSessionState = ok ? 'live' : 'failed';
      if (!ok) {
        // Retry-able: a later resolve may load it successfully.
        setTimeout(() => {
          if (ytSessionState === 'failed') ytSessionState = 'none';
        }, 10_000);
      }
      return ok;
    })
    .catch(() => {
      ytSessionState = 'failed';
      return false;
    });
  return ytSessionPromise;
};

/**
 * v2.7.4 — force a FRESH youtube.com page into the hidden WebView. A new
 * solve request re-navigates the mounted host (CloudflareHost's re-solve
 * path: the solved entry flips back to unsolved and the WebView loads
 * YT_HOME again), so the page's ytcfg, the ytAtN BotGuard challenge and
 * the interpreter URL are all current. This is the retry that chases the
 * INTERMITTENT mint failures: a WebView loaded minutes (or hours) ago
 * can carry a stale BotGuard session/visitor identity that YouTube's
 * 2026 attestation quietly refuses — the field-reported "sometimes the
 * episode plays, sometimes it falls back" for أهل الراية.
 */
const reloadYoutubeWebView = (): Promise<boolean> => {
  ytSessionState = 'starting';
  ytSessionPromise = solveCloudflare(YT_HOME, MINT_RETRY_SOLVE_TIMEOUT_MS)
    .then((ok) => {
      ytSessionState = ok ? 'live' : 'failed';
      if (!ok) {
        setTimeout(() => {
          if (ytSessionState === 'failed') ytSessionState = 'none';
        }, 10_000);
      }
      return ok;
    })
    .catch(() => {
      ytSessionState = 'failed';
      return false;
    });
  return ytSessionPromise;
};

/**
 * v3.4.0 — warm the page for the in-page SEARCH lane, with its own budget.
 *
 * The search lane is worthless exactly when it matters most (the native
 * searches are blocked and no candidate ever reaches the mint, so nothing
 * would otherwise load the page). The caller therefore warms explicitly
 * — but with a TIGHTER cap than the mint's 25s, because this warm-up may
 * be spent on a resolution that finds nothing at all. When it succeeds,
 * the mint later reuses the same live page (no second warm-up).
 */
export const warmYoutubeWebView = (
  solveTimeoutMs = 15_000,
): Promise<boolean> => ensureYoutubeWebView(solveTimeoutMs);

// ------------------------------------------------------- in-page SEARCH lane
/**
 * v3.4.0 — the third SEARCH lane: query YouTube from INSIDE the hidden
 * page that already holds a live youtube.com session.
 *
 * Why: the innertube /search POST and the HTML results scrape both go
 * out over the native HTTP client, and YouTube rate-limits/blocks that
 * fingerprint exactly like it blocks the tokenless /player call — the
 * lane then answers an empty page and the provider reports "no upload"
 * for a show that is demonstrably on YouTube (the field report for
 * ورود في تربة مالحة). The same request issued from the page carries the
 * page's cookies, consent state and TLS stack, which is precisely why
 * the PO-token lane works when the native one doesn't.
 *
 * Cost control: the lane NEVER warms the WebView on its own — it answers
 * [] instantly when no page is live (webviewEval's own guard), and the
 * caller only asks for it when the cheaper lanes returned nothing AND a
 * mint (which needs that same page) is still on the table. So the warm-up
 * is shared with the mint, never duplicated.
 */
export interface YtSearchVideo {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
}

/** The in-page search snippet. `query` is embedded as a JSON string. */
export const searchResultsJs = (query: string): string => `
(async function () {
  try {
    var q = ${JSON.stringify(query)};
    var url = '/results?search_query=' + encodeURIComponent(q) +
      '&hl=ar&sp=EgIQAQ%3D%3D';
    var r = await fetch(url, { credentials: 'include' });
    if (!r || !r.ok) return [];
    var html = await r.text();
    var idx = html.indexOf('ytInitialData');
    if (idx < 0) return [];
    var start = html.indexOf('{', idx);
    if (start < 0) return [];
    var depth = 0, inStr = false, esc = false, end = -1;
    for (var i = start; i < html.length; i++) {
      var ch = html.charAt(i);
      if (esc) { esc = false; continue; }
      if (ch === '\\\\') { esc = true; continue; }
      if (ch === '"') inStr = !inStr;
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return [];
    var data = JSON.parse(html.slice(start, end + 1));
    var out = [];
    var seen = {};
    function toSec(len) {
      var p = String(len).split(':');
      var nums = [];
      for (var k = 0; k < p.length; k++) nums.push(Number(p[k]) || 0);
      if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
      if (nums.length === 2) return nums[0] * 60 + nums[1];
      return 0;
    }
    function runsText(node) {
      if (!node) return '';
      if (typeof node.simpleText === 'string') return node.simpleText;
      if (node.runs && node.runs.length) {
        var s = '';
        for (var j = 0; j < node.runs.length; j++) s += node.runs[j].text || '';
        return s;
      }
      return '';
    }
    function walk(node) {
      if (!node || typeof node !== 'object' || out.length >= 40) return;
      if (Object.prototype.toString.call(node) === '[object Array]') {
        for (var a = 0; a < node.length; a++) walk(node[a]);
        return;
      }
      var v = node.videoRenderer;
      if (v && v.videoId && !seen[v.videoId]) {
        var title = runsText(v.title);
        var len = (v.lengthText && v.lengthText.simpleText) || '';
        if (title && len) {
          seen[v.videoId] = 1;
          out.push({
            videoId: v.videoId,
            title: title,
            channel: runsText(v.ownerText) || runsText(v.longBylineText) || 'YouTube',
            durationSec: toSec(len)
          });
        }
      }
      for (var key in node) {
        if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
      }
    }
    walk(data);
    return out;
  } catch (e) {
    return [];
  }
})()
`;

/** Session counters for the in-page lane (surfaced in the player trace). */
let inPageSearches = 0;
let inPageResults = 0;

export const inPageSearchStats = (): {
  searches: number;
  results: number;
} => ({ searches: inPageSearches, results: inPageResults });

/** Search through the live page; [] whenever the page isn't loaded. */
export const searchYouTubeInPage = async (
  query: string,
): Promise<YtSearchVideo[]> => {
  const res = await webviewEval(YT_HOME, searchResultsJs(query), 20_000).catch(
    () => null,
  );
  if (!Array.isArray(res)) return [];
  inPageSearches += 1;
  const out: YtSearchVideo[] = [];
  for (const raw of res) {
    if (!raw || typeof raw !== 'object') continue;
    const v = raw as Record<string, unknown>;
    if (typeof v.videoId !== 'string' || !v.videoId) continue;
    if (typeof v.title !== 'string' || !v.title) continue;
    const duration = Number(v.durationSec);
    out.push({
      videoId: v.videoId,
      title: v.title,
      channel: typeof v.channel === 'string' ? v.channel : 'YouTube',
      durationSec: Number.isFinite(duration) ? duration : 0,
    });
  }
  inPageResults += out.length;
  return out;
};

/**
 * The BotGuard minting + player call, as ONE JS expression evaluated in
 * the loaded youtube.com page. `videoId` is embedded as a JSON string.
 *
 * Ported from bgutils-js (MIT, LuanRT) + bgutil-ytdlp-pot-provider
 * (GPL-3) — the challenge comes from the homepage's own ytAtN call, the
 * interpreter script is loaded with a <script> tag (no CORS), the VM's
 * snapshot goes to Google's GenerateIT endpoint, and the returned
 * integrity token arms the WebPo minter that mints the per-video PO
 * token. The player request then carries it. The minter is cached on
 * `window` so later episodes in the same session skip the VM setup.
 *
 * (Exported for the sandbox diagnostic scripts that syntax-check and
 * smoke-test the ported algorithm before every release.)
 */
export const potPlayerJs = (videoId: string): string => `
(async function () {
  var VIDEO_ID = ${JSON.stringify(videoId)};
  function u8ToB64Websafe(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_');
  }
  function b64ToU8(b64) {
    var mod = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\\./g, '=');
    var bin = atob(mod);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Faithful port of bgutils-js's parseLooseJSON (LuanRT, MIT): the
  // ytAtN payload is a JS object literal whose strings carry \\xNN hex
  // escapes, and whose 'R' value is a NESTED JSON string that must be
  // parsed one level deeper (that's where bgChallenge lives).
  function looseJson(loose) {
    try {
      var sanitized = loose.replace(/\\\\x([0-9A-Fa-f]{2})/g, function (match, hex) {
        return String.fromCharCode(parseInt(hex, 16));
      });
      var jsonStr = sanitized.replace(/,\\s*([\\]}])/g, '$1');
      jsonStr = jsonStr.replace(/'((?:[^'\\\\]|\\\\[\\s\\S])*)'/g, function (match, innerStr) {
        return JSON.stringify(innerStr.replace(/\\\\'/g, "'"));
      });
      jsonStr = jsonStr.replace(/([{,]\\s*)([a-zA-Z0-9_$]+)\\s*:/g, '$1"$2":');
      var parsed = JSON.parse(jsonStr);
      Object.keys(parsed).forEach(function (key) {
        var val = parsed[key];
        if (typeof val === 'string' && (val.trim().charAt(0) === '{' || val.trim().charAt(0) === '[')) {
          try { parsed[key] = JSON.parse(val); } catch (e) {}
        }
      });
      return parsed;
    } catch (e) {
      return null;
    }
  }
  var minterPromise = null;
  function getMinter() {
    if (window.__flickPotMinter && Date.now() < window.__flickPotMinter.expires) {
      return Promise.resolve(window.__flickPotMinter);
    }
    if (minterPromise) return minterPromise;
    minterPromise = (async function () {
      try {
        var html = await fetch('/', { credentials: 'include' }).then(function (r) { return r.text(); });
        // Walk EVERY ytcfg.set occurrence until one parses AND carries
        // INNERTUBE_CONTEXT+visitorData (consent/interstitial pages also
        // call ytcfg.set with non-JSON payloads — skip those).
        var cfg = null;
        var cfgRe = /ytcfg\\.set\\(({.+?})\\);/gs;
        var mm;
        while ((mm = cfgRe.exec(html)) && !cfg) {
          try {
            var c = JSON.parse(mm[1]);
            if (c && c.INNERTUBE_CONTEXT && c.INNERTUBE_CONTEXT.client && c.INNERTUBE_CONTEXT.client.visitorData) {
              cfg = c;
            }
          } catch (e) {}
        }
        if (!cfg) throw new Error('no-ytcfg');
        window.__flickYtCfg = cfg;
        var attMatch = html.match(/window\\.ytAtN\\(\\s*({[\\s\\S]*?})\\s*\\)/);
        if (!attMatch) throw new Error('no-ytAtN');
        var attData = looseJson(attMatch[1]);
        var bg = attData && attData.R && attData.R.bgChallenge;
        if (!bg || !bg.program || !bg.globalName || !bg.interpreterUrl || !bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue) {
          throw new Error('no-bgChallenge');
        }
        // BotGuard's VM reads yt.config_.EVENT_ID from the page.
        if (!window.yt) window.yt = {};
        window.yt.config_ = cfg;
        var interpPath = bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
        await new Promise(function (resolve, reject) {
          var s = document.createElement('script');
          // v2.7.2 — TRUSTED TYPES. YouTube's homepage now ships the
          // require-trusted-types-for CSP: a raw s.src = URL assignment
          // throws "This document requires 'TrustedScriptURL' assignment"
          // (verified live, 2026-12) — which killed the interpreter load
          // on EVERY device and with it the whole PO-token path (the
          // أهل الرayah S2 zero-link root: everything YouTube-only died
          // while Dailymotion-served shows kept playing). Route the URL
          // through a per-name policy; the name is unique per attempt
          // (createPolicy throws on a reused name, and re-mints after a
          // failed first one would otherwise die on the stale policy).
          var url = 'https:' + interpPath;
          try {
            if (window.trustedTypes && window.trustedTypes.createPolicy) {
              window.__flickTtSeq = (window.__flickTtSeq || 0) + 1;
              var policy = window.trustedTypes.createPolicy(
                '__flickPot' + window.__flickTtSeq,
                { createScriptURL: function (u) { return u; } }
              );
              s.src = policy.createScriptURL(url);
            } else {
              s.src = url;
            }
          } catch (e) {
            s.src = url;
          }
          s.onload = function () { resolve(); };
          s.onerror = function () { reject(new Error('interp-load')); };
          (document.head || document.documentElement).appendChild(s);
        });
        var vm = window[bg.globalName];
        if (!vm || !vm.a) throw new Error('no-vm');
        var vmFuncs = await new Promise(function (resolve) {
          var setup = function (asyncSnapshotFunction) {
            resolve({ asyncSnapshotFunction: asyncSnapshotFunction });
          };
          var noop = function () {};
          try {
            vm.a(bg.program, setup, true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]);
          } catch (e) {
            resolve(null);
          }
        });
        if (!vmFuncs || !vmFuncs.asyncSnapshotFunction) throw new Error('vm-init-failed');
        var webPoSignalOutput = [];
        var snapResp = await new Promise(function (resolve, reject) {
          var to = setTimeout(function () { reject(new Error('snapshot-timeout')); }, 6000);
          try {
            vmFuncs.asyncSnapshotFunction(function (r) {
              clearTimeout(to);
              resolve(r);
            }, [undefined, null, webPoSignalOutput, false]);
          } catch (e) {
            clearTimeout(to);
            reject(e);
          }
        });
        var itResp = await fetch('https://jnn-pa.googleapis.com/\$rpc/google.internal.waa.v1.Waa/GenerateIT', {
          method: 'POST',
          headers: {
            'content-type': 'application/json+protobuf',
            'x-goog-api-key': 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw',
            'x-user-agent': 'grpc-web-javascript/0.1'
          },
          body: JSON.stringify(['O43z0dpjhgX20SCx4KAo', snapResp])
        }).then(function (r) { return r.json(); });
        var integrityToken = itResp && itResp[0];
        if (!integrityToken) throw new Error('no-integrity-token');
        var getMinterFn = webPoSignalOutput[0];
        if (!getMinterFn) throw new Error('no-webpo-minter');
        var mintCallback = await getMinterFn(b64ToU8(integrityToken));
        if (typeof mintCallback !== 'function') throw new Error('minter-not-fn');
        var entry = { mintCallback: mintCallback, cfg: cfg, expires: Date.now() + 4 * 3600 * 1000 };
        window.__flickPotMinter = entry;
        return entry;
      } finally {
        minterPromise = null;
      }
    })();
    return minterPromise;
  }
  async function mintToken(contentBinding) {
    var entry = await getMinter();
    var bytes = await entry.mintCallback(new TextEncoder().encode(contentBinding));
    if (!bytes || !bytes.length) throw new Error('mint-empty');
    return u8ToB64Websafe(bytes);
  }
  var minterEntry = await getMinter();
  var visitorData = null;
  try {
    visitorData = minterEntry.cfg && minterEntry.cfg.INNERTUBE_CONTEXT &&
      minterEntry.cfg.INNERTUBE_CONTEXT.client && minterEntry.cfg.INNERTUBE_CONTEXT.client.visitorData || null;
  } catch (e) {}
  var poToken = await mintToken(VIDEO_ID);
  var clientVersion = '2.20260817.01.00';
  try {
    clientVersion = (minterEntry.cfg && minterEntry.cfg.INNERTUBE_CONTEXT &&
      minterEntry.cfg.INNERTUBE_CONTEXT.client && minterEntry.cfg.INNERTUBE_CONTEXT.client.clientVersion) || clientVersion;
  } catch (e) {}
  // v3.2.0 — the CLIENT-VARIANT CHAIN. Live-audited in a real Chromium
  // (2026-12): the mint itself is healthy (ytcfg → BotGuard → snapshot →
  // GenerateIT → PO token all pass) but the /player call's ACCEPTANCE is
  // network-reputation-scoped — a datacenter IP gets LOGIN_REQUIRED
  // («يُرجى تسجيل الدخول لتأكيد أنّك لست روبوت دردشة») even with a valid
  // token, on every client; residential/mobile networks pass at least one.
  // So one refusal no longer ends the resolution: the same PO token and
  // visitor identity are replayed through the OTHER innertube clients
  // (the yt-dlp client ladder) before the extraction gives up.
  //
  // v4.0.0 — web_safari joins the chain (yt-dlp 2026.12's default WEB
  // variant): the SAME WEB context carrying a SAFARI userAgent in
  // context.client returns PRE-MERGED video+audio HLS formats — the exact
  // ladder the native player prefers, and HLS is the one family whose
  // PO-token policy stays merely «recommended» rather than required.
  var CLIENTS = [
    { clientName: 'WEB', clientVersion: clientVersion, thirdParty: null, userAgent: null },
    {
      clientName: 'WEB',
      clientVersion: clientVersion,
      thirdParty: null,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15,gzip(gfe)'
    },
    {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      thirdParty: { embedUrl: 'https://www.google.com/' },
      userAgent: null
    },
    { clientName: 'MWEB', clientVersion: clientVersion, thirdParty: null, userAgent: null }
  ];
  var playerResp = null;
  var out = {
    visitorData: visitorData,
    poToken: poToken,
    playability: null,
    reason: null,
    hls: null,
    formats: []
  };
  for (var ci = 0; ci < CLIENTS.length; ci++) {
    var cl = CLIENTS[ci];
    var playerBody = {
      videoId: VIDEO_ID,
      contentCheckOk: true,
      racyCheckOk: true,
      context: {
        client: {
          clientName: cl.clientName,
          clientVersion: cl.clientVersion,
          hl: 'ar',
          // v4.0.0 — the web_safari contract: the UA rides INSIDE the
          // innertube context (exactly how yt-dlp sends it), not as an HTTP
          // header — the in-page fetch keeps the page's own UA either way.
          ...(cl.userAgent ? { userAgent: cl.userAgent } : {})
        }
      },
      serviceIntegrityDimensions: { poToken: poToken }
    };
    if (visitorData) playerBody.context.client.visitorData = visitorData;
    if (cl.thirdParty) playerBody.context.thirdParty = cl.thirdParty;
    var resp = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        // v2.7.3 — the visitor header yt-dlp/bgutils always send alongside
        // the poToken for the WEB client; without it YouTube's GVS checks
        // treat the call as a bare datacenter-style request on some
        // networks and the playability verdict degrades.
        ...(visitorData ? { 'x-goog-visitor-id': visitorData } : {})
      },
      body: JSON.stringify(playerBody)
    }).then(function (r) { return r.json(); }).catch(function () { return null; });
    var status = (resp && resp.playabilityStatus && resp.playabilityStatus.status) || null;
    out.playability = status;
    out.reason = (resp && resp.playabilityStatus && resp.playabilityStatus.reason) || null;
    if (resp && resp.streamingData && (resp.streamingData.hlsManifestUrl ||
        (resp.streamingData.formats || []).some(function (f) { return f && f.url; }))) {
      playerResp = resp;
      break;
    }
  }
  var sd = playerResp && playerResp.streamingData;
  if (sd) {
    if (sd.hlsManifestUrl) out.hls = sd.hlsManifestUrl;
    var fmts = (sd.formats || []).filter(function (f) { return f && f.url; });
    out.formats = fmts.map(function (f) {
      return { url: f.url, itag: f.itag, mimeType: f.mimeType || '', qualityLabel: f.qualityLabel || '' };
    });
  }
  return out;
})()
`;

export interface YtPotStreams {
  poToken: string;
  visitorData: string | null;
  playability: string | null;
  reason: string | null;
  /** Adaptive master manifest — plays with every quality. */
  hls: string | null;
  /** Muxed progressive formats with direct URLs (no decipher needed). */
  formats: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[];
}

/**
 * Resolve direct stream URLs for one videoId through the on-device
 * BotGuard attestation (hidden WebView at youtube.com). Returns null when
 * the WebView path is unavailable (headless scripts, no host mounted) or
 * YouTube refused the attestation — callers fall back to the self-hosted
 * pot server, then to nothing (the pre-v2.6.36 behavior).
 *
 * v2.8.0 — BUDGET + SESSION HEALTH:
 *  • The mint is skipped outright while the session cooldown is armed
 *    (two consecutive total failures — see the MINT SESSION HEALTH note):
 *    a doomed mint returns null instantly instead of burning its full
 *    budget again on every retry button.
 *  • ONE retry on a FRESH page with tightened caps (30s evals, 15s
 *    re-solve) so the whole lane fits the YouTube provider's 120s budget.
 *  • A total failure (unusable after the retry) counts toward the
 *    cooldown; the "WebView not mounted" environmental path does NOT
 *    count (it clears the moment the host mounts).
 */
/** One-line verdict for a mint eval result. */
const describePotResult = (result: unknown): string => {
  if (!result || typeof result !== 'object') return 'eval-null/timeout';
  const r = result as Partial<YtPotStreams> & {
    playability?: string | null;
    reason?: string | null;
  };
  const streams = (r.formats?.length ?? 0) > 0 || !!r.hls;
  if (streams) return 'ok';
  const status = r.playability ?? 'no-playability';
  const reason = r.reason ? ` reason=${String(r.reason).slice(0, 80)}` : '';
  return `playability=${status}${reason}`;
};

export const resolveYouTubeStreamOnDevice = async (
  videoId: string,
): Promise<YtPotStreams | null> => {
  const cached = potCache.get(videoId);
  if (cached && Date.now() - cached.at < POT_TTL_MS) {
    return cached.streams;
  }
  if (mintInCooldown()) {
    lastMintDiagnostic = 'cooldown';
    return null;
  }
  const live = await ensureYoutubeWebView();
  if (!live) {
    lastMintDiagnostic = 'webview-not-live';
    return null;
  }
  let result = (await webviewEval(YT_HOME, potPlayerJs(videoId), MINT_EVAL_TIMEOUT_MS)) as
    | YtPotStreams
    | null;
  lastMintDiagnostic = describePotResult(result);
  if (!isUsablePot(result)) {
    const fresh = await reloadYoutubeWebView();
    if (fresh) {
      result = (await webviewEval(
        YT_HOME,
        potPlayerJs(videoId),
        MINT_EVAL_TIMEOUT_MS,
      )) as YtPotStreams | null;
      lastMintDiagnostic = `retry:${describePotResult(result)}`;
    }
  }
  if (!isUsablePot(result)) {
    recordMintOutcome(false);
    return null;
  }
  lastMintDiagnostic = 'ok';
  recordMintOutcome(true);
  const streams = result;
  cachePot(videoId, {
    poToken: streams.poToken,
    visitorData: streams.visitorData,
    at: Date.now(),
    streams,
  });
  return streams;
};

// ------------------------------------------------------- self-hosted bgutil

interface PotServerConfig {
  baseUrl: string | null;
}

let potServerCache: PotServerConfig | null = null;
let potServerFetchedAt = 0;

const getPotServer = async (): Promise<PotServerConfig> => {
  if (potServerCache && Date.now() - potServerFetchedAt < 30 * 60 * 1000) {
    return potServerCache;
  }
  const overrides = await loadRemoteConfig().catch(() => [] as {
    id: string;
    mainUrl?: string;
  }[]);
  const entry = overrides.find((o) => o.id === 'potServer' && o.mainUrl);
  potServerCache = { baseUrl: entry?.mainUrl ?? null };
  potServerFetchedAt = Date.now();
  return potServerCache;
};

/**
 * Mint a PO token via a self-hosted bgutil-ytdlp-pot-provider server
 * (`docker run -p 4416:4416 brainicism/bgutil-ytdlp-pot-provider`).
 * POST {content_binding} → {poToken, expiresAt}.
 */
export const mintPotFromServer = async (
  contentBinding: string,
): Promise<string | null> => {
  const { baseUrl } = await getPotServer();
  if (!baseUrl) return null;
  const res = await http(`${baseUrl.replace(/\/$/, '')}/get_pot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_binding: contentBinding }),
    timeoutMs: 20_000,
  }).catch(() => null);
  if (!res || !res.ok) return null;
  try {
    const parsed = JSON.parse(res.text) as { poToken?: string };
    return parsed.poToken ?? null;
  } catch {
    return null;
  }
};

/**
 * Fallback player call over the native HTTP client with a server-minted
 * token (the yt-dlp contract: valid po token + visitorData on the WEB
 * client). Returns the same shape as the on-device path.
 */
export const resolveYouTubeStreamViaPotServer = async (
  videoId: string,
): Promise<YtPotStreams | null> => {
  const cached = potCache.get(videoId);
  if (cached && Date.now() - cached.at < POT_TTL_MS) {
    return cached.streams;
  }
  const { baseUrl } = await getPotServer();
  if (!baseUrl) return null;
  const poToken = await mintPotFromServer(videoId);
  if (!poToken) return null;
  const visitorResp = await httpJson<{ visitorData?: string }>(
    `${YT_HOME}youtubei/v1/visitor_id?prettyPrint=false`,
  ).catch(() => null);
  const visitorData = visitorResp?.visitorData ?? null;
  const body: Record<string, unknown> = {
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
    context: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20260817.01.00',
        hl: 'ar',
        ...(visitorData ? { visitorData } : {}),
      },
    },
    serviceIntegrityDimensions: { poToken },
  };
  const res = await http(
    `${YT_HOME}youtubei/v1/player?prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify(body),
      timeoutMs: 20_000,
    },
  ).catch(() => null);
  if (!res || !res.ok) return null;
  let parsed: {
    playabilityStatus?: { status?: string; reason?: string };
    streamingData?: {
      hlsManifestUrl?: string;
      formats?: { url?: string; itag?: number; mimeType?: string; qualityLabel?: string }[];
    };
  } | null = null;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    return null;
  }
  const sd = parsed?.streamingData;
  if (!sd) return null;
  const formats = (sd.formats ?? [])
    .filter((f) => f.url)
    .map((f) => ({
      url: f.url as string,
      itag: f.itag,
      mimeType: f.mimeType,
      qualityLabel: f.qualityLabel,
    }));
  if (!sd.hlsManifestUrl && !formats.length) return null;
  const streams: YtPotStreams = {
    poToken,
    visitorData,
    playability: parsed?.playabilityStatus?.status ?? null,
    reason: parsed?.playabilityStatus?.reason ?? null,
    hls: sd.hlsManifestUrl ?? null,
    formats,
  };
  cachePot(videoId, {
    poToken,
    visitorData,
    at: Date.now(),
    streams,
  });
  return streams;
};
