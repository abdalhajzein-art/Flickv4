/**
 * v3.1.1 SANDBOX SIMULATION of the on-device PO mint's PAGE-PARSING step.
 *
 * The mint itself runs inside a hidden WebView on the device (BotGuard VM,
 * snapshot, GenerateIT — impossible headless). But its FIRST step is pure
 * string work on the youtube.com homepage HTML: ytcfg walk + ytAtN regex +
 * looseJson + the bgChallenge shape check. This script replicates THAT step
 * exactly (same regexes, same looseJson) against the live homepage — if it
 * fails here with 'no-ytcfg'/'no-ytAtN'/'no-bgChallenge', the mint is dead
 * on EVERY device regardless of the WebView. If it passes, the mint's page
 * inputs are intact and the failure lies further down the device chain.
 *
 * Run: node scripts/sim-pot-parse-v311.mjs
 */

const html = await (await fetch('https://www.youtube.com/', {
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    'Accept-Language': 'ar,en;q=0.8',
  },
})).text();
console.log(`homepage: ${html.length} bytes`);

// ---- the mint's ytcfg walk (verbatim from youtubePot.ts) ----
let cfg = null;
const cfgRe = /ytcfg\.set\((\{.+?\})\);/gs;
let mm;
while ((mm = cfgRe.exec(html)) && !cfg) {
  try {
    const c = JSON.parse(mm[1]);
    if (c && c.INNERTUBE_CONTEXT && c.INNERTUBE_CONTEXT.client && c.INNERTUBE_CONTEXT.client.visitorData) {
      cfg = c;
    }
  } catch {}
}
if (!cfg) {
  console.log('✗ MINT STEP 1 DEAD: no-ytcfg (INNERTUBE_CONTEXT/visitorData)');
  process.exit(1);
}
console.log(`✓ ytcfg: visitorData=${cfg.INNERTUBE_CONTEXT.client.visitorData.slice(0, 16)}…`);

// ---- the mint's ytAtN match (verbatim) ----
const attMatch = html.match(/window\.ytAtN\(\s*(\{[\s\S]*?\})\s*\)/);
if (!attMatch) {
  console.log('✗ MINT STEP 2 DEAD: no-ytAtN');
  process.exit(1);
}

// ---- the mint's looseJson (verbatim) ----
function looseJson(loose) {
  try {
    const sanitized = loose.replace(/\\x([0-9A-Fa-f]{2})/g, (m, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    let jsonStr = sanitized.replace(/,\s*([\]}])/g, '$1');
    jsonStr = jsonStr.replace(/'((?:[^'\\]|\\[\s\S])*)'/g, (m, inner) =>
      JSON.stringify(inner.replace(/\\'/g, "'")),
    );
    jsonStr = jsonStr.replace(/([{,]\s*)([a-zA-Z0-9_$]+)\s*:/g, '$1"$2":');
    const parsed = JSON.parse(jsonStr);
    Object.keys(parsed).forEach((key) => {
      const val = parsed[key];
      if (typeof val === 'string' && (val.trim().charAt(0) === '{' || val.trim().charAt(0) === '[')) {
        try { parsed[key] = JSON.parse(val); } catch {}
      }
    });
    return parsed;
  } catch {
    return null;
  }
}
const attData = looseJson(attMatch[1]);
if (!attData) {
  console.log('✗ MINT STEP 3 DEAD: ytAtN payload failed looseJson');
  process.exit(1);
}
const bg = attData.R && attData.R.bgChallenge;
if (!bg || !bg.program || !bg.globalName || !bg.interpreterUrl || !bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue) {
  console.log('✗ MINT STEP 4 DEAD: no-bgChallenge in the FIRST ytAtN payload');
  console.log('   R keys:', attData.R ? Object.keys(attData.R).slice(0, 10).join(',') : 'none');
  process.exit(1);
}
console.log(`✓ bgChallenge: globalName=${bg.globalName}`);
console.log(`  interpreterUrl=https:${bg.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue.slice(0, 60)}…`);
console.log(`  program: ${String(bg.program).slice(0, 40)}… (${String(bg.program).length} chars)`);
console.log('\n→ MINT PAGE INPUTS INTACT: the on-device mint can still arm itself.');
