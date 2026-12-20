import * as core from './core.js';
import { neonQuery, validateNeonUrl } from './neon.js';
import { driveComposer, setMoverFlag, scrapeChatPage, scrapeRecents } from './injectors.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const LABELS = { ...Object.fromEntries(Object.entries(core.TARGETS).map(([k, v]) => [k, v.label])), neon: 'Neon' };
// Open WebUI runs on your own computer, at an address you can change.
const targetUrls = {};
const getTarget = (target) => ({ ...core.TARGETS[target], ...(targetUrls[target] ? { url: targetUrls[target] } : {}) });

const state = {
  orgId: null,
  list: [], // [{ uuid, name, created_at, updated_at, project_uuid }]
  selected: new Set(),
  moved: {}, // { [uuid]: { chatgpt?: iso, deepseek?: iso, neon?: iso } }
  claudeTabId: null,
  ownClaudeTab: false,
  busy: false,
  run: null, // { tabId, stop } while replicating
};

class ClaudeAuthError extends Error {
  constructor() {
    super('Sign in to claude.ai in this browser, then try again.');
  }
}

// ---------------- UI helpers ----------------

// Started from the popup: this page runs the job in a background tab and the
// popup shows progress from storage.
const PARAMS = new URLSearchParams(location.search);
const HEADLESS = PARAMS.has('run');
const live = { msg: '', kind: 'info', progress: null };

function pushLive() {
  chrome.storage.local.set({ live: { ...live, running: state.busy, controls: !!state.run, ts: Date.now() } });
  // Badge on the toolbar icon: progress while running, ✓ or ! when done.
  try {
    const text = state.busy
      ? (live.progress != null ? `${Math.round(Math.min(1, live.progress) * 100)}%` : '…')
      : live.kind === 'ok' ? '✓' : live.kind === 'error' || live.kind === 'warn' ? '!' : '';
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: live.kind === 'error' ? '#b42318' : live.kind === 'warn' ? '#9a6a00' : '#26221d' });
  } catch {
    /* no badge */
  }
}

function setBusy(on) {
  state.busy = on;
  document.querySelectorAll('.act').forEach((el) => (el.disabled = on));
  pushLive();
}

// Asks for the go-ahead: here as a dialog, or in the popup when started from there.
// Returns { yes, include }: include = left-out chats the person added back.
async function askConfirm(msg, left = []) {
  if (!HEADLESS) {
    const extra = left.length ? `\n\nNot recommended (not moving): ${left.slice(0, 8).map((c) => c.name).join(', ')}${left.length > 8 ? '…' : ''}` : '';
    return { yes: confirm(msg + extra), include: [] };
  }
  const id = String(Date.now());
  await chrome.storage.local.set({ ask: { id, msg, left: left.map((c) => ({ uuid: c.uuid, name: c.name })) } });
  await chrome.storage.local.remove('answer');
  status('Open the extension to confirm.', { kind: 'warn' });
  chrome.action.openPopup?.().catch(() => {});
  const end = Date.now() + 30 * 60_000;
  while (Date.now() < end) {
    const { answer } = await chrome.storage.local.get('answer');
    if (answer && answer.id === id) {
      await chrome.storage.local.remove(['ask', 'answer']);
      return { yes: !!answer.yes, include: answer.include || [] };
    }
    await sleep(700);
  }
  await chrome.storage.local.remove('ask');
  return { yes: false, include: [] };
}

function status(msg, { kind = 'info', progress = null } = {}) {
  $('statusBar').hidden = false;
  $('statusBar').dataset.kind = kind;
  $('statusText').textContent = msg;
  $('bar').hidden = progress == null;
  if (progress != null) $('barFill').style.width = `${Math.round(Math.min(1, progress) * 100)}%`;
  Object.assign(live, { msg, kind, progress });
  pushLive();
}

function fail(e) {
  console.error(e);
  status(e && e.message ? e.message : String(e), { kind: 'error' });
}

function downloadText(text, name, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------- Tabs ----------------

function waitForLoad(tabId, timeoutMs = 60_000, expectUrl = null) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      fn(arg);
    };
    const onUpdated = (id, info) => id === tabId && info.status === 'complete' && finish(resolve);
    const onRemoved = (id) => id === tabId && finish(reject, new Error('The tab was closed.'));
    const timer = setTimeout(() => finish(reject, new Error('The page took too long to load.')), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(
      (t) =>
        t.status === 'complete' && !t.pendingUrl && t.url && t.url !== 'about:blank' &&
        (!expectUrl || t.url === expectUrl) && finish(resolve),
      () => finish(reject, new Error('The tab was closed.')),
    );
  });
}

async function navigate(tabId, url) {
  await chrome.tabs.update(tabId, { url, active: true });
  await waitForLoad(tabId, 60_000, url);
}

async function exec(tabId, func, ...args) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return r ? r.result : undefined;
}

// ---------------- Claude ----------------
// Reads chats through the same endpoints the claude.ai website uses, by running
// fetch() inside a claude.ai tab so your normal sign-in is used.

function pageFetch(path) {
  return fetch(path, { credentials: 'include', headers: { accept: 'application/json' } })
    .then(async (r) => ({ ok: r.ok, status: r.status, body: await r.text() }))
    .catch((e) => ({ ok: false, status: 0, body: String(e) }));
}

async function claudeTab() {
  if (state.claudeTabId != null) {
    try {
      const t = await chrome.tabs.get(state.claudeTabId);
      if (t && !t.discarded) return t.id;
    } catch {
      /* gone */
    }
    state.claudeTabId = null;
  }
  const tabs = await chrome.tabs.query({ url: 'https://claude.ai/*' });
  const usable = tabs.find((t) => !t.discarded && t.status === 'complete');
  if (usable) {
    state.claudeTabId = usable.id;
    state.ownClaudeTab = false;
    return usable.id;
  }
  const tab = await chrome.tabs.create({ url: 'https://claude.ai/recents', active: false });
  state.claudeTabId = tab.id;
  state.ownClaudeTab = true;
  await waitForLoad(tab.id);
  return tab.id;
}

async function releaseClaudeTab() {
  if (state.ownClaudeTab && state.claudeTabId != null) {
    try {
      await chrome.tabs.remove(state.claudeTabId);
    } catch {
      /* already closed */
    }
  }
  state.claudeTabId = null;
  state.ownClaudeTab = false;
}

async function claudeGet(path, retries = 4) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await exec(await claudeTab(), pageFetch, path);
    } catch (e) {
      state.claudeTabId = null;
      if (attempt >= retries) throw new Error(`Couldn't reach claude.ai (${e.message}).`);
      await sleep(1500);
      continue;
    }
    if (res && res.ok) {
      try {
        return JSON.parse(res.body);
      } catch {
        throw new ClaudeAuthError();
      }
    }
    const code = res ? res.status : 0;
    if (code === 401 || code === 403) throw new ClaudeAuthError();
    if (attempt < retries && (code === 0 || code === 429 || code >= 500)) {
      await sleep(2000 * (attempt + 1) ** 2);
      continue;
    }
    const e = new Error(`claude.ai answered with error ${code}.`);
    e.status = code;
    throw e;
  }
}

async function listConversations(orgId, onProgress) {
  const base = `/api/organizations/${orgId}/chat_conversations`;
  const LIMIT = 100;
  const seen = new Map();
  const add = (items) => {
    let added = 0;
    for (const c of items) {
      if (c && c.uuid && !seen.has(c.uuid)) {
        seen.set(c.uuid, c);
        added++;
      }
    }
    return added;
  };
  const asList = (page) => (Array.isArray(page) ? page : page && Array.isArray(page.data) ? page.data : []);

  for (let offset = 0; offset < 50_000; offset += LIMIT) {
    let page;
    try {
      page = await claudeGet(`${base}?limit=${LIMIT}&offset=${offset}`);
    } catch (e) {
      if (offset > 0 || e instanceof ClaudeAuthError) throw e;
      add(asList(await claudeGet(base))); // older API without paging
      break;
    }
    const items = asList(page);
    const added = add(items);
    onProgress(seen.size);
    if (items.length < LIMIT || added === 0) break;
    await sleep(150);
  }
  return [...seen.values()]
    .map((c) => ({
      uuid: c.uuid,
      name: (c.name || '').trim() || 'Untitled chat',
      created_at: c.created_at || null,
      updated_at: c.updated_at || null,
      project_uuid: c.project_uuid || null,
    }))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

// ---------------- Reading by scrolling the page ----------------
// Opens chats in a window of its own, scrolls through them and reads what's shown.

// Opens url in the reader window (made on first use, straight on the page:
// starting it blank stops Chrome from finishing the first load).
async function openInReader(url) {
  if (state.readerTabId != null) {
    try {
      await chrome.tabs.get(state.readerTabId);
      await navigate(state.readerTabId, url);
      return state.readerTabId;
    } catch {
      state.readerTabId = null;
    }
  }
  const win = await chrome.windows.create({ url, focused: false, width: 1000, height: 900 });
  state.readerTabId = win.tabs[0].id;
  state.readerWinId = win.id;
  await waitForLoad(state.readerTabId, 60_000, url);
  return state.readerTabId;
}

async function releaseReader() {
  if (state.readerWinId != null) {
    try {
      await chrome.windows.remove(state.readerWinId);
    } catch {
      /* already closed */
    }
  }
  state.readerTabId = null;
  state.readerWinId = null;
}

async function scrapeConversation(uuid, meta) {
  const tab = await openInReader(core.CLAUDE_PAGE.chatUrl(uuid));
  const r = await exec(tab, scrapeChatPage, { user: core.CLAUDE_PAGE.user, assistant: core.CLAUDE_PAGE.assistant });
  if (!r || !r.ok) throw new Error("couldn't read it from the page");
  return core.normalizeScraped(uuid, meta, r);
}

async function listFromPage() {
  try {
    const tab = await openInReader(core.CLAUDE_PAGE.recentsUrl);
    const items = (await exec(tab, scrapeRecents)) || [];
    if (!items.length) throw new ClaudeAuthError();
    return items.map((c) => ({ ...c, created_at: null, updated_at: null, project_uuid: null }));
  } finally {
    await releaseReader();
  }
}

// Full text of each chat. Saved locally, so a second export only re-reads chats that changed.
async function ensureDetails(uuids, label = 'Reading chats from Claude') {
  const cached = await chrome.storage.local.get(uuids.map((u) => 'c:' + u));
  const meta = new Map(state.list.map((c) => [c.uuid, c]));
  const convs = [];
  const failed = [];
  try {
    for (let i = 0; i < uuids.length; i++) {
      const u = uuids[i];
      status(`${label}: ${i + 1} of ${uuids.length}`, { progress: i / uuids.length });
      let conv = cached['c:' + u];
      const m = meta.get(u);
      if (!conv || (m && m.updated_at && conv.updated_at !== m.updated_at)) {
        try {
          if ($('readMode').value === 'page' || !state.orgId) {
            conv = await scrapeConversation(u, m);
          } else {
            try {
              const raw = await claudeGet(
                `/api/organizations/${state.orgId}/chat_conversations/${u}?tree=True&rendering_mode=messages&render_all_tools=true`,
              );
              conv = core.normalizeConversation(raw);
              if (!conv.messages.length) throw new Error('empty');
            } catch (e) {
              if (e instanceof ClaudeAuthError) throw e;
              conv = await scrapeConversation(u, m); // backup: read it off the page
            }
          }
          if (m && m.updated_at) conv.updated_at = m.updated_at;
          try {
            await chrome.storage.local.set({ ['c:' + u]: conv });
          } catch {
            /* storage full: still usable this time */
          }
          await sleep(150);
        } catch (e) {
          if (e instanceof ClaudeAuthError) throw e;
          failed.push((m && m.name) || u);
          continue;
        }
      }
      convs.push(conv);
    }
  } finally {
    await releaseClaudeTab();
    await releaseReader();
  }
  return { convs, failed };
}

// ---------------- Chat list ----------------

function selectedIds() {
  return state.list.filter((c) => state.selected.has(c.uuid)).map((c) => c.uuid);
}

function visibleChats() {
  const q = $('search').value.trim().toLowerCase();
  return q ? state.list.filter((c) => c.name.toLowerCase().includes(q)) : state.list;
}

function updateCount() {
  $('selCount').textContent = `${state.selected.size} of ${state.list.length} selected`;
}

function renderList() {
  const ul = $('chatList');
  ul.textContent = '';
  const frag = document.createDocumentFragment();
  for (const c of visibleChats()) {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = state.selected.has(c.uuid);
    cb.dataset.uuid = c.uuid;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = c.name;
    name.title = c.name;
    label.append(cb, name);
    const badges = document.createElement('span');
    badges.className = 'badges';
    for (const [k, when] of Object.entries(state.moved[c.uuid] || {})) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = `✓ ${LABELS[k] || k}`;
      b.title = `Moved on ${String(when).slice(0, 10)}`;
      badges.appendChild(b);
    }
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = core.fmtDate(c.updated_at);
    li.append(label, badges, meta);
    frag.appendChild(li);
  }
  ul.appendChild(frag);
  updateCount();
}

async function markMoved(uuid, target) {
  state.moved[uuid] = { ...(state.moved[uuid] || {}), [target]: new Date().toISOString() };
  await chrome.storage.local.set({ moved: state.moved });
}

async function loadChats() {
  if (state.busy) return;
  setBusy(true);
  try {
    status('Connecting to claude.ai…', { progress: 0 });
    let list = null;
    if ($('readMode').value !== 'page') {
      try {
        const orgs = await claudeGet('/api/organizations');
        if (!Array.isArray(orgs) || !orgs.length) throw new ClaudeAuthError();
        const chatOrgs = orgs.filter((o) => !Array.isArray(o.capabilities) || o.capabilities.includes('chat'));
        const usable = chatOrgs.length ? chatOrgs : orgs;
        const sel = $('orgSelect');
        const prev = state.orgId;
        sel.textContent = '';
        for (const o of usable) {
          const opt = document.createElement('option');
          opt.value = o.uuid;
          opt.textContent = o.name || o.uuid;
          sel.appendChild(opt);
        }
        sel.hidden = usable.length < 2;
        if (prev && usable.some((o) => o.uuid === prev)) sel.value = prev;
        state.orgId = sel.value;
        list = await listConversations(state.orgId, (n) => status(`Found ${n} chats so far…`, { progress: 0 }));
      } catch (e) {
        if (e instanceof ClaudeAuthError) throw e;
        list = null; // fall back to scrolling the page
      }
    }
    if (!list) {
      state.orgId = null;
      status('Scrolling through your chat list…', { progress: 0 });
      list = await listFromPage();
    }
    state.list = list;
    state.selected = new Set(state.list.map((c) => c.uuid));
    $('step2').hidden = false;
    $('step3').hidden = false;
    renderList();
    status(
      state.list.length
        ? `Found ${state.list.length} chats.`
        : 'No chats found.',
      { kind: state.list.length ? 'ok' : 'warn' },
    );
  } catch (e) {
    fail(e);
  } finally {
    await releaseClaudeTab();
    setBusy(false);
  }
}

// ---------------- Downloads ----------------

async function download(kind) {
  const ids = selectedIds();
  if (!ids.length) return status('Pick at least one chat first.', { kind: 'error' });
  setBusy(true);
  try {
    const { convs, failed } = await ensureDetails(ids);
    if (kind === 'json') {
      const data = { source: 'claude.ai', exported_at: new Date().toISOString(), conversations: convs };
      downloadText(JSON.stringify(data, null, 2), `claude-chats-${today()}.json`, 'application/json');
    } else {
      downloadText(core.allToMarkdown(convs), `claude-chats-${today()}.md`, 'text/markdown');
    }
    status(`Downloaded ${convs.length} chats.${failed.length ? ` ${failed.length} couldn't be read: ${failed.slice(0, 5).join(', ')}` : ''}`, {
      kind: failed.length ? 'warn' : 'ok',
    });
  } catch (e) {
    fail(e);
  } finally {
    setBusy(false);
  }
}

// ---------------- ChatGPT / DeepSeek: one file ----------------

async function sendPack(target) {
  const t = getTarget(target);
  const ids = selectedIds();
  const memory = $('memory').value;
  if (!ids.length && !memory.trim()) return status('Pick at least one chat, or paste your memory.', { kind: 'error' });
  setBusy(true);
  try {
    let convs = [];
    let failed = [];
    if ($('packMode').value === 'full' && ids.length) ({ convs, failed } = await ensureDetails(ids));
    const titles = state.list.filter((c) => state.selected.has(c.uuid));
    const pack = core.buildContextPack({ memory, titles, conversations: convs });
    const payload = core.packPayload(target, pack);
    const packAfter = core.estimateTokens(payload.text) + core.estimateTokens(payload.fileText);
    const packBefore = convs.reduce((n, c) => n + core.fullTokens(c), 0) || packAfter;
    const tokenNote = `\nAbout ${core.tokenLine(packBefore, packAfter)}.`;
    status(`Opening ${t.label}…`);
    const tab = await chrome.tabs.create({ url: t.url, active: true });
    await waitForLoad(tab.id);
    const r = await exec(tab.id, driveComposer, { composer: t.composer, ...payload, mode: 'none' });
    const note = failed.length ? `\n${failed.length} chats couldn't be read from Claude and were left out.` : '';
    if (!r || !r.ok) {
      downloadText(pack, 'claude-context.txt');
      status(
        (r && r.reason === 'no-composer'
          ? `Couldn't find ${t.label}'s chat box. Sign in to ${t.label}, `
          : `Couldn't fill in ${t.label}'s chat box. `) +
          `then attach the downloaded claude-context.txt and ask it to read the file.${note}`,
        { kind: 'error' },
      );
    } else if (payload.fileText && !r.attached) {
      downloadText(pack, 'claude-context.txt');
      status(`Opened ${t.label} and typed the prompt, but couldn't attach the file. Attach the downloaded claude-context.txt, then press send.${note}`, { kind: 'warn' });
    } else {
      status(`${t.label} is open with your context ready. Check it there and press send.${tokenNote}${note}`, { kind: 'ok' });
    }
  } catch (e) {
    fail(e);
  } finally {
    setBusy(false);
  }
}


// ---------------- What's worth moving ----------------
// Asks Chrome's on-device model (Gemini Nano) YES/NO for each chat. Where it
// isn't available, a quick check against what matters to you is used instead.

// Tell Chrome's model we work in English (it warns otherwise).
const AI_LANG = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

async function aiAvailability() {
  try {
    return self.LanguageModel ? await LanguageModel.availability(AI_LANG) : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// What your Claude chats say you care about: on-device AI over your titles,
// or the words your titles keep coming back to. Nothing leaves the computer.
async function learnFromClaude() {
  const titles = state.list.map((c) => c.name).filter((n) => n && n !== 'Untitled chat');
  if (!titles.length) return { text: '', how: null };
  if ((await aiAvailability()) === 'available') {
    try {
      const s = await LanguageModel.create({ ...AI_LANG });
      const out = core.parseInterests(await s.prompt(core.TOPICS_PROMPT(titles)));
      s.destroy();
      if (out) return { text: out, how: 'ai' };
    } catch {
      /* fall back to counting */
    }
  }
  return { text: core.interestsFromTitles(titles), how: 'count' };
}

async function judgeChats(convs, interests) {
  const key = 'imp:' + core.hashText(interests || '');
  const store = (await chrome.storage.local.get(key))[key] || {};
  let session = null;
  let how = 'quick';
  if ((await aiAvailability()) === 'available') {
    try {
      session = await LanguageModel.create({ ...AI_LANG, initialPrompts: [{ role: 'system', content: core.JUDGE_SYSTEM(interests) }] });
      how = 'ai';
    } catch {
      session = null;
    }
  }
  const keep = new Map();
  for (let i = 0; i < convs.length; i++) {
    const c = convs[i];
    status(`Checking what's worth moving: ${i + 1} of ${convs.length}`, { progress: i / convs.length });
    const ck = `${c.uuid}:${c.updated_at || ''}`;
    if (store[ck] && store[ck].how === how) {
      keep.set(c.uuid, store[ck].v);
      continue;
    }
    let v = null;
    if (session) {
      try {
        const s = await session.clone(); // fresh context for each chat
        v = core.parseYesNo(await s.prompt(core.chatDigest(c)));
        s.destroy();
      } catch {
        v = null;
      }
    }
    if (v === null) v = core.quickImportance(c, interests);
    keep.set(c.uuid, v);
    store[ck] = { v, how };
  }
  if (session) session.destroy();
  try {
    await chrome.storage.local.set({ [key]: store });
  } catch {
    /* fine */
  }
  return { keep, how };
}

// ---------------- ChatGPT / DeepSeek: chat by chat ----------------
// The run is saved after every chat, so it can carry on after a stop,
// a closed window or a Chrome restart.

const REASONS = {
  'no-composer': "couldn't find the chat box. Are you signed in?",
  'fill-failed': "couldn't type into the chat box",
  'attach-failed': "couldn't attach the file",
  'not-sent': "wasn't sent",
};
const AGENT = { size: 'medium', lean: true, auto: true, gapMs: 8000 };
const BACKOFF_MIN = [2, 5, 10, 20]; // minutes to wait when the site seems to be limiting us
const MEMORY_KEY = '__memory__';

const loadRun = async () => (await chrome.storage.local.get('run')).run || null;
const saveRun = (run) => chrome.storage.local.set({ run });
const clearRun = () => chrome.storage.local.remove('run');

async function tickRun(item) {
  const run = await loadRun();
  if (!run) return;
  if (item.kind === 'memory') run.memoryPending = false;
  else run.remaining = run.remaining.filter((u) => u !== item.conv.uuid);
  await saveRun(run);
}

function notify(title, message) {
  try {
    chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon128.png', title, message });
  } catch {
    /* notifications blocked */
  }
}

async function pause(minutes, why) {
  const end = Date.now() + minutes * 60_000;
  while (Date.now() < end && state.run && !state.run.stop) {
    const left = Math.ceil((end - Date.now()) / 1000);
    status(`${why}\nResuming in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, { kind: 'warn' });
    await sleep(1000);
  }
}

async function showResume() {
  const run = await loadRun();
  const left = run ? run.remaining.length + (run.memoryPending ? 1 : 0) : 0;
  $('resumeBox').hidden = !left;
  if (left) {
    $('resumeText').textContent = `Moving to ${LABELS[run.target]} stopped with ${left} chat${left === 1 ? '' : 's'} left.`;
  }
}

// opts: { size, lean, auto, gapMs, withMemory, agent, resume }
async function runReplication(target, ids, opts) {
  const t = getTarget(target);
  const memory = $('memory').value.trim();
  const withMemory = !!(opts.withMemory && memory);
  if (!ids.length && !withMemory) {
    status(opts.agent ? `Everything is already in ${t.label}.` : 'Pick at least one chat first.', { kind: opts.agent ? 'ok' : 'error' });
    return;
  }
  setBusy(true);
  let agentWindow = null;
  let sentBefore = 0;
  let sentAfter = 0;
  let allTokens = 0;
  let leftOut = 0;
  let filterHow = null;
  let targetSays = '';
  let claudeSays = '';
  let leftConvs = [];
  let preTab = null;
  let done = 0;
  let skipped = 0;
  let noReply = 0;
  let items = [];
  const problems = [];
  try {
    const { convs: allConvs, failed } = ids.length ? await ensureDetails(ids) : { convs: [], failed: [] };
    problems.push(...failed.map((n) => `${n}: couldn't read it from Claude`));
    allTokens = allConvs.reduce((n, c) => n + core.fullTokens(c), 0);
    let convs = allConvs;
    // What your Claude chats say you care about (always, locally).
    if (opts.filter && allConvs.length) {
      status('Learning what matters to you from your Claude chats…');
      const learned = await learnFromClaude();
      claudeSays = learned.text;
      if (claudeSays) opts = { ...opts, interests: [opts.interests, claudeSays].filter(Boolean).join(', ') };
    }
    // Optionally also ask the destination AI (only useful if you already use it).
    if (opts.filter && opts.askTarget && opts.agent && allConvs.length) {
      const ck = 'targetInterests:' + target;
      const cached = (await chrome.storage.local.get(ck))[ck];
      if (cached && Date.now() - cached.at < 7 * 86400_000) {
        targetSays = cached.text;
      } else {
        status(`Asking ${t.label} what matters to you…`);
        const win = await chrome.windows.create({ url: t.url, focused: true, width: 1100, height: 860 });
        preTab = { tabId: win.tabs[0].id, windowId: win.id };
        await waitForLoad(preTab.tabId);
        const r = await exec(preTab.tabId, driveComposer, {
          composer: t.composer, send: t.send, stop: t.stop, reply: t.reply,
          text: core.ASK_INTERESTS, mode: 'auto', banner: 'Getting to know you', manualTimeoutMs: 90_000,
        });
        targetSays = r && r.ok ? core.parseInterests(r.replyText) : '';
        await chrome.storage.local.set({ [ck]: { text: targetSays, at: Date.now() } });
      }
      if (targetSays) opts = { ...opts, interests: [opts.interests, targetSays].filter(Boolean).join(', ') };
    }
    if (opts.filter && allConvs.length) {
      const { keep, how } = await judgeChats(allConvs, opts.interests);
      convs = allConvs.filter((c) => keep.get(c.uuid));
      leftConvs = allConvs.filter((c) => !keep.get(c.uuid));
      leftOut = allConvs.length - convs.length;
      filterHow = how;
      if (!convs.length && !withMemory) {
        status(`None of your ${allConvs.length} chats looked important. Turn off "Only important chats" to move them anyway.`, { kind: 'warn' });
        return;
      }
    }
    if (withMemory) items.push({ kind: 'memory', name: 'About me (from Claude)', payload: core.memoryPayload(target, memory) });
    for (const c of convs) items.push({ kind: 'chat', conv: c, name: c.name, payload: core.replicaPayload(c, opts.size, { lean: opts.lean }) });
    for (const it of items) {
      it.after = core.estimateTokens(it.payload.text) + core.estimateTokens(it.payload.fileText);
      it.before = it.kind === 'chat' ? Math.max(core.fullTokens(it.conv), it.after) : it.after;
    }
    if (!items.length) {
      status('Nothing to send.', { kind: 'warn' });
      return;
    }

    // One go-ahead with the cost up front; after that it runs on its own.
    if (!opts.resume) {
      const before = items.reduce((n, it) => n + it.before, 0);
      const after = items.reduce((n, it) => n + it.after, 0);
      const chatsKept = items.filter((it) => it.kind === 'chat').length;
      const lines = [];
      if (allTokens) lines.push(`You have ${chatsKept + leftOut} chats · about ${Math.round(allTokens).toLocaleString('en-US')} tokens.`);
      if (claudeSays) lines.push(`Your Claude chats are mostly about: ${claudeSays}.`);
      if (targetSays) lines.push(`${t.label} says you care about: ${targetSays}.`);
      if (filterHow) lines.push(`Recommended: ${chatsKept} (${filterHow === 'ai' ? 'picked by on-device AI' : 'quick check'}).`);
      lines.push(`Move ${items.length} to ${t.label}? About ${core.tokenLine(before, after)}.`);
      lines.push('Each one becomes a new chat there, with its conversation as context.');
      if (opts.auto) lines.push('It sends them for you.');
      const ask = lines.join('\n');
      const answer = await askConfirm(ask, leftConvs);
      // Chats the person added back from "not recommended".
      for (const uuid of answer.include) {
        const c = leftConvs.find((x) => x.uuid === uuid);
        if (!c) continue;
        const payload = core.replicaPayload(c, opts.size, { lean: opts.lean });
        const tok = core.estimateTokens(payload.text) + core.estimateTokens(payload.fileText);
        items.push({ kind: 'chat', conv: c, name: c.name, payload, after: tok, before: Math.max(core.fullTokens(c), tok) });
        convs.push(c);
        leftOut--;
      }
      if (!answer.yes) {
        if (preTab) chrome.windows.remove(preTab.windowId).catch(() => {});
        status('Cancelled. No chats were sent.', { kind: 'warn' });
        return;
      }
    }
    await saveRun({
      target,
      orgId: state.orgId,
      remaining: convs.map((c) => c.uuid),
      memoryPending: withMemory,
      opts: { size: opts.size, lean: opts.lean, auto: opts.auto, gapMs: opts.gapMs, agent: !!opts.agent },
    });
    $('resumeBox').hidden = true;

    state.run = { tabId: null, stop: false };
    $('runControls').hidden = false;
    pushLive();
    if (opts.agent && preTab) {
      state.run.tabId = preTab.tabId; // reuse the window opened to ask
      state.run.windowId = preTab.windowId;
      await navigate(state.run.tabId, t.url);
    } else if (opts.agent) {
      // Its own window, so you can keep using your other tabs.
      const win = await chrome.windows.create({ url: t.url, focused: true, width: 1100, height: 860 });
      state.run.tabId = win.tabs[0].id;
      state.run.windowId = win.id;
    } else {
      state.run.tabId = (await chrome.tabs.create({ url: t.url, active: true })).id;
    }
    await waitForLoad(state.run.tabId);

    for (let i = 0; i < items.length && !state.run.stop; i++) {
      const it = items[i];
      const head = `Chat ${i + 1} of ${items.length}`;
      const base = {
        composer: t.composer,
        send: t.send,
        stop: t.stop,
        mode: opts.auto ? 'auto' : 'wait',
        banner: head,
        manualTimeoutMs: opts.agent ? 90_000 : 30 * 60_000,
        waitAfterMs: i < items.length - 1 ? opts.gapMs : 0,
      };
      let r;
      for (let attempt = 0; ; attempt++) {
        status(`${head}: "${it.name}"${opts.auto ? '' : `\nPress send in the ${t.label} tab. The next chat opens by itself.`}`, {
          progress: i / items.length,
        });
        if (i > 0 || attempt > 0) await navigate(state.run.tabId, t.url);
        r = await exec(state.run.tabId, driveComposer, { ...base, ...it.payload });
        if (r && !r.ok && r.reason === 'attach-failed' && it.kind === 'chat') {
          // Couldn't attach the file: send a shortened copy typed straight in instead.
          await navigate(state.run.tabId, t.url);
          r = await exec(state.run.tabId, driveComposer, {
            ...base,
            ...core.replicaPayload(it.conv, core.INLINE_LIMIT - 1000, { lean: opts.lean }),
          });
        }
        // Not sent: the site may be limiting us. Wait, then try the same chat again.
        if (r && !r.ok && r.reason === 'not-sent' && opts.agent && attempt < BACKOFF_MIN.length && !state.run.stop) {
          await pause(BACKOFF_MIN[attempt], `${t.label} didn't take chat ${i + 1}. It may be limiting how fast messages are sent.`);
          if (state.run.stop) break;
          continue;
        }
        break;
      }

      if (r && r.ok) {
        done++;
        sentBefore += it.before;
        sentAfter += it.after;
        await markMoved(it.kind === 'chat' ? it.conv.uuid : MEMORY_KEY, target);
        if (it.kind === 'chat') state.selected.delete(it.conv.uuid);
        await tickRun(it);
        // Sent, but no reply came back: slow down before the next one.
        const limited = typeof r.replyChars === 'number' && !r.sawStop && (r.replyChars < 30 || r.limitHit);
        if (limited) {
          noReply++;
          if (opts.agent && i < items.length - 1 && !state.run.stop) {
            await pause(BACKOFF_MIN[Math.min(noReply - 1, BACKOFF_MIN.length - 1)], `${t.label} didn't answer chat ${i + 1}. It may be limiting how fast messages are sent.`);
          }
        }
        if (r.reason === 'stopped') break;
      } else if (r && r.reason === 'skipped') {
        skipped++;
        await tickRun(it);
      } else if (r && r.reason === 'stopped') {
        break;
      } else {
        problems.push(`${it.name}: ${REASONS[r && r.reason] || 'something went wrong'}`);
        if (r && (r.reason === 'no-composer' || r.reason === 'not-sent')) break; // keep it for Resume
        await tickRun(it); // give up on this one, carry on with the rest
      }
    }
  } catch (e) {
    problems.push(/No tab with id|closed/i.test(e.message) ? 'It stopped because its window or tab was closed.' : e.message);
  } finally {
    agentWindow = state.run && state.run.windowId;
    state.run = null;
    $('runControls').hidden = true;
    setBusy(false);
    renderList();
  }
  if (!items.length) return;

  const run = await loadRun();
  const left = run ? run.remaining.length + (run.memoryPending ? 1 : 0) : 0;
  if (run && !left) await clearRun();
  const lines = [`Moved ${done} of ${items.length} to ${t.label}.`];
  if (done) lines.push(`Sent about ${core.tokenLine(sentBefore, sentAfter)}.`);
  if (leftOut > 0) lines.push(`Didn't move ${leftOut} chat${leftOut === 1 ? '' : 's'} that weren't recommended. Turn off "Only important chats" to move them too.`);
  if (skipped) lines.push(`Skipped ${skipped}.`);
  if (noReply) lines.push(`${noReply} got no reply from ${t.label}, but your messages are there.`);
  if (left) lines.push(`${left} left. Press Resume at the top to carry on.`);
  if (problems.length) lines.push(...problems.slice(0, 6), problems.length > 6 ? `…and ${problems.length - 6} more.` : '');
  status(lines.filter(Boolean).join('\n'), { kind: problems.length || left ? 'warn' : 'ok', progress: done / items.length });
  // Clean finish: close the agent's window. Otherwise leave it open to look at.
  if (agentWindow != null && !left && !problems.length) chrome.windows.remove(agentWindow).catch(() => {});
  notify(left ? `Claude Chat Mover paused` : `Claude Chat Mover is done`, `Moved ${done} of ${items.length} chats to ${t.label}.${left ? ` ${left} left.` : ''}`);
  await showResume();
}

function replicate(target) {
  return runReplication(target, selectedIds(), {
    filter: $('filterImp').checked,
    interests: $('interests').value.trim(),
    size: $('size').value,
    lean: $('lean').checked,
    auto: $('autoSend').checked,
    gapMs: Math.min(600, Math.max(0, Number($('gap').value) || 0)) * 1000,
    withMemory: $('includeMemory').checked,
    agent: false,
  });
}

// "Do it for me": everything not yet moved there, sent for you, with Token saver on.
async function agentMove(target) {
  if (state.busy) return;
  if (!state.list.length) {
    await loadChats();
    if (!state.list.length) return;
  }
  const ids = state.list.filter((c) => !(state.moved[c.uuid] || {})[target]).map((c) => c.uuid);
  const memorySent = !!(state.moved[MEMORY_KEY] || {})[target];
  const { prefs = {}, interests = '' } = await chrome.storage.local.get(['prefs', 'interests']);
  await runReplication(target, ids, {
    ...AGENT, withMemory: !memorySent, agent: true, filter: prefs.filterImportant !== false,
    askTarget: prefs.askTarget === true, interests,
  });
}

async function agentNeon() {
  if (state.busy) return;
  if (!state.list.length) {
    await loadChats();
    if (!state.list.length) return;
  }
  if (!$('neonUrl').value.trim()) {
    $('advanced').open = true;
    $('neonUrl').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('neonUrl').focus();
    return status('Paste your Neon connection string, then tap Neon again.', { kind: 'warn' });
  }
  state.selected = new Set(state.list.map((c) => c.uuid));
  renderList();
  await saveToNeon();
}

async function resumeRun() {
  if (state.busy) return;
  const run = await loadRun();
  if (!run) return showResume();
  if (run.orgId) state.orgId = run.orgId;
  if (!state.list.length) {
    await loadChats();
    if (!state.list.length) return;
  }
  await runReplication(run.target, run.remaining, { ...run.opts, withMemory: run.memoryPending, resume: true });
}

async function signalRun(flag) {
  if (!state.run) return;
  if (flag === 'stop') state.run.stop = true;
  if (state.run.tabId != null) {
    try {
      await exec(state.run.tabId, setMoverFlag, flag);
    } catch {
      /* tab gone */
    }
  }
  if (flag === 'stop') status('Stopping after this step…');
}

// ---------------- Neon ----------------

async function rememberNeon(conn) {
  if ($('neonRemember').checked) await chrome.storage.local.set({ neonUrl: conn });
  else await chrome.storage.local.remove('neonUrl');
}

async function testNeon() {
  const conn = $('neonUrl').value.trim();
  const err = validateNeonUrl(conn);
  if (err) return status(err, { kind: 'error' });
  setBusy(true);
  try {
    status('Connecting to Neon…');
    const r = await neonQuery(conn, { query: 'SELECT current_database()', params: [] });
    await rememberNeon(conn);
    const db = r && r.rows && r.rows[0] ? r.rows[0][0] : 'your database';
    status(`Connected to "${db}" on Neon.`, { kind: 'ok' });
  } catch (e) {
    fail(e);
  } finally {
    setBusy(false);
  }
}

// Saves chats (and memory) to Neon. Used by the Neon button and by plans.
async function saveConvsToNeon(conn, convs, memory = '') {
  status('Connecting to Neon and setting up tables…');
  await neonQuery(conn, { queries: core.NEON_SCHEMA.map((query) => ({ query, params: [] })) });
  if (memory) await neonQuery(conn, { query: core.INSERT_MEMORY, params: [memory] });
  let messages = 0;
  for (let i = 0; i < convs.length; i++) {
    status(`Saving to Neon: ${i + 1} of ${convs.length}`, { progress: i / convs.length });
    for (const batch of core.neonConversationBatches(convs[i])) await neonQuery(conn, { queries: batch });
    messages += convs[i].messages.length;
    await markMoved(convs[i].uuid, 'neon');
  }
  return messages;
}

async function saveToNeon() {
  const conn = $('neonUrl').value.trim();
  const err = validateNeonUrl(conn);
  if (err) return status(err, { kind: 'error' });
  const ids = selectedIds();
  const memory = $('memory').value.trim();
  if (!ids.length && !memory) return status('Pick at least one chat first.', { kind: 'error' });
  setBusy(true);
  try {
    const { convs, failed } = ids.length ? await ensureDetails(ids) : { convs: [], failed: [] };
    const messages = await saveConvsToNeon(conn, convs, memory);
    await rememberNeon(conn);
    renderList();
    const lines = [`Saved ${convs.length} chats (${messages} messages) to Neon, in the tables claude_conversations and claude_messages.`];
    if (memory) lines.push('Your memory is in the claude_memory table.');
    if (failed.length) lines.push(`${failed.length} couldn't be read from Claude: ${failed.slice(0, 5).join(', ')}`);
    status(lines.join('\n'), { kind: failed.length ? 'warn' : 'ok', progress: 1 });
  } catch (e) {
    fail(e);
  } finally {
    setBusy(false);
  }
}

// ---------------- Plan: which kind of chat goes where ----------------

const planState = { wires: [], typeOf: new Map(), overrides: {}, pick: null, focus: 'overall' };
const destLabel = (d) => (d === 'neon' ? 'Neon' : core.TARGETS[d].label);

async function loadPlan() {
  const { plan, typeOverrides = {} } = await chrome.storage.local.get(['plan', 'typeOverrides']);
  planState.wires = plan && Array.isArray(plan.wires) ? plan.wires : core.suggestedWires('best');
  planState.overrides = typeOverrides;
}
const savePlan = () => chrome.storage.local.set({ plan: { wires: planState.wires } });

function setWires(w) {
  planState.wires = w.filter(([t, d], i, a) => a.findIndex(([t2, d2]) => t2 === t && d2 === d) === i);
  savePlan();
  drawBoard();
}
function toggleWire(type, dest) {
  const has = planState.wires.some(([t, d]) => t === type && d === dest);
  setWires(has ? planState.wires.filter(([t, d]) => !(t === type && d === dest)) : [...planState.wires, [type, dest]]);
}

// Sorts the loaded chats into types: your own choice first, then the sorter.
async function sortChats(convsByUuid) {
  planState.typeOf.clear();
  for (const c of state.list) {
    const conv = (convsByUuid && convsByUuid.get(c.uuid)) || { name: c.name, messages: [] };
    planState.typeOf.set(c.uuid, planState.overrides[c.uuid] || core.classifyChat(conv));
  }
}

function typeCounts() {
  const n = {};
  for (const t of planState.typeOf.values()) n[t] = (n[t] || 0) + 1;
  return n;
}

function buildBoard() {
  const src = $('srcCol');
  const dst = $('dstCol');
  src.textContent = '';
  dst.textContent = '';
  for (const t of core.ROUTE_TYPES) {
    const n = document.createElement('div');
    n.className = 'node src';
    n.dataset.type = t.id;
    n.innerHTML = '<span class="ico"></span><span class="txt"><b></b><small class="count"></small></span><i class="port"></i>';
    n.querySelector('.ico').textContent = t.icon;
    n.querySelector('b').textContent = t.label;
    src.appendChild(n);
  }
  for (const d of core.PLAN_DESTS) {
    const n = document.createElement('div');
    n.className = 'node dst' + (d === 'neon' ? ' db' : '');
    n.dataset.dest = d;
    n.innerHTML = '<i class="port"></i><span class="txt"><b></b><small></small></span>';
    n.querySelector('b').textContent = destLabel(d);
    n.querySelector('small').textContent = d === 'neon' ? 'database' : d === 'openwebui' ? 'on your computer' : core.TARGETS[d].open ? 'open source' : '';
    dst.appendChild(n);
  }
  wireBoardEvents();
}

function portPoint(node, side) {
  const b = $('board').getBoundingClientRect();
  const r = node.getBoundingClientRect();
  return { x: (side === 'right' ? r.right : r.left) - b.left, y: r.top + r.height / 2 - b.top };
}
const curve = (a, b) => {
  const dx = Math.max(40, (b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
};

function drawBoard() {
  const svg = $('wires');
  const b = $('board').getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${b.width} ${b.height}`);
  svg.querySelectorAll('.wire, .hit').forEach((e) => e.remove());
  const counts = typeCounts();
  document.querySelectorAll('.node.src').forEach((n) => {
    const t = n.dataset.type;
    const c = counts[t];
    n.querySelector('.count').textContent = planState.typeOf.size ? `${c || 0} chat${c === 1 ? '' : 's'}` : '';
    n.classList.toggle('wired', planState.wires.some(([x]) => x === t));
    n.classList.toggle('picked', planState.pick === t);
  });
  document.querySelectorAll('.node.dst').forEach((n) => n.classList.toggle('wired', planState.wires.some(([, d]) => d === n.dataset.dest)));
  for (const [t, d] of planState.wires) {
    const s = document.querySelector(`.node.src[data-type="${t}"]`);
    const e = document.querySelector(`.node.dst[data-dest="${d}"]`);
    if (!s || !e) continue;
    const path = curve(portPoint(s, 'right'), portPoint(e, 'left'));
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hit.setAttribute('d', path);
    hit.setAttribute('class', 'hit');
    const w = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    w.setAttribute('d', path);
    w.setAttribute('class', 'wire' + (d === 'neon' ? ' db' : ''));
    hit.addEventListener('mouseenter', () => w.classList.add('hot'));
    hit.addEventListener('mouseleave', () => w.classList.remove('hot'));
    hit.addEventListener('click', () => toggleWire(t, d));
    hit.appendChild(Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'title'), { textContent: `${t} → ${destLabel(d)} (click to remove)` }));
    svg.append(w, hit);
  }
  renderSuggest();
  renderPlanSummary();
}

function renderSuggest() {
  const t = planState.focus;
  const s = core.SUGGESTIONS[t] || core.SUGGESTIONS.overall;
  const label = t === 'overall' ? 'Overall' : core.ROUTE_TYPES.find((x) => x.id === t).label;
  const box = $('suggestBox');
  box.textContent = '';
  const h = document.createElement('p');
  h.innerHTML = '<b></b> · Best: <span class="pill2 best"></span> · Best open-source: <span class="pill2 open"></span>';
  h.querySelector('b').textContent = label;
  h.querySelector('.best').textContent = destLabel(s.best);
  h.querySelector('.open').textContent = destLabel(s.open);
  const why = document.createElement('p');
  why.className = 'why';
  why.textContent = s.why + ' ';
  if (s.src) {
    const a = document.createElement('a');
    a.href = s.src;
    a.target = '_blank';
    a.textContent = 'Source';
    why.appendChild(a);
  }
  box.append(h, why);
  if (t !== 'overall') {
    const row = document.createElement('div');
    row.className = 'row tight';
    for (const [kind, txt] of [['best', 'Use best'], ['open', 'Use open-source']]) {
      const b = document.createElement('button');
      b.className = 'act';
      b.textContent = txt;
      b.onclick = () => setWires([...planState.wires.filter(([x, d]) => x !== t || d === 'neon'), [t, s[kind]]]);
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

function renderPlanSummary() {
  const per = {};
  let skipped = 0;
  for (const [uuid, t] of planState.typeOf) {
    const dests = planState.wires.filter(([x]) => x === t).map(([, d]) => d);
    if (!dests.length) skipped++;
    for (const d of dests) if (!(state.moved[uuid] || {})[d]) per[d] = (per[d] || 0) + 1;
  }
  const parts = Object.entries(per).map(([d, n]) => `${destLabel(d)} ${n}`);
  $('planSummary').textContent = planState.typeOf.size
    ? (parts.length ? parts.join(' · ') : 'Nothing new to move') + (skipped ? ` · not in plan ${skipped}` : '')
    : `${planState.wires.length} connection${planState.wires.length === 1 ? '' : 's'}`;
}

// Chats of one type, with a menu to move a chat to another type.
function renderTypeList(type) {
  const box = $('typeList');
  const chats = state.list.filter((c) => planState.typeOf.get(c.uuid) === type);
  box.hidden = !chats.length;
  box.textContent = '';
  if (!chats.length) return;
  const h = document.createElement('p');
  h.className = 'muted';
  h.textContent = `${core.ROUTE_TYPES.find((x) => x.id === type).label}: ${chats.length} chats. Wrong type? Change it here.`;
  box.appendChild(h);
  for (const c of chats.slice(0, 200)) {
    const row = document.createElement('div');
    row.className = 'trow';
    const name = document.createElement('span');
    name.textContent = c.name;
    const sel = document.createElement('select');
    for (const t of core.ROUTE_TYPES) sel.appendChild(Object.assign(document.createElement('option'), { value: t.id, textContent: t.label }));
    sel.value = type;
    sel.onchange = async () => {
      planState.overrides[c.uuid] = sel.value;
      planState.typeOf.set(c.uuid, sel.value);
      await chrome.storage.local.set({ typeOverrides: planState.overrides });
      drawBoard();
      renderTypeList(type);
    };
    row.append(name, sel);
    box.appendChild(row);
  }
}

function wireBoardEvents() {
  const svg = $('wires');
  let drag = null;
  const temp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  temp.setAttribute('class', 'wire temp');
  document.querySelectorAll('.node.src').forEach((n) => {
    n.addEventListener('pointerdown', (e) => {
      if (state.busy) return;
      e.preventDefault();
      drag = { type: n.dataset.type, x: e.clientX, y: e.clientY, moved: false, from: portPoint(n, 'right') };
      svg.appendChild(temp);
    });
    n.addEventListener('mouseenter', () => { planState.focus = n.dataset.type; renderSuggest(); });
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 6) drag.moved = true;
    const b = $('board').getBoundingClientRect();
    temp.setAttribute('d', curve(drag.from, { x: e.clientX - b.left, y: e.clientY - b.top }));
    document.querySelectorAll('.node.dst').forEach((d) => d.classList.remove('target'));
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const dn = over && over.closest('.node.dst');
    if (dn) dn.classList.add('target');
  });
  window.addEventListener('pointerup', (e) => {
    if (!drag) return;
    temp.remove();
    document.querySelectorAll('.node.dst').forEach((d) => d.classList.remove('target'));
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const dn = over && over.closest('.node.dst');
    if (drag.moved && dn) {
      toggleWire(drag.type, dn.dataset.dest);
      planState.pick = null;
    } else if (!drag.moved) {
      // A tap: pick this type (then tap a destination), and list its chats.
      planState.pick = planState.pick === drag.type ? null : drag.type;
      planState.focus = drag.type;
      renderTypeList(drag.type);
      drawBoard();
    }
    drag = null;
  });
  document.querySelectorAll('.node.dst').forEach((n) => n.addEventListener('click', () => {
    if (planState.pick) {
      toggleWire(planState.pick, n.dataset.dest);
      planState.pick = null;
      drawBoard();
    }
  }));
  window.addEventListener('resize', drawBoard);
}

async function sortForBoard() {
  if (state.busy) return;
  if (!state.list.length) {
    await loadChats();
    if (!state.list.length) return;
  }
  const cached = await chrome.storage.local.get(state.list.map((c) => 'c:' + c.uuid));
  const byUuid = new Map(Object.values(cached).map((c) => [c.uuid, c]));
  await sortChats(byUuid);
  drawBoard();
  status(`Sorted ${state.list.length} chats by type. Tap a type to see its chats.`, { kind: 'ok' });
}

async function runPlan() {
  if (state.busy) return;
  await loadPlan();
  if (!planState.wires.length) return status('Connect at least one chat type to a destination first.', { kind: 'warn' });
  if (!state.list.length) {
    await loadChats();
    if (!state.list.length) return;
  }
  const needsNeon = planState.wires.some(([, d]) => d === 'neon');
  const conn = $('neonUrl').value.trim() || (await chrome.storage.local.get('neonUrl')).neonUrl || '';
  if (needsNeon && validateNeonUrl(conn)) {
    $('advanced').open = true;
    $('step3').hidden = false;
    $('neonUrl').focus();
    return status('Your plan saves to Neon: paste your Neon connection string, press Test, then run the plan again.', { kind: 'warn' });
  }

  // Read every chat (saved copies make this quick), then sort into types.
  setBusy(true);
  let convs = [];
  try {
    ({ convs } = await ensureDetails(state.list.map((c) => c.uuid), 'Reading your chats'));
  } catch (e) {
    fail(e);
    setBusy(false);
    return;
  }
  setBusy(false);
  await sortChats(new Map(convs.map((c) => [c.uuid, c])));
  if ($('board')) drawBoard();

  const buckets = new Map();
  let skipped = 0;
  for (const c of convs) {
    const dests = planState.wires.filter(([t]) => t === planState.typeOf.get(c.uuid)).map(([, d]) => d);
    if (!dests.length) skipped++;
    for (const d of dests) {
      if ((state.moved[c.uuid] || {})[d]) continue; // already there
      if (!buckets.has(d)) buckets.set(d, []);
      buckets.get(d).push(c);
    }
  }
  if (!buckets.size) return status('Everything in your plan is already moved.', { kind: 'ok' });

  const allTokens = convs.reduce((n, c) => n + core.fullTokens(c), 0);
  const lines = [`You have ${convs.length} chats · about ${Math.round(allTokens).toLocaleString('en-US')} tokens.`];
  const order = core.PLAN_DESTS.filter((d) => buckets.has(d)).sort((a, b) => (a === 'neon' ? -1 : b === 'neon' ? 1 : 0));
  for (const d of order) {
    const list = buckets.get(d);
    if (d === 'neon') { lines.push(`Neon: ${list.length} chats, saved in full.`); continue; }
    const before = list.reduce((n, c) => n + core.fullTokens(c), 0);
    const after = list.reduce((n, c) => { const p = core.replicaPayload(c, AGENT.size, { lean: AGENT.lean }); return n + core.estimateTokens(p.text) + core.estimateTokens(p.fileText); }, 0);
    lines.push(`${destLabel(d)}: ${list.length} chats · ${core.tokenLine(before, after)}.`);
  }
  if (skipped) lines.push(`Not in your plan: ${skipped} chats (not moved).`);
  lines.push('Each one becomes a new chat there. Neon goes first, then each AI in turn.');
  const answer = await askConfirm(lines.join('\n'));
  if (!answer.yes) return status('Cancelled. Nothing was sent.', { kind: 'warn' });

  const done = [];
  if (buckets.has('neon')) {
    setBusy(true);
    try {
      await saveConvsToNeon(conn, buckets.get('neon'));
      done.push(`Neon ${buckets.get('neon').length}`);
    } catch (e) {
      fail(e);
      done.push('Neon failed');
    } finally {
      setBusy(false);
    }
  }
  const memory = $('memory').value.trim();
  for (const d of order.filter((x) => x !== 'neon')) {
    const memorySent = !!(state.moved[MEMORY_KEY] || {})[d];
    await runReplication(d, buckets.get(d).map((c) => c.uuid), {
      ...AGENT, agent: true, filter: false, resume: true, withMemory: !!memory && !memorySent,
    });
    const moved = buckets.get(d).filter((c) => (state.moved[c.uuid] || {})[d]).length;
    done.push(`${destLabel(d)} ${moved}/${buckets.get(d).length}`);
    if ((await loadRun()) && (await loadRun()).remaining.length) break; // stopped part-way: Resume, then run the plan again
  }
  const msg = `Plan done: ${done.join(' · ')}.` + (skipped ? ` ${skipped} chats weren't in your plan.` : '') + ' Run the plan again any time: chats already moved are skipped.';
  const allOk = done.every((x) => !/failed/.test(x) && (!/\//.test(x) || /(\d+)\/\1$/.test(x)));
  status(msg, { kind: allOk ? 'ok' : 'warn' });
  notify('Your plan is done', done.join(' · '));
  if ($('board')) drawBoard();
}

// ---------------- On-device AI setup ----------------

async function showAiState() {
  const a = await aiAvailability();
  $('aiState').textContent =
    a === 'available' ? 'On-device AI is ready.'
      : a === 'downloadable' || a === 'downloading' ? 'On-device AI can be downloaded (one time).'
        : 'On-device AI isn\'t available on this computer. A quick check is used instead.';
  $('aiSetup').hidden = !(a === 'downloadable' || a === 'downloading');
}

async function setupAi() {
  try {
    status('Downloading the on-device AI…', { progress: 0 });
    const s = await LanguageModel.create({
      ...AI_LANG,
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => status('Downloading the on-device AI…', { progress: e.loaded }));
      },
    });
    s.destroy();
    status('On-device AI is ready.', { kind: 'ok' });
  } catch (e) {
    fail(e);
  }
  showAiState();
}

// ---------------- Setup ----------------

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('c:'));
  await chrome.storage.local.remove(keys);
  status(`Cleared saved copies of ${keys.length} chats. They'll be read from Claude again next time.`, { kind: 'ok' });
}

async function savePrefs() {
  const { prefs: old = {} } = await chrome.storage.local.get('prefs');
  chrome.storage.local.set({
    prefs: {
      ...old,
      size: $('size').value,
      filterImportant: $('filterImp').checked,
      readMode: $('readMode').value,
      lean: $('lean').checked,
      autoSend: $('autoSend').checked,
      gap: $('gap').value,
      includeMemory: $('includeMemory').checked,
      packMode: $('packMode').value,
    },
  });
}

async function init() {
  for (const [key, s] of Object.entries(core.SIZES)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = s.label;
    $('size').appendChild(opt);
  }
  $('size').value = 'medium';

  // A card for each open-source AI on the full page.
  for (const [key, tg] of Object.entries(core.TARGETS)) {
    if (!tg.open) continue;
    const card = document.createElement('div');
    card.className = 'target';
    const h = document.createElement('h3');
    h.textContent = tg.label;
    const rep = document.createElement('button');
    rep.className = 'primary act replicate';
    rep.dataset.target = key;
    rep.textContent = 'Chat by chat';
    const pk = document.createElement('button');
    pk.className = 'act pack';
    pk.dataset.target = key;
    pk.textContent = 'As one file';
    card.append(h, rep, pk);
    if (tg.local) {
      const inp = document.createElement('input');
      inp.id = 'openwebuiUrl';
      inp.placeholder = tg.url;
      inp.title = 'Where your Open WebUI runs';
      card.insertBefore(inp, rep);
    }
    $('targetsOpen').appendChild(card);
  }
  const { targetUrls: savedUrls = {} } = await chrome.storage.local.get('targetUrls');
  Object.assign(targetUrls, savedUrls);
  if ($('openwebuiUrl')) {
    $('openwebuiUrl').value = targetUrls.openwebui || '';
    $('openwebuiUrl').addEventListener('change', async () => {
      let v = $('openwebuiUrl').value.trim();
      if (v && !/^https?:\/\//.test(v)) v = 'http://' + v;
      if (v && !v.endsWith('/')) v += '/';
      if (v) targetUrls.openwebui = v; else delete targetUrls.openwebui;
      await chrome.storage.local.set({ targetUrls: { ...targetUrls } });
    });
  }

  const saved = await chrome.storage.local.get(['neonUrl', 'moved', 'memory', 'prefs']);
  state.moved = saved.moved || {};
  if (saved.neonUrl) {
    $('neonUrl').value = saved.neonUrl;
    $('neonRemember').checked = true;
  }
  if (saved.memory) {
    $('memory').value = saved.memory;
    $('memoryBox').open = true;
  }
  const p = saved.prefs || {};
  if (p.size && core.SIZES[p.size]) $('size').value = p.size;
  if (p.readMode) $('readMode').value = p.readMode;
  if (typeof p.filterImportant === 'boolean') $('filterImp').checked = p.filterImportant;
  const { interests = '' } = await chrome.storage.local.get('interests');
  $('interests').value = interests;
  $('interests').addEventListener('change', () => chrome.storage.local.set({ interests: $('interests').value.trim() }));
  $('aiSetup').addEventListener('click', setupAi);
  showAiState();
  if (typeof p.lean === 'boolean') $('lean').checked = p.lean;
  if (typeof p.autoSend === 'boolean') $('autoSend').checked = p.autoSend;
  if (p.gap !== undefined) $('gap').value = p.gap;
  if (typeof p.includeMemory === 'boolean') $('includeMemory').checked = p.includeMemory;
  if (p.packMode) $('packMode').value = p.packMode;

  $('loadBtn').addEventListener('click', loadChats);
  $('orgSelect').addEventListener('change', () => {
    state.orgId = $('orgSelect').value;
    loadChats();
  });
  $('search').addEventListener('input', renderList);
  $('selAll').addEventListener('click', () => {
    visibleChats().forEach((c) => state.selected.add(c.uuid));
    renderList();
  });
  $('selNone').addEventListener('click', () => {
    visibleChats().forEach((c) => state.selected.delete(c.uuid));
    renderList();
  });
  $('chatList').addEventListener('change', (e) => {
    const cb = e.target;
    if (!cb.dataset || !cb.dataset.uuid) return;
    if (cb.checked) state.selected.add(cb.dataset.uuid);
    else state.selected.delete(cb.dataset.uuid);
    updateCount();
  });
  let memTimer;
  $('memory').addEventListener('input', () => {
    clearTimeout(memTimer);
    memTimer = setTimeout(() => chrome.storage.local.set({ memory: $('memory').value }), 500);
  });
  document.querySelectorAll('.agent-go').forEach((b) => b.addEventListener('click', () => agentMove(b.dataset.target)));
  $('agentNeon').addEventListener('click', agentNeon);
  $('resumeBtn').addEventListener('click', resumeRun);
  $('discardBtn').addEventListener('click', async () => {
    await clearRun();
    await showResume();
  });
  document.querySelectorAll('.replicate').forEach((b) => b.addEventListener('click', () => replicate(b.dataset.target)));
  document.querySelectorAll('.pack').forEach((b) => b.addEventListener('click', () => sendPack(b.dataset.target)));
  $('neonTest').addEventListener('click', testNeon);
  $('neonSave').addEventListener('click', saveToNeon);
  $('neonRemember').addEventListener('change', () => {
    if (!$('neonRemember').checked) chrome.storage.local.remove('neonUrl');
  });
  $('dlJson').addEventListener('click', () => download('json'));
  $('dlMd').addEventListener('click', () => download('md'));
  $('clearCache').addEventListener('click', clearCache);
  $('skipBtn').addEventListener('click', () => signalRun('skip'));
  $('stopBtn').addEventListener('click', () => signalRun('stop'));
  ['size', 'filterImp', 'readMode', 'lean', 'autoSend', 'gap', 'includeMemory', 'packMode'].forEach((id) => $(id).addEventListener('change', savePrefs));
  await showResume();
  await loadPlan();
  buildBoard();
  drawBoard();
  $('planSuggest').addEventListener('click', () => setWires(core.suggestedWires('best')));
  $('planOpen').addEventListener('click', () => setWires(core.suggestedWires('open')));
  $('planShuffle').addEventListener('click', () => setWires(core.randomWires()));
  $('planClear').addEventListener('click', () => setWires([]));
  $('planSort').addEventListener('click', sortForBoard);
  $('planRun').addEventListener('click', runPlan);
  window.addEventListener('beforeunload', (e) => {
    if (state.busy) e.preventDefault();
  });
}

// Popup controls: Stop and Skip arrive through storage.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.control && changes.control.newValue) {
    signalRun(changes.control.newValue.cmd);
  }
});

async function runFromPopup() {
  setInterval(pushLive, 5000); // heartbeat, so the popup knows this tab is alive
  const what = PARAMS.get('run');
  try {
    if (what === 'resume') await resumeRun();
    else if (what === 'plan') await runPlan();
    else if (what === 'neon') await agentNeon();
    else if (core.TARGETS[what]) await agentMove(what);
  } catch (e) {
    fail(e);
  }
  state.busy = false;
  pushLive();
  // Job done: close this background tab. The result stays in the popup.
  const tab = await chrome.tabs.getCurrent();
  if (tab) setTimeout(() => chrome.tabs.remove(tab.id).catch(() => {}), 1500);
}

init()
  .then(() => {
    if (location.hash === '#plan') $('planCard').scrollIntoView({ block: 'start' });
    if (location.hash === '#neon') {
      $('advanced').open = true;
      $('step3').hidden = false;
      $('neonRemember').checked = true;
      $('neonUrl').focus();
      status('Paste your Neon connection string and press Test. Then tap Neon in the popup.', { kind: 'warn' });
    }
    return HEADLESS ? runFromPopup() : null;
  })
  .catch(fail);
