// Turns the saved measurements into the printed lines. Kept separate from the page so it can be tested.
const nf = (digits) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const int = (v) => nf(0).format(v);
export const fixed = (v, d) => nf(d).format(v);
export const percent = (v, d = 1) => `${fixed(v * 100, d)}%`;
export const sol = (lamports) => `${fixed(lamports / 1e9, 6)} SOL`;
export const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Plain-words change from a to b, e.g. "46% lower". */
export function change(a, b) {
  if (a === b) return 'no change';
  if (!a) return 'new';
  const r = (b - a) / a;
  if (Math.abs(r) < 0.005) return 'about the same';
  if (r >= 1) return `${fixed(b / a, 1)}× higher`;
  return `${fixed(Math.abs(r) * 100, 0)}% ${r > 0 ? 'higher' : 'lower'}`;
}

/** Change between two shares, in percentage points. */
export function points(a, b) {
  const d = (b - a) * 100;
  if (Math.abs(d) < 0.05) return 'about the same';
  return `${fixed(Math.abs(d), 1)} points ${d > 0 ? 'higher' : 'lower'}`;
}

export function receiptLines(then, now) {
  const a = then.summary, b = now.summary;
  const line = (id, label, key, format, note, diff = change) => ({
    id, label, note, then: format(a[key]), now: format(b[key]), change: diff(a[key], b[key]),
  });
  return [
    line('slot', 'Average slot time', 'slotSeconds', (v) => `${fixed(v * 1000, 0)} ms`, 'Whole day: time from the first block to the last, divided by the slots between them, skipped slots included.'),
    line('deposit', 'Deposit for one token account', 'tokenAccountDeposit', sol, 'The deposit is (165 + 128) bytes × the rent rate per byte: 6,960 lamports then, 2,575 now. It is locked, and paid back if the account is closed. This is not the transaction fee.'),
    line('votes', 'Share of transactions that were validator votes', 'voteShare', (v) => percent(v), 'Validator votes used to be transactions inside blocks. Under Alpenglow, votes are no longer sent as transactions.', points),
    line('size', 'Largest transaction seen', 'largestTx', (v) => `${int(v)} bytes`, 'The old limit was 1,232 bytes. The v1 format allows up to 4,096.'),
    line('compute', 'Compute used per second', 'computePerSecond', (v) => `${fixed(v / 1e6, 1)} M units`, 'Compute units used by all transactions, votes included. Last year’s votes were many but used little compute each.'),
    line('tps', 'Non-vote transactions per second', 'userPerSecond', (v) => int(v), 'Every transaction except validator votes, bots included. This follows demand too.'),
    line('failed', 'Transactions that failed', 'failedShare', (v) => percent(v), 'Share of non-vote transactions. A failed one still pays its fee.', points),
    line('skipped', 'Turns with no block', 'skippedShare', (v) => percent(v, 2), 'Share of slots where no block was produced.', points),
    line('fee', 'Middle fee paid', 'medianFee', (v) => `${int(Math.round(v))} lamports`, 'Middle fee of non-vote transactions. The base fee is 5,000 lamports; the rest is the priority fee. A lamport is a billionth of a SOL.'),
  ];
}
