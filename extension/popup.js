// The popup only starts jobs and shows progress. The job itself runs in a
// pinned background tab (app.html?run=…), so closing the popup doesn't stop it.
import { TARGETS, INTEREST_CHIPS, ROUTE_TYPES, suggestedWires } from './core.js';

const $ = (id) => document.getElementById(id);
const LABELS = { ...Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [k, v.label])), neon: 'Neon' };
const ALIVE_MS = 90_000;
const AI_LANG = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
const addBack = new Set(); // not-recommended chats the person tapped to include // the job tab checks in every few seconds

const openFull = (hash = '') => {
  chrome.tabs.create({ url: chrome.runtime.getURL('app.html') + hash });
  window.close();
};

function isRunning(live) {
  return !!(live && live.running && Date.now() - live.ts < ALIVE_MS);
}

function render({ live, ask, run }) {
  const running = isRunning(live);
  document.querySelectorAll('.go').forEach((b) => (b.disabled = running));

  // Go-ahead asked by the running job, with not-recommended chats to add back
  $('ask').hidden = !ask;
  if (ask) {
    $('askText').textContent = ask.msg;
    const left = ask.left || [];
    $('leftBox').hidden = !left.length;
    if ($('leftChips').dataset.for !== ask.id) {
      $('leftChips').dataset.for = ask.id;
      $('leftChips').textContent = '';
      addBack.clear();
      for (const c of left) {
        const b = document.createElement('button');
        b.className = 'chip';
        b.textContent = c.name.length > 30 ? c.name.slice(0, 30) + '…' : c.name;
        b.title = c.name;
        b.onclick = () => {
          b.classList.toggle('on');
          if (addBack.has(c.uuid)) addBack.delete(c.uuid); else addBack.add(c.uuid);
        };
        $('leftChips').appendChild(b);
      }
    }
  }

  // Live progress (or the last result)
  const show = live && live.msg && (running || Date.now() - live.ts < 30 * 60_000);
  $('live').hidden = !show;
  if (show) {
    $('liveText').textContent = live.msg;
    $('live').dataset.kind = live.kind || 'info';
    $('fill').parentElement.hidden = live.progress == null;
    $('fill').style.width = `${Math.round(Math.min(1, live.progress || 0) * 100)}%`;
  }
  $('controls').hidden = !(running && live.controls);

  // Resume a stopped run
  const left = run ? run.remaining.length + (run.memoryPending ? 1 : 0) : 0;
  $('resume').hidden = running || !left;
  if (left) $('resume').textContent = `↻ Resume: ${left} left for ${LABELS[run.target]}`;
}

async function refresh() {
  render(await chrome.storage.local.get(['live', 'ask', 'run']));
}

async function start(what) {
  const { live, neonUrl } = await chrome.storage.local.get(['live', 'neonUrl']);
  if (isRunning(live)) return;
  if (what === 'neon' && !neonUrl) return openFull('#neon'); // needs a connection string first
  if (what === 'plan') {
    const { plan } = await chrome.storage.local.get('plan');
    const wires = plan && plan.wires ? plan.wires : suggestedWires('best');
    if (!plan) await chrome.storage.local.set({ plan: { wires } });
    if (wires.some(([, d]) => d === 'neon') && !neonUrl) return openFull('#neon');
  } else if (what !== 'neon' && what !== 'resume' && !TARGETS[what]) return;
  await chrome.storage.local.set({ live: { msg: 'Starting…', kind: 'info', progress: 0, running: true, ts: Date.now() } });
  await chrome.tabs.create({ url: chrome.runtime.getURL(`app.html?run=${what}`), active: false, pinned: true });
}

for (const [key, tg] of Object.entries(TARGETS)) {
  if (!tg.open) continue;
  const b = document.createElement('button');
  b.className = 'chip go';
  b.dataset.run = key;
  b.textContent = tg.label;
  if (tg.local) b.title = 'Runs on your computer';
  $('openTiles').appendChild(b);
}
document.querySelectorAll('.go').forEach((b) => b.addEventListener('click', () => start(b.dataset.run)));
$('resume').addEventListener('click', () => start('resume'));
$('more').addEventListener('click', () => openFull());
$('askYes').addEventListener('click', async () => {
  const { ask } = await chrome.storage.local.get('ask');
  if (ask) await chrome.storage.local.set({ answer: { id: ask.id, yes: true, include: [...addBack] } });
});
$('askNo').addEventListener('click', async () => {
  const { ask } = await chrome.storage.local.get('ask');
  if (ask) await chrome.storage.local.set({ answer: { id: ask.id, yes: false } });
});
$('stop').addEventListener('click', () => chrome.storage.local.set({ control: { cmd: 'stop', t: Date.now() } }));
$('skip').addEventListener('click', () => chrome.storage.local.set({ control: { cmd: 'skip', t: Date.now() } }));
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && (c.live || c.ask || c.run)) refresh();
});
refresh();
// Opening the popup clears a finished ✓ / ! badge.
chrome.storage.local.get('live').then(({ live }) => {
  if (!isRunning(live)) chrome.action.setBadgeText({ text: '' });
});

// ---------- What matters to you + importance filter ----------

const picked = new Set();
function showOnboard(interests = '') {
  const words = interests.split(',').map((w) => w.trim()).filter(Boolean);
  picked.clear();
  $('chips').textContent = '';
  for (const c of INTEREST_CHIPS) {
    const b = document.createElement('button');
    b.textContent = c;
    b.className = 'chip' + (words.includes(c) ? ' on' : '');
    if (words.includes(c)) picked.add(c);
    b.onclick = () => {
      b.classList.toggle('on');
      if (picked.has(c)) picked.delete(c); else picked.add(c);
    };
    $('chips').appendChild(b);
  }
  $('interestText').value = words.filter((w) => !INTEREST_CHIPS.includes(w)).join(', ');
  $('onboard').hidden = false;
  $('tiles').hidden = true;
}

async function saveInterests(skip) {
  const extra = $('interestText').value.split(',').map((w) => w.trim()).filter(Boolean);
  const interests = skip ? '' : [...picked, ...extra].join(', ');
  await chrome.storage.local.set({ interests, onboarded: true });
  $('onboard').hidden = true;
  $('tiles').hidden = false;
  showInterests(interests);
}

function showInterests(interests) {
  $('editInterests').textContent = interests ? `✎ ${interests.length > 28 ? interests.slice(0, 28) + '…' : interests}` : '✎ What matters to you';
}

async function initPrefs() {
  const { interests = '', onboarded, prefs = {} } = await chrome.storage.local.get(['interests', 'onboarded', 'prefs']);
  $('filter').checked = prefs.filterImportant !== false;
  $('askTarget').checked = prefs.askTarget !== false;
  $('askTarget').closest('label').hidden = !$('filter').checked;
  showInterests(interests);
  if (!onboarded) showOnboard(interests);

  // On-device AI: say which judge will be used; offer the one-time download.
  let a = 'unavailable';
  try { a = self.LanguageModel ? await LanguageModel.availability(AI_LANG) : 'unavailable'; } catch { /* none */ }
  if (a === 'downloadable' || a === 'downloading') {
    $('aiNote').hidden = false;
    $('aiNote').innerHTML = 'Smarter picks: <button id="aiGet" class="link">turn on on-device AI</button>';
    $('aiGet').onclick = async () => {
      $('aiNote').textContent = 'Downloading on-device AI… you can close this.';
      try { (await LanguageModel.create(AI_LANG)).destroy(); $('aiNote').textContent = 'On-device AI is ready.'; }
      catch { $('aiNote').textContent = "Couldn't turn it on. A quick check is used instead."; }
    };
  }
}

$('saveInterests').addEventListener('click', () => saveInterests(false));
$('skipInterests').addEventListener('click', () => saveInterests(true));
$('editInterests').addEventListener('click', async () => showOnboard((await chrome.storage.local.get('interests')).interests || ''));
$('filter').addEventListener('change', async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...prefs, filterImportant: $('filter').checked } });
  $('askTarget').closest('label').hidden = !$('filter').checked;
});
$('askTarget').addEventListener('change', async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...prefs, askTarget: $('askTarget').checked } });
});
initPrefs();

// ---------- Plan summary ----------
async function showPlan() {
  const { plan } = await chrome.storage.local.get('plan');
  const wires = plan && plan.wires ? plan.wires : suggestedWires('best');
  const byDest = {};
  for (const [t, d] of wires) (byDest[d] = byDest[d] || []).push((ROUTE_TYPES.find((x) => x.id === t) || {}).label || t);
  const parts = Object.entries(byDest).map(([d, ts]) => `${ts.join(', ')} → ${LABELS[d] || d}`);
  $('planLine').textContent = parts.length ? parts.join(' · ') + (plan ? '' : ' (suggested)') : 'No connections yet.';
}
$('editPlan').addEventListener('click', () => openFull('#plan'));
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.plan) showPlan(); });
showPlan();
