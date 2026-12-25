import { decodeFeature, upgradeStatus } from './measure.js';
import { UPGRADES } from './upgrades.js';
import { receiptLines, day, fixed, int, sol } from './receipt.js';

const LIVE_RPC = 'https://solana-rpc.publicnode.com';
const COLORS = { u: '#14f195', f: '#ff5d73', b: '#ffd166', v: '#4a5270' };
const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

async function rpc(method, params = []) {
  const res = await fetch(LIVE_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const view = { playing: !reduced.matches, slow: false, hideVotes: false };
let data;

// ---------- the two blocks ----------
const panels = [...document.querySelectorAll('.chain')];

function draw(panel, progress = 1) {
  const side = data[panel.dataset.side];
  const canvas = $('canvas', panel);
  const width = canvas.clientWidth;
  const cell = width < 420 ? 7 : 10;
  const cols = Math.floor(width / cell);
  // Both canvases get the height of the fuller block, so the squares compare fairly.
  const most = Math.max(data.then.specimen.marks.length, data.now.specimen.marks.length);
  const height = Math.ceil(most / cols) * cell;
  const scale = devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.style.height = `${height}px`;
  }
  const g = canvas.getContext('2d');
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, width, height);
  // Non-vote transactions first, votes last: the grey tail is what left the block.
  const order = { b: 0, u: 1, f: 2, v: 3 };
  const marks = [...side.specimen.marks].sort((a, b) => order[a] - order[b]).filter((m) => !(view.hideVotes && m === 'v'));
  const shown = Math.ceil(marks.length * progress);
  for (let i = 0; i < shown; i++) {
    g.fillStyle = COLORS[marks[i]];
    g.fillRect((i % cols) * cell, Math.floor(i / cols) * cell, cell - 2, cell - 2);
  }
}

let clock = 0, last = null, frame = null;
function tick(now) {
  clock += last === null ? 0 : Math.min(now - last, 100) / (view.slow ? 5 : 1);
  last = now;
  for (const panel of panels) {
    const period = data[panel.dataset.side].summary.slotSeconds * 1000;
    // Each block fills during the first 70% of its slot, then stays until the next one.
    draw(panel, Math.min(1, (clock % period) / (period * 0.7)));
    $('.count b', panel).textContent = int(Math.floor(clock / period) + 1);
  }
  frame = requestAnimationFrame(tick);
}

function run() {
  cancelAnimationFrame(frame);
  last = null;
  if (view.playing) frame = requestAnimationFrame(tick);
  else panels.forEach((p) => draw(p));
  $('#play').textContent = view.playing ? 'Pause' : 'Play';
}

function setupBlocks() {
  for (const panel of panels) {
    const side = data[panel.dataset.side];
    const marks = side.specimen.marks;
    const votes = [...marks].filter((m) => m === 'v').length;
    $('.date', panel).textContent = day(side.date);
    $('.beat', panel).textContent = `a block every ${fixed(side.summary.slotSeconds, 2)} s`;
    $('canvas', panel).setAttribute('aria-label', `${day(side.date)}: a block with ${int(marks.length)} transactions, ${int(votes)} of them validator votes.`);
    $('.count', panel).replaceChildren(
      el('span', { textContent: `${int(marks.length - votes)} non-vote, ${int(votes)} votes` }),
      el('span', {}, 'Blocks since you started watching: ', el('b', { textContent: '0' })),
    );
  }
  $('#play').onclick = () => { view.playing = !view.playing; $('#play').setAttribute('aria-pressed', String(!view.playing)); run(); };
  $('#slow').onclick = (e) => { view.slow = !view.slow; e.target.setAttribute('aria-pressed', String(view.slow)); };
  $('#votes').onclick = (e) => {
    view.hideVotes = !view.hideVotes;
    e.target.setAttribute('aria-pressed', String(view.hideVotes));
    e.target.textContent = view.hideVotes ? 'Show validator votes' : 'Hide validator votes';
    if (!view.playing) panels.forEach((p) => draw(p));
  };
  addEventListener('resize', () => { if (!view.playing) panels.forEach((p) => draw(p)); });
  reduced.addEventListener('change', () => { view.playing = !reduced.matches; run(); });
  run();
}

// ---------- the receipt ----------
function setupReceipt() {
  const lines = receiptLines(data.then, data.now);
  $('#paper-dates').textContent = `${day(data.then.date)} → ${day(data.now.date)}`;
  $('#lines').replaceChildren(...lines.map((l) => el('li', {},
    el('h3', { textContent: l.label }),
    el('p', { className: 'values' },
      el('span', { className: 'was' }, el('small', { textContent: 'was' }), l.then),
      el('span', { className: 'is' }, el('small', { textContent: 'now' }), l.now)),
    el('p', { className: 'delta', textContent: l.change }),
    el('p', { className: 'note', textContent: l.note }),
  )));
  $('#paper-foot').textContent = `Read from the chain on ${day(data.measuredAt.slice(0, 10))}. ${data.samplesPerDay} blocks opened per day.`;

  const pick = (id) => lines.find((l) => l.id === id);
  $('#headline').replaceChildren(...[['slot', 'average slot time'], ['deposit', 'token account deposit'], ['votes', 'of transactions are votes']].map(([id, label]) => {
    const l = pick(id);
    return el('li', {}, el('s', { textContent: l.then.replace(' SOL', '') }), el('strong', { textContent: l.now.replace(' SOL', '') }),
      el('span', { textContent: id === 'deposit' ? `SOL ${label}` : label }));
  }));

  const a = data.then, b = data.now;
  $('#method-intro').textContent = `Two full UTC days: ${day(a.date)} (slots ${a.firstSlot} to ${a.lastSlot}) and ${day(b.date)} (slots ${b.firstSlot} to ${b.lastSlot}). ${data.samplesPerDay} blocks were opened from each day. Token account deposits seen: ${int(a.summary.depositsSeen)} then, ${int(b.summary.depositsSeen)} now.`;
  const link = (s) => el('a', { href: `https://explorer.solana.com/block/${s.specimen.slot}`, textContent: `slot ${s.specimen.slot}` });
  $('#specimens').replaceChildren(link(a), ' and ', link(b));
}

// ---------- the switches ----------
const STAMP = { live: 'Live', partly: 'Partly', queued: 'Queued', 'not-yet': 'Not yet' };
function renderSwitches(features) {
  $('#stamps').replaceChildren(...UPGRADES.map((u) => {
    const states = u.gates.map((g) => features[g] ?? { state: 'none' });
    const status = upgradeStatus(states);
    const on = states.filter((s) => s.state === 'active');
    const times = on.map((s) => s.time).filter(Boolean);
    let proof = `${on.length} of ${states.length} switch${states.length > 1 ? 'es' : ''} on`;
    if (times.length) proof += `, ${status === 'live' ? 'last switch on' : 'latest switch on'} ${day(new Date(Math.max(...times) * 1000).toISOString().slice(0, 10))}`;
    return el('li', { className: status },
      el('span', { className: 'stamp', textContent: STAMP[status] }),
      el('h3', { textContent: u.title }),
      el('p', { textContent: u.detail }),
      el('p', { className: 'proof' }, proof + ' · ',
        ...u.gates.map((g, i) => el('a', { href: `https://explorer.solana.com/address/${g}`, textContent: u.gates.length > 1 ? `${i + 1} ` : 'see it', ariaLabel: `${u.title}: switch ${i + 1} on Solana Explorer` }))),
    );
  }));
}

async function recheck() {
  const button = $('#recheck'), status = $('#switch-status');
  button.disabled = true;
  status.textContent = 'Asking the chain…';
  try {
    const gates = UPGRADES.flatMap((u) => u.gates);
    // The free public server allows at most 10 accounts per getMultipleAccounts call.
    const value = [];
    for (let i = 0; i < gates.length; i += 10) {
      const part = await rpc('getMultipleAccounts', [gates.slice(i, i + 10), { encoding: 'base64' }]);
      value.push(...part.value);
    }
    const features = {};
    gates.forEach((g, i) => {
      const f = decodeFeature(value[i]?.data?.[0]);
      // The activation date of an already known switch never changes, so keep the saved one.
      if (f.state === 'active' && data.features[g]?.slot === f.slot) f.time = data.features[g].time;
      features[g] = f;
    });
    await Promise.all(Object.values(features).filter((f) => f.state === 'active' && !f.time)
      .map(async (f) => { f.time = await rpc('getBlockTime', [f.slot]).catch(() => undefined); }));
    renderSwitches(features);
    status.textContent = `Read from the chain just now, ${new Date().toLocaleTimeString('en-GB')}.`;
  } catch (err) {
    status.textContent = `Couldn’t reach the public server (${err.message}). Showing the saved reading from ${day(data.measuredAt.slice(0, 10))}.`;
  }
  button.disabled = false;
}

// ---------- live readings ----------
async function measureNow() {
  const button = $('#measure'), status = $('#live-status');
  button.disabled = true;
  status.textContent = 'Asking the chain…';
  try {
    const [samples, rent] = await Promise.all([rpc('getRecentPerformanceSamples', [10]), rpc('getMinimumBalanceForRentExemption', [165])]);
    const seconds = samples.reduce((a, s) => a + s.samplePeriodSecs, 0) / samples.reduce((a, s) => a + s.numSlots, 0);
    const gaps = [];
    for (let i = 0; i < 3; i++) {
      const [processed, finalized] = await Promise.all(['processed', 'finalized'].map((commitment) => rpc('getSlot', [{ commitment }])));
      gaps.push(Math.max(0, processed - finalized));
    }
    const gap = gaps.sort((a, b) => a - b)[1];
    $('#live-slot').textContent = `${fixed(seconds * 1000, 0)} ms (last ${samples.length} minutes)`;
    $('#live-rent').textContent = sol(rent);
    $('#live-final').textContent = gap === 0 ? 'less than one block apart' : `${gap} block${gap > 1 ? 's' : ''}, about ${fixed(gap * seconds, 1)} s`;
    status.textContent = `Measured just now, ${new Date().toLocaleTimeString('en-GB')}.`;
  } catch (err) {
    status.textContent = `Couldn’t reach the public server (${err.message}). The saved numbers above are unaffected. Try again in a minute.`;
  }
  button.disabled = false;
}

try {
  const res = await fetch('data/receipts.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  data = await res.json();
  setupBlocks();
  setupReceipt();
  renderSwitches(data.features);
  $('#switch-status').textContent = `Saved reading from ${day(data.measuredAt.slice(0, 10))}.`;
  $('#recheck').onclick = recheck;
  $('#measure').onclick = measureNow;
} catch (err) {
  const box = $('#error');
  box.hidden = false;
  box.textContent = `The measurements didn’t load (${err.message}). Please reload the page.`;
}
