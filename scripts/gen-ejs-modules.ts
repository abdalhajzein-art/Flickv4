/**
 * v3.9.2 — GENERATE the vendored EJS solver as REAL JS module files.
 *
 * The solver previously shipped as STRING constants (ytEjsSolver.ts) that the
 * hidden WebView installed via indirect eval — the only engine the app had.
 * The traditional watch-page lane runs the solver NATIVELY in Hermes, which
 * has no eval, so the sources become real modules:
 *
 *   src/providers/arabic/ejs-lib.js   ← the lib source + `module.exports = lib`
 *   src/providers/arabic/ejs-core.js  ← the core source with the `require`
 *                                       bridge rewired to the injected
 *                                       global `__flickEjsRequire` (Metro's
 *                                       own `require` would 404 on "meriyah")
 *                                       + `module.exports = jsc`
 *
 * Run once: npx tsx scripts/gen-ejs-modules.ts
 */
import { writeFileSync } from 'fs';
import {
  EJS_SOLVER_CORE_JS,
  EJS_SOLVER_LIB_JS,
} from '../src/providers/arabic/ytEjsSolver';

const DIR = 'src/providers/arabic';

const header = (name: string) => `/*!
 * v3.9.2 — vendored EJS challenge solver (yt-dlp/ejs, Unlicense), generated
 * as a real module from ytEjsSolver.ts by scripts/gen-ejs-modules.ts.
 * Installed by ./ytEjs.ts (the NATIVE runner — no eval, no WebView).
 * Do not edit by hand; regenerate instead. Part: ${name}.
 */
`;

const main = () => {
  // lib: no require, no window — only needs the export tail.
  writeFileSync(
    `${DIR}/ejs-lib.js`,
    header('lib (astring + meriyah)') + EJS_SOLVER_LIB_JS + '\nmodule.exports = lib;\n',
  );

  // core: rewire the `require` bridge to the injected global, then export.
  const occurrences = EJS_SOLVER_CORE_JS.match(/typeof require<"u"\?require/g) ?? [];
  if (occurrences.length < 2) {
    throw new Error(
      `require bridge not found (${occurrences.length} occurrences) — regenerate aborted`,
    );
  }
  const coreRewired = EJS_SOLVER_CORE_JS.replace(
    /typeof require<"u"\?require/g,
    'typeof globalThis.__flickEjsRequire<"u"?globalThis.__flickEjsRequire',
  );
  // Metro must never see a bare require( call in the rewired core.
  if (/[^._a-zA-Z0-9$]require\(/.test(coreRewired)) {
    throw new Error('bare require( call left in core source — regenerate aborted');
  }
  writeFileSync(
    `${DIR}/ejs-core.js`,
    header('core (jsc.default)') + coreRewired + '\nmodule.exports = jsc;\n',
  );
  console.log(
    `wrote ${DIR}/ejs-lib.js (${EJS_SOLVER_LIB_JS.length}B source) · ${DIR}/ejs-core.js (${coreRewired.length}B, require bridge rewired ×${occurrences.length})`,
  );
};
main();
