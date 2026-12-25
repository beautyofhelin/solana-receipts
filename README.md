# Solana Receipts

Solana promised faster and cheaper. This page puts two days side by side, 24 December 2025 and 24 December 2026, and measures what actually changed, straight from the chain. Under that, it checks the on-chain switches (feature gates) for a set of promised upgrades and shows which ones are really on.

It's a static page: plain HTML, CSS and JavaScript, no build step, no wallet, no token.

## What's on the page

- **One block, then and now.** One real block from each day, drawn as squares, one per transaction. Votes, failed transactions and transactions bigger than the old 1,232-byte limit get their own colours. The two blocks fill at the average pace measured for their day. You can pause it, slow it down, or hide the votes.
- **The receipt.** Nine lines comparing the two days: average slot time, the deposit for a token account, the share of transactions that were validator votes, the largest transaction seen, compute used per second, non-vote transactions per second, failed transactions, slots with no block, and the middle fee.
- **Promised. Is it switched on?** Each upgrade gets a stamp read from its feature gate accounts. "Check the switches now" reads them again from your browser.
- **Right now, from your browser.** Your browser asks a public RPC for the current average slot time, the deposit for a 165-byte token account, and the gap between the newest block and the newest final block.
- **How this was measured.** The method, the limits, the two blocks drawn above, and sources.

## Running it

You need Node 20 or newer. There's nothing to install.

```bash
npm run serve        # http://localhost:8080
npm test             # checks the data logic and the saved measurements
npm run collect      # measures yesterday and the same day a year earlier again
```

Open the page through the server, not as a file, because it loads `data/receipts.json` with `fetch`.

`npm run collect` takes two optional arguments: the later date and how many blocks to sample per day (default 96). For example `node scripts/collect.mjs 2026-12-24 96`. It uses `https://api.mainnet-beta.solana.com` unless you set `RPC_URL`. That public server is rate limited, so the script waits and retries, writes progress and retries to the console, and keeps what it has already fetched in `.cache/`. If a run stops, start it again and it carries on from the cache.

## Method

- **Day boundaries.** A day is a full UTC day. The first slot of the day is the first produced block whose block time is at or after 00:00:00 UTC, found with an interpolation search. The end is the first slot of the next day. Both edges are checked against the neighbouring blocks.
- **Average slot time.** The block time of the last block of the day minus the block time of the first, divided by the number of slots between them. Skipped slots count, so this is the average slot time. Block times are whole seconds estimated by validators.
- **Skipped slots.** Every slot in the day is counted with `getBlocks`. A slot missing from that list is a skipped slot.
- **Block contents.** 96 blocks per day, picked at even spacing across the produced blocks, so anyone can pick the same ones. Everything about block contents is an average over those 96 blocks, not over the whole day. "Largest transaction seen" is the largest in the sample.
- **Votes.** A transaction counts as a vote when the only program it runs is the Vote program, judged from its logs.
- **Failed transactions.** The share of non-vote transactions whose result was an error.
- **Compute.** Compute units actually used by the transactions in the sampled blocks, votes included, scaled to a per-second rate.
- **Transaction size.** The size in bytes of the serialized transaction. Anything over 1,232 bytes is marked as too big for the old limit.
- **Deposit.** The lamports actually paid for brand-new classic token accounts (165 bytes) in the sampled blocks. The most common amount is shown. Wrapped SOL accounts are left out.
- **Fee.** The median fee of non-vote transactions in each sampled block, then the median of those. Tips paid separately to block builders are not included.
- **Switches.** A feature account starts with a flag byte. If the flag is 1, the next 8 bytes are the activation slot. An account that doesn't exist means the switch was never turned on. An upgrade counts as live only when all of its switches are on. Switch addresses come from [Agave's feature list](https://github.com/anza-xyz/agave/blob/master/feature-set/src/lib.rs).
- **Shown block.** The picture of each day uses the sampled block with the median number of non-vote transactions.

## Limits

- Two single days can't speak for two whole years. Traffic moves with the market, so per-second activity says as much about demand as about capacity.
- Block contents come from a sample of 96 blocks per day.
- Not every change on the receipt was caused by an upgrade.
- A switch that is on shows that a rule is active. It doesn't show how much apps use it. Some switches, such as the slot-time steps, take effect one epoch after activation, so the date shown is when the switch turned on.
- The live "newest to final" gap is a rough reading through one public server. It isn't a wallet's confirmation time.
- The live readings use [PublicNode's free Solana RPC](https://solana.publicnode.com/), which allows at most 10 accounts per `getMultipleAccounts` call, so the page asks in batches of 10.

## Files

- `index.html`, `styles.css`: the page.
- `src/app.js`: draws the page and does the live readings.
- `src/measure.js`: turns raw RPC answers into numbers.
- `src/receipt.js`: turns the saved numbers into the receipt lines.
- `src/upgrades.js`: the upgrades and their feature gate addresses.
- `scripts/collect.mjs`: collects the measurements into `data/receipts.json`.
- `scripts/serve.mjs`: a small local server.
- `test/measure.test.js`: tests.
- `data/receipts.json`: the saved measurements the page shows.

## License

MIT. By beautyofhelin. An independent project, not affiliated with or endorsed by the Solana Foundation.
