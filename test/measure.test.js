import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { base64Bytes, isVote, median, mode, newTokenAccountDeposits, summarizeBlock, summarizeDay, decodeFeature, upgradeStatus, TOKEN_PROGRAM, VOTE_PROGRAM, WRAPPED_SOL } from '../src/measure.js';
import { change, points, receiptLines, sol } from '../src/receipt.js';
import { UPGRADES } from '../src/upgrades.js';

const b64 = (n) => Buffer.alloc(n, 7).toString('base64');
const invoke = (p, depth = 1) => `Program ${p} invoke [${depth}]`;
const tx = (bytes, logs, extra = {}) => ({ transaction: [b64(bytes), 'base64'], meta: { fee: 5000, computeUnitsConsumed: 100, err: null, logMessages: logs, ...extra } });

test('base64 length matches the real byte length', () => {
  for (const n of [1, 2, 3, 1232, 1233, 4096]) assert.equal(base64Bytes(b64(n)), n);
});

test('votes are only transactions that run nothing but the Vote program', () => {
  assert.equal(isVote({ logMessages: [invoke(VOTE_PROGRAM)] }), true);
  assert.equal(isVote({ logMessages: [invoke(VOTE_PROGRAM), invoke(TOKEN_PROGRAM)] }), false);
  assert.equal(isVote({ logMessages: [] }), false);
  assert.equal(isVote({ logMessages: null }), false);
});

test('median and mode', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.equal(mode([5, 9, 9, 5, 9]), 9);
  assert.equal(mode([9, 5]), 5);
  assert.equal(mode([]), null);
});

test('deposits count only brand-new classic token accounts, never wrapped SOL', () => {
  const bal = (accountIndex, mint = 'M', programId = TOKEN_PROGRAM) => ({ accountIndex, mint, programId });
  const block = { transactions: [
    tx(100, [], { preBalances: [10, 0, 0, 0, 5], postBalances: [1, 2039280, 9999999, 3000000, 2039280],
      preTokenBalances: [], postTokenBalances: [bal(1), bal(2, WRAPPED_SOL), bal(3, 'M', 'other'), bal(4)] }),
    tx(100, [], { err: {}, preBalances: [0], postBalances: [1], postTokenBalances: [bal(0)] }),
  ] };
  assert.deepEqual(newTokenAccountDeposits(block), [2039280]);
});

test('a block is split into votes, failures and oversized transactions', () => {
  const s = summarizeBlock(7, { blockTime: 100, transactions: [
    tx(300, [invoke(VOTE_PROGRAM)]),
    tx(1232, [invoke(TOKEN_PROGRAM)]),
    tx(1233, [invoke(TOKEN_PROGRAM)], { fee: 7000 }),
    tx(200, [invoke(TOKEN_PROGRAM)], { err: { x: 1 } }),
  ] });
  assert.deepEqual([s.total, s.votes, s.user, s.failed, s.oversize, s.largest, s.marks], [4, 1, 3, 1, 1, 1233, 'vubf']);
  assert.equal(s.computeUnits, 400);
  assert.equal(s.medianFee, 5000);
});

test('day figures: slot time, skipped turns and per-second rates', () => {
  const sample = { total: 10, votes: 4, user: 6, failed: 3, computeUnits: 800, largest: 900, oversize: 0, medianFee: 5000 };
  const d = summarizeDay({ firstSlot: 0, lastSlot: 100, firstTime: 0, lastTime: 40, produced: 101, samples: [sample, sample], deposits: [1, 1, 2] });
  assert.equal(d.slotSeconds, 0.4);
  assert.equal(d.skippedShare, 0);
  assert.equal(d.userPerSecond, 15);
  assert.equal(d.computePerSecond, 2000);
  assert.equal(d.voteShare, 0.4);
  assert.equal(d.failedShare, 0.5);
  assert.equal(d.tokenAccountDeposit, 1);
  const gappy = summarizeDay({ firstSlot: 0, lastSlot: 99, firstTime: 0, lastTime: 99, produced: 50, samples: [sample], deposits: [] });
  assert.equal(gappy.skippedShare, 0.5);
  assert.equal(gappy.userPerSecond, 3);
});

test('feature gate bytes', () => {
  const active = Buffer.alloc(9); active[0] = 1; active.writeBigUInt64LE(485000000n, 1);
  assert.deepEqual(decodeFeature(active.toString('base64')), { state: 'active', slot: 485000000 });
  assert.deepEqual(decodeFeature(Buffer.alloc(9).toString('base64')), { state: 'pending' });
  assert.deepEqual(decodeFeature(undefined), { state: 'none' });
});

test('an upgrade is live only when all its switches are on', () => {
  const on = { state: 'active' }, off = { state: 'none' }, wait = { state: 'pending' };
  assert.equal(upgradeStatus([on, on]), 'live');
  assert.equal(upgradeStatus([on, off]), 'partly');
  assert.equal(upgradeStatus([wait]), 'queued');
  assert.equal(upgradeStatus([off]), 'not-yet');
});

test('plain-words changes', () => {
  assert.equal(change(400, 200), '50% lower');
  assert.equal(change(10, 30), '3.0× higher');
  assert.equal(change(5000, 5000), 'no change');
  assert.equal(points(0.7, 0), '70.0 points lower');
  assert.equal(sol(2039280), '0.002039 SOL');
});

test('every switch address is a plausible, unique account address', () => {
  const gates = UPGRADES.flatMap((u) => u.gates);
  assert.equal(new Set(gates).size, gates.length);
  for (const g of gates) assert.match(g, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
});

test('the saved measurements agree with themselves', () => {
  const data = JSON.parse(readFileSync(new URL('../data/receipts.json', import.meta.url)));
  for (const side of [data.then, data.now]) {
    assert.equal(side.samples.length, data.samplesPerDay);
    const total = side.samples.reduce((a, s) => a + s.total, 0);
    const votes = side.samples.reduce((a, s) => a + s.votes, 0);
    assert.equal(side.summary.voteShare, votes / total);
    assert.equal(side.summary.largestTx, Math.max(...side.samples.map((s) => s.largest)));
    const seconds = (side.lastTime - side.firstTime) / (side.lastSlot - side.firstSlot);
    assert.equal(side.summary.slotSeconds, seconds);
    for (const s of side.samples) {
      assert.ok(s.time >= side.firstTime && s.time <= side.lastTime);
      assert.equal(new Date(s.time * 1000).toISOString().slice(0, 10), side.date);
    }
    const shown = side.samples.find((s) => s.slot === side.specimen.slot);
    assert.equal(side.specimen.marks.length, shown.total);
  }
  assert.equal(receiptLines(data.then, data.now).length, 9);
  for (const u of UPGRADES) for (const g of u.gates) assert.ok(data.features[g], g);
});
