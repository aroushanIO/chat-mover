// injectors.js: functions that run inside the ChatGPT / DeepSeek tab through
// chrome.scripting.executeScript. Each one must be fully self-contained:
// Chrome copies the function's source into the page, so it can't use
// anything defined outside it.

// Fills the chat box (and attaches a file if given), then depending on `send`:
//   'none' : stop there; you press send yourself
//   'wait' : wait for you to press send, then wait for the reply to finish
//   'auto' : press send itself, then wait for the reply to finish
export async function driveComposer(opts) {
  const {
    composer, send: sendSel = [], stop: stopSel = [], reply: replySel = [],
    text, fileText, fileName,
    mode = 'none', banner = '', waitAfterMs = 0, manualTimeoutMs = 30 * 60 * 1000,
  } = opts;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__chatMoverStop = false;
  window.__chatMoverSkip = false;
  const halted = () => (window.__chatMoverStop ? 'stopped' : window.__chatMoverSkip ? 'skipped' : null);
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const first = (sels) => {
    for (const s of sels) {
      let list = [];
      try { list = document.querySelectorAll(s); } catch { continue; }
      for (const el of list) if (visible(el)) return el;
    }
    return null;
  };
  const waitFor = async (fn, ms) => {
    const end = Date.now() + ms;
    let v;
    while (!(v = fn()) && Date.now() < end && !halted()) await sleep(300);
    return v;
  };
  const boxText = (el) => (el ? (el.value !== undefined ? el.value : el.innerText || '') : '').trim();

  // Small banner at the top of the page so you can see what's going on.
  let bar = document.getElementById('__chatMoverBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = '__chatMoverBar';
    bar.style.cssText =
      'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
      'background:#1f2937;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:8px 14px;' +
      'border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:80vw;pointer-events:none';
    document.documentElement.appendChild(bar);
  }
  const say = (msg) => { bar.textContent = (banner ? banner + ': ' : '') + msg; };
  const done = (result) => {
    if (bar && result.ok && mode === 'none') say('Ready. Check it, then press send.');
    else if (bar) bar.remove();
    return result;
  };

  say('Waiting for the chat box…');
  let box = await waitFor(() => first(composer), 30000);
  if (halted()) return done({ ok: false, reason: halted() });
  if (!box) return done({ ok: false, reason: 'no-composer' });

  // 1) Attach the file, if there is one.
  let attached = false;
  if (fileText) {
    say('Attaching file…');
    const stem = fileName.replace(/\.[^.]+$/, '');
    const shows = () => document.body.innerText.includes(stem);
    const makeDT = () => {
      const dt = new DataTransfer();
      dt.items.add(new File([fileText], fileName, { type: 'text/plain' }));
      return dt;
    };
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter(
      (i) => !i.disabled && !/^\s*image\/[^,]*\s*$/.test(i.accept || ''),
    );
    if (inputs[0]) {
      try {
        inputs[0].files = makeDT().files;
        inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
        attached = !!(await waitFor(shows, 8000));
      } catch { /* try paste next */ }
    }
    if (!attached && !halted()) {
      try {
        box.focus();
        box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: makeDT(), bubbles: true, cancelable: true }));
        attached = !!(await waitFor(shows, 8000));
      } catch { /* give up on attaching */ }
    }
    box = first(composer) || box;
    // When sending on our own, a missing file would ruin the message, so stop.
    // When you send it yourself, carry on: the app downloads the file for you to attach.
    if (!attached && mode !== 'none') return done({ ok: false, reason: 'attach-failed', attached });
  }

  // 2) Type the message.
  say('Filling in the message…');
  box.focus();
  if (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) {
    const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch { /* fall through */ }
    if (!ok || !boxText(box)) {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }
  }
  await sleep(400);
  if (!boxText(first(composer) || box)) return done({ ok: false, reason: 'fill-failed', attached });
  if (mode === 'none') return done({ ok: true, attached, sent: false });

  // 3) Send, or wait for you to send.
  const startHref = location.href;
  const wasSent = () => location.href !== startHref || !boxText(first(composer));
  let sent = false;
  if (mode === 'auto') {
    say('Sending…');
    const enabledSend = () => {
      const b = first(sendSel);
      return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null;
    };
    // Uploads can take a while. If the page has no send button we know of, stop
    // looking after 3 seconds and press Enter instead.
    const t0 = Date.now();
    const btn = await waitFor(
      () => enabledSend() || (!first(sendSel) && Date.now() - t0 > 3000 && (!fileText || Date.now() - t0 > 8000) ? 'enter' : null),
      fileText ? 90000 : 10000,
    );
    if (halted()) return done({ ok: false, reason: halted(), attached });
    if (btn && btn !== 'enter') btn.click();
    else {
      const b = first(composer) || box;
      b.focus();
      const ev = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      b.dispatchEvent(new KeyboardEvent('keydown', ev));
      b.dispatchEvent(new KeyboardEvent('keypress', ev));
      b.dispatchEvent(new KeyboardEvent('keyup', ev));
    }
    sent = !!(await waitFor(wasSent, 20000));
  }
  if (!sent) {
    say(mode === 'auto' ? "Couldn't press send. Please press send to continue." : 'Press send to continue.');
    sent = !!(await waitFor(wasSent, manualTimeoutMs));
    if (halted()) return done({ ok: false, reason: halted(), attached });
    if (!sent) return done({ ok: false, reason: 'not-sent', attached });
  }

  // 4) Wait for the reply to finish: no stop button and the page text stops changing.
  say('Waiting for the reply…');
  const lenAtSend = document.body.innerText.length;
  let sawStop = false;
  for (let k = 0; k < 8 && !halted(); k++) {
    if (first(stopSel)) sawStop = true;
    await sleep(500);
  }
  const end = Date.now() + 4 * 60 * 1000;
  let last = -1;
  let still = 0;
  while (Date.now() < end && !halted()) {
    const len = document.body.innerText.length;
    const generating = !!first(stopSel);
    if (generating) sawStop = true;
    still = len === last && !generating ? still + 1 : 0;
    last = len;
    if (still >= 4) break;
    await sleep(1000);
  }
  // A stop button showing up means a reply was being written. Without one, how
  // much the page grew tells us: close to nothing means no reply came, which
  // usually means the site is limiting how fast you send.
  const finalText = document.body.innerText;
  const replyChars = Math.max(0, finalText.length - lenAtSend);
  const limitHit = !sawStop &&
    /(reached (the |your )?(\w+ )?limit|usage (cap|limit)|too many (requests|messages)|rate limit|try again (later|in \d))/i
      .test(finalText.slice(-800));
  if (waitAfterMs > 0 && !halted()) {
    say(`Next chat in ${Math.round(waitAfterMs / 1000)}s…`);
    await sleep(waitAfterMs);
  }
  // The reply's text: the last answer on the page, or else what was added after sending.
  let replyText = '';
  for (const sel of replySel) {
    let list = [];
    try { list = document.querySelectorAll(sel); } catch { continue; }
    if (list.length) { replyText = (list[list.length - 1].innerText || '').trim(); break; }
  }
  if (!replyText) replyText = finalText.slice(lenAtSend).trim();
  const result = { ok: true, attached, sent: true, replyChars, limitHit, sawStop, replyText: replyText.slice(0, 2000) };
  if (window.__chatMoverStop) result.reason = 'stopped';
  return done(result);
}

// Sets the stop/skip flag that driveComposer checks while it waits.
export function setMoverFlag(flag) {
  if (flag === 'stop') window.__chatMoverStop = true;
  if (flag === 'skip') window.__chatMoverSkip = true;
  return true;
}

// Reads one open claude.ai chat off the page: scrolls up until no older
// messages load, then scrolls down, collecting every message on the way.
export async function scrapeChatPage({ user, assistant }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sel = [...user, ...assistant].join(',');
  const isUser = (el) => user.some((s) => el.matches(s));
  const nodes = () => {
    const all = [...document.querySelectorAll(sel)];
    return all.filter((el) => !all.some((o) => o !== el && o.contains(el))); // drop nested matches
  };
  // Wait for the chat to render.
  const end = Date.now() + 30000;
  while (!nodes().length && Date.now() < end) await sleep(400);
  if (!nodes().length) return { ok: false, reason: 'no-messages', title: document.title };

  const scrollerOf = (el) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const st = getComputedStyle(n);
      if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight > n.clientHeight + 10) return n;
    }
    return document.scrollingElement || document.documentElement;
  };
  const scroller = scrollerOf(nodes()[0]);

  // Collect in order, without repeats, even if the page adds older messages
  // above or swaps messages out: each pass is merged by page order.
  const order = []; // [{ key, role, text }]
  const grab = () => {
    let prev = -1;
    for (const el of nodes()) {
      const text = (el.innerText || '').trim();
      if (!text) continue;
      const role = isUser(el) ? 'user' : 'assistant';
      const key = role + '|' + text.length + '|' + text.slice(0, 120) + '|' + text.slice(-60);
      const at = order.findIndex((o) => o.key === key);
      if (at >= 0) { prev = at; continue; }
      order.splice(prev + 1, 0, { key, role, text });
      prev = prev + 1;
    }
  };

  // Up to the top until nothing older loads.
  let lastH = -1, still = 0;
  for (let k = 0; k < 200 && still < 3; k++) {
    scroller.scrollTop = 0;
    await sleep(700);
    grab();
    still = scroller.scrollHeight === lastH ? still + 1 : 0;
    lastH = scroller.scrollHeight;
  }
  // Then down, a screen at a time.
  for (let k = 0; k < 2000; k++) {
    grab();
    const before = scroller.scrollTop;
    scroller.scrollTop = before + scroller.clientHeight * 0.8;
    await sleep(250);
    if (scroller.scrollTop <= before + 1) { await sleep(500); grab(); break; }
  }
  const title = document.title.replace(/\s*[-–|]\s*Claude\s*$/i, '').trim();
  return { ok: true, title, messages: order.map(({ role, text }) => ({ role, text })) };
}

// Reads the list of chats off claude.ai/recents, scrolling until no more load.
export async function scrapeRecents() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const links = () => [...document.querySelectorAll('a[href*="/chat/"]')];
  const end = Date.now() + 30000;
  while (!links().length && Date.now() < end) await sleep(400);
  const found = new Map();
  let still = 0;
  for (let k = 0; k < 500 && still < 4; k++) {
    const before = found.size;
    for (const a of links()) {
      const m = a.getAttribute('href').match(/\/chat\/([0-9a-f-]{36})/i);
      if (m && !found.has(m[1])) {
        const name = (a.querySelector('[class*="truncate"]') || a).innerText.split('\n')[0].trim();
        found.set(m[1], name || 'Untitled chat');
      }
    }
    // Click "Load more" style buttons, then scroll the last link into view.
    const more = [...document.querySelectorAll('button')].find((b) => /^(load|show) more/i.test(b.innerText.trim()));
    if (more) more.click();
    const all = links();
    if (all.length) all[all.length - 1].scrollIntoView({ block: 'end' });
    window.scrollTo(0, document.body.scrollHeight);
    await sleep(900);
    still = found.size === before ? still + 1 : 0;
  }
  return [...found].map(([uuid, name]) => ({ uuid, name }));
}
