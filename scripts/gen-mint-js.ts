/** v3.2.0 — generate the REAL on-device mint JS for a videoId so a
 *  REAL browser (agent-browser) can run the exact production algorithm.
 *  Run: npx tsx scripts/gen-mint-js.ts > /tmp/mint-JzIIbG79gSk.js */
import { potPlayerJs } from '../src/providers/arabic/youtubePot';
process.stdout.write(potPlayerJs('JzIIbG79gSk'));
