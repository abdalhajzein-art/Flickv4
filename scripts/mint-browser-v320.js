(function () {
  window.__phase = 'launched';
  (async function () {
    try {
      var VIDEO_ID = 'JzIIbG79gSk';
      function u8ToB64Websafe(u8) {
        var s = '';
        for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
        return btoa(s).replace(/\+/g, '-').replace(/\//g, '_');
      }
      function b64ToU8(b64) {
        var mod = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\./g, '=');
        var bin = atob(mod);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      function looseJson(loose) {
        try {
          var sanitized = loose.replace(/\\x([0-9A-Fa-f]{2})/g, function (match, hex) {
            return String.fromCharCode(parseInt(hex, 16));
          });
          var jsonStr = sanitized.replace(/,\s*([\]}])/g, '$1');
          jsonStr = jsonStr.replace(/'((?:[^'\\]|\\[\s\S])*)'/g, function (match, innerStr) {
            return JSON.stringify(innerStr.replace(/\\'/g, "'"));
          });
          jsonStr = jsonStr.replace(/([{,]\s*)([a-zA-Z0-9_$]+)\s*:/g, '$1"$2":');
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
      var html = await fetch('/', { credentials: 'include' }).then(function (r) { return r.text(); });
      window.__phase = 'homepage-fetched:' + html.length;
      var cfg = null;
      var cfgRe = /ytcfg\.set\((\{.+?\})\);/gs;
      var mm;
      while ((mm = cfgRe.exec(html)) && !cfg) {
        try {
          var c = JSON.parse(mm[1]);
          if (c && c.INNERTUBE_CONTEXT && c.INNERTUBE_CONTEXT.client && c.INNERTUBE_CONTEXT.client.visitorData) {
            cfg = c;
          }
        } catch (e) {}
      }
      if (!cfg) { window.__phase = 'FAIL:no-ytcfg'; return; }
      window.__phase = 'ytcfg-ok';
      var attMatch = html.match(/window\.ytAtN\(\s*(\{[\s\S]*?\})\s*\)/);
      if (!attMatch) { window.__phase = 'FAIL:no-ytAtN'; return; }
      var attData = looseJson(attMatch[1]);
      var bg = attData && attData.R && attData.R.bgChallenge;
      if (!bg || !bg.program || !bg.globalName || !bg.interpreterUrl || !bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue) {
        window.__phase = 'FAIL:no-bgChallenge';
        return;
      }
      window.__phase = 'bgChallenge-ok:' + bg.globalName;
      if (!window.yt) window.yt = {};
      window.yt.config_ = cfg;
      var interpPath = bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
      await new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        var url = 'https:' + interpPath;
        try {
          if (window.trustedTypes && window.trustedTypes.createPolicy) {
            window.__flickTtSeq = (window.__flickTtSeq || 0) + 1;
            var policy = window.trustedTypes.createPolicy('__flickPot' + window.__flickTtSeq, { createScriptURL: function (u) { return u; } });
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
      window.__phase = 'interp-loaded';
      var vm = window[bg.globalName];
      if (!vm || !vm.a) { window.__phase = 'FAIL:no-vm'; return; }
      window.__phase = 'vm-present';
      var vmFuncs = await new Promise(function (resolve) {
        var settled = false;
        var setup = function (asyncSnapshotFunction) {
          if (settled) return;
          settled = true;
          resolve({ asyncSnapshotFunction: asyncSnapshotFunction });
        };
        var noop = function () {};
        try {
          vm.a(bg.program, setup, true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]);
          setTimeout(function () { if (!settled) { settled = true; resolve(null); } }, 8000);
        } catch (e) {
          if (!settled) { settled = true; resolve(null); }
        }
      });
      if (!vmFuncs || !vmFuncs.asyncSnapshotFunction) { window.__phase = 'FAIL:vm-init-failed'; return; }
      window.__phase = 'vm-init-ok';
      var webPoSignalOutput = [];
      var snapResp = await new Promise(function (resolve, reject) {
        var to = setTimeout(function () { reject(new Error('snapshot-timeout')); }, 10000);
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
      window.__phase = 'snapshot-ok:' + (snapResp ? String(snapResp).length : 'empty');
      var itResp = await fetch('https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT', {
        method: 'POST',
        headers: {
          'content-type': 'application/json+protobuf',
          'x-goog-api-key': 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw',
          'x-user-agent': 'grpc-web-javascript/0.1'
        },
        body: JSON.stringify(['O43z0dpjhgX20SCx4KAo', snapResp])
      }).then(function (r) { return r.json(); });
      var integrityToken = itResp && itResp[0];
      if (!integrityToken) { window.__phase = 'FAIL:no-integrity-token:' + JSON.stringify(itResp).slice(0, 120); return; }
      window.__phase = 'integrity-ok:' + String(integrityToken).length;
      var getMinterFn = webPoSignalOutput[0];
      if (!getMinterFn) { window.__phase = 'FAIL:no-webpo-minter'; return; }
      var mintCallback = await getMinterFn(b64ToU8(integrityToken));
      if (typeof mintCallback !== 'function') { window.__phase = 'FAIL:minter-not-fn'; return; }
      window.__phase = 'minter-ok';
      var bytes = await mintCallback(new TextEncoder().encode(VIDEO_ID));
      if (!bytes || !bytes.length) { window.__phase = 'FAIL:mint-empty'; return; }
      var poToken = u8ToB64Websafe(bytes);
      window.__phase = 'MINT-OK:' + poToken.slice(0, 20);
      var visitorData = (cfg.INNERTUBE_CONTEXT.client.visitorData) || null;
      var playerBody = {
        videoId: VIDEO_ID,
        contentCheckOk: true,
        racyCheckOk: true,
        context: { client: { clientName: 'WEB', clientVersion: '2.20260817.01.00', hl: 'ar', visitorData: visitorData } },
        serviceIntegrityDimensions: { poToken: poToken }
      };
      var playerResp = await fetch('/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          'x-goog-visitor-id': visitorData || ''
        },
        body: JSON.stringify(playerBody)
      }).then(function (r) { return r.json(); });
      var sd = playerResp && playerResp.streamingData;
      window.__result = {
        playability: (playerResp && playerResp.playabilityStatus && playerResp.playabilityStatus.status) || null,
        reason: (playerResp && playerResp.playabilityStatus && playerResp.playabilityStatus.reason) || null,
        hls: (sd && sd.hlsManifestUrl) ? 'yes' : 'no',
        formats: (sd && sd.formats ? sd.formats.length : 0) + (sd && sd.adaptiveFormats ? sd.adaptiveFormats.length : 0)
      };
      window.__phase = 'PLAYER-OK';
    } catch (e) {
      window.__phase = 'FAIL:exception:' + (e && e.message ? e.message : String(e));
    }
  })();
  return 'launched';
})()
