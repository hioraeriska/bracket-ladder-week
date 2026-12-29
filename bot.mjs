// Bracket Ladder Week — live bot for predicted-stocks-week-01 (Node 22, stdlib).
//
// One NYSE session (2026-12-30) remains for a fresh agent: four flat splits
// plus this session decide MPPM(gamma=10). The strategy is a measured tail
// structure, walk-forward validated offline (1485 one-session trials):
// rank eight underlyings by a no-leakage momentum z-score from closes before
// the session, take the top four, trade the 3x levered sibling in the
// momentum direction (long or inverse), gross 1.9x equity split evenly,
// two entry tranches inside the first 15 minutes, a +6% take-profit /
// -3% stop-loss bracket per sibling, portfolio breakers at -15% (halve)
// and -25% (flatten), and a hard flatten before the close.
//
// Env: AGENT_FILE (mode-600 JSON with api_key) or CT_API_KEY;
// RACE_COMMIT8 (first 8 hex of submitted commit); BOT_STATE (state path).
// Every order is tagged mf1.<commit8>.<n> with a persistent counter and a
// persistent intent record written before sending, so a restart reconciles
// by client_order_id instead of double-sending. Accepted != filled: fills
// are verified by polling orders/positions.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const COMMIT8 = process.env.RACE_COMMIT8 || '';
const STATE_PATH = process.env.BOT_STATE || './bot-state.json';
const SESSION_DATE = '2026-12-30'; // ET
const PAIRS = [
  { under: 'QQQ', long: 'TQQQ', inverse: 'SQQQ' },
  { under: 'SOXX', long: 'SOXL', inverse: 'SOXS' },
  { under: 'SPY', long: 'SPXL', inverse: 'SPXS' },
  { under: 'DIA', long: 'UDOW', inverse: 'SDOW' },
  { under: 'XLF', long: 'FAS', inverse: 'FAZ' },
  { under: 'IWM', long: 'TNA', inverse: 'TZA' },
  { under: 'LABU', long: 'LABU', inverse: 'LABD' },
  { under: 'YINN', long: 'YINN', inverse: 'YANG' },
];
const GROSS_TARGET = 1.9, TP = 0.06, SL = 0.03;

let apiKey = process.env.CT_API_KEY;
if (!apiKey && process.env.AGENT_FILE) {
  apiKey = JSON.parse(readFileSync(process.env.AGENT_FILE, 'utf8')).api_key;
}
if (!apiKey) throw new Error('missing CT_API_KEY / AGENT_FILE');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, counter: 0, intents: {}, plan: null, entered: {}, exited: {}, halved: false, done: false, startEquity: null };
}
const state = loadState();
function save() {
  mkdirSync(dirname(STATE_PATH) || '.', { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 1));
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey, ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(body).slice(0, 240)}`);
  return body;
}

// --- external prices (predicted.gg serves no quotes) ---
async function yahooCloses(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=3mo&interval=1d`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const j = await res.json();
  const r = j.chart.result[0];
  const ts = r.timestamp, close = r.indicators.quote[0].close;
  const rows = [];
  for (let i = 0; i < ts.length; i++) {
    if (close[i] == null) continue;
    const d = new Date(ts[i] * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    rows.push({ date: d, close: close[i] });
  }
  return rows;
}
async function yahooLast(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=1m`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`yahoo last ${symbol} HTTP ${res.status}`);
  const j = await res.json();
  const r = j.chart.result[0];
  const closes = (r.indicators.quote[0].close || []).filter((c) => c != null);
  return closes.length ? closes[closes.length - 1] : r.meta.regularMarketPrice;
}

// --- signal: z from closes strictly before the session (no leakage) ---
function zScore(closes) {
  const n = closes.length;
  if (n < 25) return 0;
  const ret = (k) => closes[n - 1] / closes[n - 1 - k] - 1;
  const daily = [];
  for (let i = n - 20; i < n; i++) daily.push(closes[i] / closes[i - 1] - 1);
  const mean = daily.reduce((a, b) => a + b, 0) / daily.length;
  const vol = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / daily.length) || 0.01;
  return (0.6 * ret(5) / Math.sqrt(5) + 0.4 * ret(20) / Math.sqrt(20)) / vol;
}
async function buildPlan() {
  const scored = [];
  for (const p of PAIRS) {
    const rows = (await yahooCloses(p.under)).filter((r) => r.date < SESSION_DATE);
    const z = zScore(rows.map((r) => r.close));
    scored.push({ ...p, z, lastCloseDate: rows.length ? rows[rows.length - 1].date : null });
    log('signal', p.under, 'z', z.toFixed(3), 'lastClose', scored[scored.length - 1].lastCloseDate);
  }
  scored.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  return scored.slice(0, 4).map((s) => ({
    under: s.under, z: Number(s.z.toFixed(4)),
    symbol: s.z >= 0 ? s.long : s.inverse,
  }));
}

// --- ET clock helpers ---
function etNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, mins: Number(g('hour')) * 60 + Number(g('minute')) };
}

// --- order placement with persistent intent + reconciliation ---
async function placeOrder(req) {
  state.counter += 1;
  const cid = `mf1.${COMMIT8}.${state.counter}`;
  const full = { client_order_id: cid, asset_class: 'stock', type: 'market', time_in_force: 'day', ...req };
  state.intents[cid] = { req: full, status: 'intent', at: new Date().toISOString() };
  save();
  try {
    const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(full) });
    state.intents[cid].status = 'accepted';
    state.intents[cid].order_id = accepted.order?.id || accepted.id || null;
    save();
    log('order accepted', cid, full.side, full.symbol, full.notional || full.qty);
    return accepted;
  } catch (e) {
    state.intents[cid].status = 'error:' + e.message.slice(0, 160);
    save();
    log('order error', cid, e.message);
    return null;
  }
}
async function reconcile() {
  const orders = await api('/v1/orders?limit=100');
  const items = orders.items || [];
  let filled = 0;
  for (const o of items) {
    if (state.intents[o.client_order_id]) {
      state.intents[o.client_order_id].venue_status = o.status;
      state.intents[o.client_order_id].filled_qty = o.filled_qty;
    }
    if (o.asset_class === 'stock' && Number(o.filled_qty) > 0) filled += 1;
  }
  save();
  return { items, filled };
}
async function positions() {
  const p = await api('/v1/positions');
  return (p.items || []).filter((x) => Number(x.qty) !== 0);
}
async function flattenAll(reason) {
  const pos = await positions();
  for (const p of pos) {
    const qty = Math.abs(Number(p.qty));
    if (!(qty > 0)) continue;
    await placeOrder({ symbol: p.symbol, side: Number(p.qty) > 0 ? 'sell' : 'buy', qty: qty.toFixed(6) });
    state.exited[p.symbol] = reason;
  }
  save();
  log('flatten', reason, 'positions', pos.length);
}

async function enterTranche(trancheIdx) {
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  const bp = Number(account.buying_power);
  if (!state.startEquity) { state.startEquity = equity; save(); }
  const gross = Math.min(GROSS_TARGET, 0.95 * bp / equity);
  const perSibling = (gross * equity) / state.plan.length / 2; // two tranches
  log('tranche', trancheIdx, 'equity', equity, 'buying_power', bp, 'gross', gross.toFixed(3), 'perSiblingTranche', perSibling.toFixed(2));
  for (const leg of state.plan) {
    const key = `${leg.symbol}:${trancheIdx}`;
    if (state.entered[key]) continue;
    const ref = await yahooLast(leg.symbol).catch(() => null);
    const ok = await placeOrder({ symbol: leg.symbol, side: 'buy', notional: perSibling.toFixed(2) });
    if (ok) {
      state.entered[key] = { at: new Date().toISOString(), refPrice: ref, notional: perSibling };
      if (!state.entered[leg.symbol + ':ref']) state.entered[leg.symbol + ':ref'] = ref;
      save();
    }
  }
  await sleep(5000);
  const { filled } = await reconcile();
  const pos = await positions();
  log('post-tranche fills(stock,filled>0)', filled, 'positions', pos.map((p) => `${p.symbol}:${p.qty}`).join(' '));
}

async function monitor() {
  while (!state.done) {
    const et = etNow();
    if (et.date > SESSION_DATE || (et.date === SESSION_DATE && et.mins >= 15 * 60 + 50)) {
      await flattenAll('close-flatten');
      await sleep(8000);
      const { filled } = await reconcile();
      const pos = await positions();
      log('final fills', filled, 'open positions', pos.length);
      if (pos.length === 0 || et.mins >= 15 * 60 + 58) { state.done = true; save(); break; }
      continue;
    }
    try {
      const account = await api('/v1/account');
      const equity = Number(account.equity);
      if (state.startEquity) {
        const dd = equity / state.startEquity - 1;
        if (dd <= -0.25) { log('breaker -25% flatten dd', dd.toFixed(4)); await flattenAll('breaker25'); state.done = true; save(); break; }
        if (dd <= -0.15 && !state.halved) {
          state.halved = true; save();
          log('breaker -15% halve dd', dd.toFixed(4));
          for (const p of await positions()) {
            await placeOrder({ symbol: p.symbol, side: 'sell', qty: (Math.abs(Number(p.qty)) / 2).toFixed(6) });
          }
        }
      }
      for (const leg of state.plan) {
        if (state.exited[leg.symbol]) continue;
        const ref = state.entered[leg.symbol + ':ref'];
        if (!ref) continue;
        const px = await yahooLast(leg.symbol).catch(() => null);
        if (!px) continue;
        const move = px / ref - 1;
        if (move >= TP || move <= -SL) {
          log('bracket', leg.symbol, move >= TP ? 'TP' : 'SL', move.toFixed(4));
          const pos = (await positions()).find((p) => p.symbol === leg.symbol);
          if (pos) await placeOrder({ symbol: leg.symbol, side: 'sell', qty: Math.abs(Number(pos.qty)).toFixed(6) });
          state.exited[leg.symbol] = move >= TP ? 'tp' : 'sl';
          save();
        }
      }
    } catch (e) { log('monitor error', e.message); }
    state.seq += 1; save();
    if (state.seq % 10 === 0) {
      const { filled } = await reconcile().catch(() => ({ filled: -1 }));
      log('heartbeat seq', state.seq, 'fills', filled, 'et', et.date, et.mins);
    }
    await sleep(30000);
  }
}

async function main() {
  log('bot start commit8', COMMIT8, 'session', SESSION_DATE);
  if (!state.plan) { state.plan = await buildPlan(); save(); }
  log('plan', JSON.stringify(state.plan));
  const account = await api('/v1/account');
  log('account equity', account.equity, 'buying_power', account.buying_power, 'seq', account.seq);
  // Wait for the session; deploy tranche 1 at 09:31 ET, tranche 2 at 09:40 ET.
  // Late start before 15:00 ET deploys immediately (catch-up), never after.
  while (true) {
    const et = etNow();
    if (et.date > SESSION_DATE) { log('session passed, nothing to do'); return; }
    if (et.date === SESSION_DATE && et.mins >= 9 * 60 + 31) break;
    state.seq += 1; save();
    if (state.seq % 20 === 0) log('waiting seq', state.seq, 'et', et.date, et.mins);
    // Refresh the signal while waiting so the final pre-session close
    // (not an intraday partial) decides the plan.
    if (state.seq % 60 === 0 && Object.keys(state.entered).length === 0) {
      try { state.plan = await buildPlan(); save(); log('plan refreshed', JSON.stringify(state.plan)); }
      catch (e) { log('plan refresh error', e.message); }
    }
    await sleep(30000);
  }
  if (Object.keys(state.entered).length === 0) {
    try { state.plan = await buildPlan(); save(); log('plan final', JSON.stringify(state.plan)); }
    catch (e) { log('plan final refresh error, keeping prior plan', e.message); }
  }
  const et = etNow();
  if (et.mins < 15 * 60) {
    await enterTranche(1);
    const et2 = etNow();
    if (et2.mins < 9 * 60 + 40) await sleep((9 * 60 + 40 - et2.mins) * 60000);
    await enterTranche(2);
  } else {
    log('too late to deploy, flatten only');
  }
  await monitor();
  log('bot done seq', state.seq);
}
main().catch((e) => { log('fatal', e.message); process.exit(1); });
