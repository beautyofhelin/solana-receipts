// Pure functions that turn raw RPC answers into the numbers on the page.
export const VOTE_PROGRAM = 'Vote111111111111111111111111111111111111111';
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** The largest transaction, in bytes, that fit in one network packet before v1 transactions. */
export const OLD_TX_LIMIT = 1232;

/** Byte length of a base64 string, without decoding it. */
export function base64Bytes(text) {
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - pad;
}

/** A vote transaction runs the Vote program and nothing else (read from its logs). */
export function isVote(meta) {
  let seen = false;
  for (const line of meta?.logMessages ?? []) {
    const match = /^Program (\w{32,44}) invoke \[\d+\]$/.exec(line);
    if (!match) continue;
    if (match[1] !== VOTE_PROGRAM) return false;
    seen = true;
  }
  return seen;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Deposits paid for brand-new classic token accounts (165 bytes) seen in a block. */
export function newTokenAccountDeposits(block) {
  const found = [];
  for (const { meta } of block.transactions) {
    if (!meta || meta.err) continue;
    const existed = new Set((meta.preTokenBalances ?? []).map((b) => b.accountIndex));
    for (const b of meta.postTokenBalances ?? []) {
      const i = b.accountIndex;
      if (b.programId !== TOKEN_PROGRAM || b.mint === WRAPPED_SOL || existed.has(i)) continue;
      if (meta.preBalances[i] === 0 && meta.postBalances[i] > 0) found.push(meta.postBalances[i]);
    }
  }
  return found;
}

/** Most frequent value; ties go to the smaller one. */
export function mode(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = null;
  for (const [v, n] of counts) {
    if (best === null || n > counts.get(best) || (n === counts.get(best) && v < best)) best = v;
  }
  return best;
}

export function summarizeBlock(slot, block) {
  let votes = 0, failed = 0, computeUnits = 0, largest = 0, oversize = 0;
  const fees = [];
  const marks = [];
  for (const tx of block.transactions) {
    const vote = isVote(tx.meta);
    const bytes = base64Bytes(tx.transaction[0]);
    computeUnits += tx.meta?.computeUnitsConsumed ?? 0;
    if (vote) { votes++; marks.push('v'); continue; }
    largest = Math.max(largest, bytes);
    fees.push(tx.meta?.fee ?? 0);
    const big = bytes > OLD_TX_LIMIT;
    if (big) oversize++;
    if (tx.meta?.err) { failed++; marks.push('f'); } else marks.push(big ? 'b' : 'u');
  }
  const user = block.transactions.length - votes;
  return {
    slot,
    time: block.blockTime,
    total: block.transactions.length,
    votes,
    user,
    failed,
    computeUnits,
    largest,
    oversize,
    medianFee: median(fees),
    marks: marks.join(''),
  };
}

/** Roll one day of measurements up into the figures that are printed. */
export function summarizeDay({ firstSlot, lastSlot, firstTime, lastTime, produced, samples, deposits }) {
  const slots = lastSlot - firstSlot + 1;
  const sum = (key) => samples.reduce((a, s) => a + s[key], 0);
  const total = sum('total');
  const user = sum('user');
  const slotSeconds = (lastTime - firstTime) / (lastSlot - firstSlot);
  return {
    slots,
    produced,
    skippedShare: (slots - produced) / slots,
    slotSeconds,
    userPerBlock: user / samples.length,
    userPerSecond: user / samples.length / (slotSeconds / (produced / slots)),
    voteShare: total ? sum('votes') / total : 0,
    failedShare: user ? sum('failed') / user : 0,
    computePerBlock: sum('computeUnits') / samples.length,
    computePerSecond: sum('computeUnits') / samples.length / (slotSeconds / (produced / slots)),
    largestTx: Math.max(...samples.map((s) => s.largest)),
    oversizeShare: user ? sum('oversize') / user : 0,
    medianFee: median(samples.map((s) => s.medianFee).filter((v) => v !== null)),
    tokenAccountDeposit: mode(deposits),
    depositsSeen: deposits.length,
  };
}

/** A feature account is 1 flag byte plus, when activated, the slot as a little-endian u64. */
export function decodeFeature(base64) {
  if (!base64) return { state: 'none' };
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (bytes[0] !== 1 || bytes.length < 9) return { state: 'pending' };
  let slot = 0n;
  for (let i = 8; i >= 1; i--) slot = (slot << 8n) | BigInt(bytes[i]);
  return { state: 'active', slot: Number(slot) };
}

/** An upgrade is live only when every one of its switches is on. */
export function upgradeStatus(features) {
  const on = features.filter((f) => f.state === 'active').length;
  if (on === features.length) return 'live';
  if (on > 0) return 'partly';
  return features.some((f) => f.state === 'pending') ? 'queued' : 'not-yet';
}
