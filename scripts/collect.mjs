// Measure one full UTC day, and the same day a year earlier, straight from the chain.
// Usage: node scripts/collect.mjs [now-date] [samples]   e.g. node scripts/collect.mjs 2026-12-24 96
// Every RPC answer that is reused (day boundaries, the day's block list, opened blocks) is kept in .cache/,
// so an interrupted run carries on where it stopped.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { summarizeBlock, summarizeDay, newTokenAccountDeposits, decodeFeature } from '../src/measure.js';
import { UPGRADES } from '../src/upgrades.js';

const RPC = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const nowDate = process.argv[2] || yesterday;
const SAMPLES = Number(process.argv[3] || 96);
const thenDate = `${Number(nowDate.slice(0, 4)) - 1}${nowDate.slice(4)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19) + 'Z';
const log = (...args) => console.log(stamp(), ...args);
const cacheUrl = (name) => new URL(`../.cache/${name}`, import.meta.url);
const readCache = (name) => readFile(cacheUrl(name), 'utf8').then(JSON.parse, () => null);
async function writeCache(name, value) {
  await mkdir(new URL('../.cache/', import.meta.url), { recursive: true });
  await writeFile(cacheUrl(name), JSON.stringify(value));
}

let calls = 0;
async function rpc(method, params, tries = 8) {
  for (let i = 0; ; i++) {
    calls++;
    try {
      const res = await fetch(RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        // A day-sized getBlocks can take a while; anything past this is retried in smaller pieces below.
        signal: AbortSignal.timeout(method === 'getBlocks' ? 60000 : 30000),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { retryAfter: Number(res.headers.get('retry-after')) });
      const json = await res.json();
      if (json.error) throw Object.assign(new Error(json.error.message), { code: json.error.code });
      if (method === 'getBlock' && !json.result) throw new Error('block not returned');
      return json.result;
    } catch (err) {
      // -32007 and -32009 mean the slot was skipped: not worth retrying.
      if (err.code === -32007 || err.code === -32009 || i >= tries) throw err;
      const wait = Math.max((err.retryAfter || 0) * 1000, Math.min(20000, 1500 * (i + 1)));
      log(`retry ${i + 1}/${tries} ${method} ${JSON.stringify(params).slice(0, 70)}: ${err.message}; waiting ${wait} ms`);
      await sleep(wait);
    }
  }
}

/** First produced block at or after a slot: [slot, blockTime]. */
async function blockAtOrAfter(slot) {
  const [found] = await rpc('getBlocksWithLimit', [slot, 1]);
  return [found, await rpc('getBlockTime', [found])];
}

/** First produced slot whose time is at or after `time`. Interpolation search, halved every third step. */
async function firstSlotAt(time, head, headTime) {
  // Start from a window of about a week of slots around the target instead of the whole chain history.
  const back = Math.ceil(((headTime - time) / 0.15) + 1_000_000);
  let lo = Math.max(0, head - back), hi = head;
  let [loSlot, loTime] = await blockAtOrAfter(lo), hiTime = headTime;
  lo = loSlot;
  if (!(loTime < time && hiTime >= time)) throw new Error(`search window does not bracket ${time}`);
  for (let step = 1; (await blockAtOrAfter(lo + 1))[0] !== hi; step++) {
    const share = step % 3 === 0 ? 0.5 : (time - loTime) / (hiTime - loTime);
    const guess = Math.min(hi - 1, Math.max(lo + 1, Math.round(lo + share * (hi - lo))));
    const [s, t] = await blockAtOrAfter(guess);
    log(`  search step ${step}: window ${lo}..${hi}, slot ${s} at ${t} (target ${time})`);
    // s is produced. If its time is before the target, every slot up to s is too; otherwise the answer is at or before s.
    if (t < time) { lo = Math.max(guess, s); loTime = t; }
    else if (s < hi) { hi = s; hiTime = t; }
    // s === hi: everything from guess up to hi was skipped, so the window cannot shrink from this guess.
    else if (step % 3 !== 0) continue;
    if (step > 200) throw new Error('search did not converge');
  }
  // hi is produced with time >= target, and lo < hi has time < target, so hi is the answer.
  return hi;
}

/** Produced slots from `from` to `to`, inclusive, in pieces small enough for the public server. */
async function producedBlocks(from, to) {
  const blocks = [];
  for (let size = 50_000, start = from; start <= to;) {
    const end = Math.min(start + size - 1, to);
    try {
      for (const s of await rpc('getBlocks', [start, end], 3)) blocks.push(s);
      start = end + 1;
    } catch (err) {
      if (size <= 5_000) throw err;
      size = Math.floor(size / 2);
      log(`getBlocks ${start}..${end} failed (${err.message}); retrying in pieces of ${size}`);
    }
  }
  return blocks;
}

async function dayBounds(date, head, headTime) {
  const cached = await readCache(`bounds-${date}.json`);
  if (cached) { log(date, 'boundaries from cache', cached); return cached; }
  const start = Date.parse(`${date}T00:00:00Z`) / 1000;
  const firstSlot = await firstSlotAt(start, head, headTime);
  const nextSlot = await firstSlotAt(start + 86400, head, headTime);
  const blocks = await producedBlocks(firstSlot, nextSlot - 1);
  const lastSlot = blocks.at(-1);
  const bounds = {
    firstSlot, lastSlot, produced: blocks.length,
    firstTime: await rpc('getBlockTime', [firstSlot]),
    lastTime: await rpc('getBlockTime', [lastSlot]),
  };
  // Check the boundaries really are the edges of the UTC day.
  const before = (await producedBlocks(firstSlot - 100, firstSlot - 1)).at(-1);
  const beforeTime = await rpc('getBlockTime', [before]);
  const nextTime = await rpc('getBlockTime', [(await blockAtOrAfter(nextSlot))[0]]);
  if (!(beforeTime < start && bounds.firstTime >= start && bounds.lastTime < start + 86400 && nextTime >= start + 86400)) {
    throw new Error(`${date}: boundary check failed ${JSON.stringify({ beforeTime, ...bounds, nextTime })}`);
  }
  if (blocks[0] !== firstSlot) throw new Error(`${date}: first slot ${firstSlot} was not produced`);
  await writeCache(`bounds-${date}.json`, bounds);
  await writeCache(`blocks-${date}.json`, blocks);
  log(date, 'boundaries', bounds);
  return bounds;
}

async function measureDay(date, head, headTime) {
  const { firstSlot, lastSlot, firstTime, lastTime, produced } = await dayBounds(date, head, headTime);
  let blocks = await readCache(`blocks-${date}.json`);
  if (!blocks) {
    blocks = await producedBlocks(firstSlot, lastSlot);
    await writeCache(`blocks-${date}.json`, blocks);
  }
  if (blocks.length !== produced || blocks[0] !== firstSlot || blocks.at(-1) !== lastSlot) throw new Error(`${date}: block list does not match boundaries`);

  const samples = [];
  const deposits = [];
  let opened = 0;
  for (let i = 0; i < SAMPLES; i++) {
    // Evenly spaced across the produced blocks, so anyone can pick the same ones.
    const slot = blocks[Math.floor(((i + 0.5) * blocks.length) / SAMPLES)];
    let entry = await readCache(`${slot}.json`);
    if (!entry) {
      const block = await rpc('getBlock', [slot, { encoding: 'base64', transactionDetails: 'full', maxSupportedTransactionVersion: 1, rewards: false }]);
      entry = { summary: summarizeBlock(slot, block), deposits: newTokenAccountDeposits(block) };
      await writeCache(`${slot}.json`, entry);
      opened++;
      await sleep(350);
    }
    samples.push(entry.summary);
    for (const d of entry.deposits) deposits.push(d);
    if (i % 12 === 11) log(date, `${i + 1}/${SAMPLES} blocks (${opened} newly opened, ${calls} RPC calls so far)`);
  }
  const summary = summarizeDay({ firstSlot, lastSlot, firstTime, lastTime, produced: blocks.length, samples, deposits });

  // The block shown on screen: the one with the median number of user transactions.
  const specimen = [...samples].sort((a, b) => a.user - b.user)[samples.length >> 1];
  return {
    date, firstSlot, lastSlot, firstTime, lastTime, summary,
    specimen: { slot: specimen.slot, time: specimen.time, marks: specimen.marks },
    samples: samples.map(({ marks, ...rest }) => rest),
  };
}

const head = await rpc('getSlot', [{ commitment: 'finalized' }]);
const headTime = await rpc('getBlockTime', [head]);
log('head', head, headTime);
const then = await measureDay(thenDate, head, headTime);
const now = await measureDay(nowDate, head, headTime);

const gates = [...new Set(UPGRADES.flatMap((u) => u.gates))];
const accounts = (await rpc('getMultipleAccounts', [gates, { encoding: 'base64' }])).value;
const features = {};
for (const [i, gate] of gates.entries()) {
  const f = decodeFeature(accounts[i]?.data?.[0]);
  if (f.state === 'active') f.time = await rpc('getBlockTime', [(await blockAtOrAfter(f.slot))[0]]);
  features[gate] = f;
  log('gate', gate, JSON.stringify(f));
}

await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(
  new URL('../data/receipts.json', import.meta.url),
  JSON.stringify({ measuredAt: new Date().toISOString(), rpc: RPC, samplesPerDay: SAMPLES, then, now, features }),
);
log('then', then.summary);
log('now', now.summary);
log('done,', calls, 'RPC calls');
