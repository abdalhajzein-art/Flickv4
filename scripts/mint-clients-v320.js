(function () {
  window.__vphase = 'launched';
  (async function () {
    try {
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
      var VIDEO_ID = 'JzIIbG79gSk';
      var minterEntry = window.__flickPotMinter;
      if (!minterEntry) {
        var html = await fetch('/', { credentials: 'include' }).then(function (r) { return r.text(); });
        var cfg = null;
        var cfgRe = /ytcfg\.set\((\{.+?\})\);/gs;
        var mm;
        while ((mm = cfgRe.exec(html)) && !cfg) {
          try {
            var c = JSON.parse(mm[1]);
            if (c && c.INNERTUBE_CONTEXT && c.INNERTUBE_CONTEXT.client && c.INNERTUBE_CONTEXT.client.visitorData) cfg = c;
          } catch (e) {}
        }
        if (!cfg) { window.__vphase = 'FAIL:no-ytcfg'; return; }
        var attMatch = html.match(/window\.ytAtN\(\s*(\{[\s\S]*?\})\s*\)/);
        var attData = looseJson(attMatch ? attMatch[1] : '');
        var bg = attData && attData.R && attData.R.bgChallenge;
        if (!bg || !bg.program || !bg.globalName) { window.__vphase = 'FAIL:no-bg'; return; }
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
            } else { s.src = url; }
          } catch (e) { s.src = url; }
          s.onload = function () { resolve(); };
          s.onerror = function () { reject(new Error('interp-load')); };
          (document.head || document.documentElement).appendChild(s);
        });
        var vm = window[bg.globalName];
        var vmFuncs = await new Promise(function (resolve) {
          var settled = false;
          var setup = function (fn) { if (!settled) { settled = true; resolve({ asyncSnapshotFunction: fn }); } };
          var noop = function () {};
          try {
            vm.a(bg.program, setup, true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]);
            setTimeout(function () { if (!settled) { settled = true; resolve(null); } }, 8000);
          } catch (e) { if (!settled) { settled = true; resolve(null); } }
        });
        if (!vmFuncs) { window.__vphase = 'FAIL:vm'; return; }
        var webPoSignalOutput = [];
        var snapResp = await new Promise(function (resolve, reject) {
          var to = setTimeout(function () { reject(new Error('snapshot-timeout')); }, 10000);
          try {
            vmFuncs.asyncSnapshotFunction(function (r) { clearTimeout(to); resolve(r); }, [undefined, null, webPoSignalOutput, false]);
          } catch (e) { clearTimeout(to); reject(e); }
        });
        var itResp = await fetch('https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT', {
          method: 'POST',
          headers: { 'content-type': 'application/json+protobuf', 'x-goog-api-key': 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw', 'x-user-agent': 'grpc-web-javascript/0.1' },
          body: JSON.stringify(['O43z0dpjhgX20SCx4KAo', snapResp])
        }).then(function (r) { return r.json(); });
        var integrityToken = itResp && itResp[0];
        var getMinterFn = webPoSignalOutput[0];
        var mintCallback = await getMinterFn(b64ToU8(integrityToken));
        minterEntry = { mintCallback: mintCallback, cfg: cfg };
        window.__flickPotMinter = minterEntry;
        window.__vphase = 're-minted';
      }
      var visitorData = minterEntry.cfg.INNERTUBE_CONTEXT.client.visitorData;
      var poToken = u8ToB64Websafe(await minterEntry.mintCallback(new TextEncoder().encode(VIDEO_ID)));
      window.__vphase = 'po-ok';
      var variants = [
        { name: 'WEB_EMBEDDED_PLAYER', clientName: 'WEB_EMBEDDED_PLAYER', clientVersion: '1.20260817.01.00', thirdParty: { embedUrl: 'https://www.youtube.com/' } },
        { name: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0', thirdParty: { embedUrl: 'https://www.google.com/' } },
        { name: 'MWEB', clientName: 'MWEB', clientVersion: '2.20260817.01.00' },
        { name: 'WEB (control)', clientName: 'WEB', clientVersion: '2.20260817.01.00' }
      ];
      var results = [];
      for (var i = 0; i < variants.length; i++) {
        var v = variants[i];
        var body = {
          videoId: VIDEO_ID,
          contentCheckOk: true,
          racyCheckOk: true,
          context: {
            client: { clientName: v.clientName, clientVersion: v.clientVersion, hl: 'ar', visitorData: visitorData },
          },
          serviceIntegrityDimensions: { poToken: poToken }
        };
        if (v.thirdParty) body.context.thirdParty = v.thirdParty;
        try {
          var resp = await fetch('/youtubei/v1/player?prettyPrint=false', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json', 'x-goog-visitor-id': visitorData || '' },
            body: JSON.stringify(body)
          }).then(function (r) { return r.json(); });
          var sd = resp && resp.streamingData;
          results.push({
            name: v.name,
            playability: (resp && resp.playabilityStatus && resp.playabilityStatus.status) || 'none',
            hls: (sd && sd.hlsManifestUrl) ? 'YES' : 'no',
            formats: (sd && sd.formats ? sd.formats.length : 0) + (sd && sd.adaptiveFormats ? sd.adaptiveFormats.length : 0)
          });
        } catch (e) {
          results.push({ name: v.name, playability: 'error:' + e.message, hls: 'no', formats: 0 });
        }
        window.__vphase = 'variant:' + (i + 1) + '/' + variants.length;
      }
      window.__vresults = results;
      window.__vphase = 'DONE';
    } catch (e) {
      window.__vphase = 'FAIL:exception:' + (e && e.message ? e.message : String(e));
    }
  })();
  return 'launched';
})()
