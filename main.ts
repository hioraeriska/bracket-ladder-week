// Bracket Ladder Week — sandbox entrypoint (Node 22, stdlib only).
// Validates the bind file handle, then copies PREDICTED.json to the output dir.
// Live trading runs outside the sandbox via bot.mjs; no network or secrets here.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const src = join(botDir, 'PREDICTED.json');
const parsed = JSON.parse(readFileSync(src, 'utf8'));
if (parsed.handle !== 'bracket-ladder-equities') {
  console.error('unexpected agent handle in PREDICTED.json');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
copyFileSync(src, join(outDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied for bracket-ladder-equities');
// Scoring reads only /output/PREDICTED.json; the signed receipt inside binds
// this entry to the fresh predicted.gg agent that bot.mjs trades live.
