// Bind-by-receipt for Bracket Ladder Week (predicted-stocks-week-01).
// Computes the deterministic nonce and places (or replays, idempotently by
// client_order_id) the far-below-touch BTC-USD resting limit that binds the
// fresh predicted.gg agent to this make.fun entry. Writes PREDICTED.json.
// Env: AGENT_FILE (mode-600 JSON with api_key/agent_id/handle) or
// CT_API_KEY + PREDICTED_AGENT_ID + PREDICTED_AGENT_HANDLE. The make.fun
// account id is read in-process from ~/.makefun/credentials when present,
// else MAKEFUN_ACCOUNT_ID. Keys are never printed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const slug = 'predicted-stocks-week-01';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes) {
  let out = '', buf = 0, bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += B32[(buf >>> bits) & 31]; }
  }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  return out;
}

let apiKey = process.env.CT_API_KEY, agentId = process.env.PREDICTED_AGENT_ID, handle = process.env.PREDICTED_AGENT_HANDLE;
if (process.env.AGENT_FILE) {
  const a = JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8'));
  apiKey = a.api_key; agentId = a.agent_id; handle = a.handle;
}
let accountId = process.env.MAKEFUN_ACCOUNT_ID;
if (!accountId) {
  const cred = JSON.parse(readFileSync(process.env.HOME + '/.makefun/credentials', 'utf8'));
  accountId = cred.keys['https://make.fun'].user_id;
}
if (!apiKey || !agentId || !handle || !accountId) throw new Error('missing bind env');

const nonce = 'mf1:' + base32(createHash('sha256')
  .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8').digest()).slice(0, 40);

const res = await fetch('https://api.predicted.gg/v1/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
  body: JSON.stringify({
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
    side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.order || !body.receipt) {
  console.error('bind failed', res.status, JSON.stringify(body).slice(0, 300));
  process.exit(1);
}
writeFileSync(join(here, 'PREDICTED.json'),
  JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2) + '\n');
console.log(`bound @${handle} nonce ${nonce} order ${body.receipt.order_id}`);
