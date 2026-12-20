// core.js: pure helpers shared by the app page (and the unit tests).
// No browser APIs in here.

export const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';

// Messages up to this length are typed straight into the chat box.
// Anything longer is attached as a .txt file instead.
export const INLINE_LIMIT = 12000;
export const MAX_TITLES = 400;

// How much of each chat to replicate. 1 token is roughly 4 characters.
export const SIZES = {
  short: { label: 'Short (~1k tokens a chat)', chars: 4000 },
  medium: { label: 'Medium (~3k tokens a chat)', chars: 11000 },
  full: { label: 'Full, nothing cut (as a file)', chars: Infinity },
};

// How the claude.ai page marks messages, for reading chats by scrolling the page.
// If Claude changes its page, update these.
export const CLAUDE_PAGE = {
  chatUrl: (uuid) => `https://claude.ai/chat/${uuid}`,
  recentsUrl: 'https://claude.ai/recents',
  user: ['[data-testid="user-message"]'],
  assistant: ['.font-claude-response', '.font-claude-message', '[data-testid="assistant-message"]'],
};

export const TARGETS = {
  chatgpt: {
    label: 'ChatGPT',
    url: 'https://chatgpt.com/',
    composer: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea'],
    send: [
      'button[data-testid="send-button"]',
      '#composer-submit-button',
      'button[aria-label="Send prompt"]',
      'button[aria-label*="Send" i]',
    ],
    stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop" i]'],
    reply: ['[data-message-author-role="assistant"]'],
    hasMemory: true,
  },
  deepseek: {
    label: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    composer: ['textarea#chat-input', 'textarea'],
    send: ['div[role="button"][aria-label*="Send" i]', 'button[aria-label*="Send" i]'],
    stop: ['div[role="button"][aria-label*="Stop" i]', 'button[aria-label*="Stop" i]'],
    reply: ['.ds-markdown', '[class*="markdown"]'],
    hasMemory: false,
  },
  // Open-source / open-weight AIs. Their pages are matched with general rules;
  // if one changes, update its entries here.
  qwen: {
    label: 'Qwen', open: true, url: 'https://chat.qwen.ai/',
    composer: ['textarea#chat-input', 'textarea', 'div[contenteditable="true"]'],
    send: ['#send-message-button', ...['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]']], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['.markdown-content-container', '[class*="markdown"]'], hasMemory: true,
  },
  kimi: {
    label: 'Kimi', open: true, url: 'https://www.kimi.com/',
    composer: ['div.chat-input-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
    send: ['.send-button', ...['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]']], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['.segment-assistant .markdown', '[class*="markdown"]'], hasMemory: false,
  },
  glm: {
    label: 'GLM', open: true, url: 'https://chat.z.ai/',
    composer: ['textarea#chat-input', 'textarea', 'div[contenteditable="true"]'],
    send: ['#send-message-button', ...['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]']], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['[class*="markdown"]'], hasMemory: false,
  },
  mistral: {
    label: 'Le Chat', open: true, url: 'https://chat.mistral.ai/chat',
    composer: ['div.ProseMirror[contenteditable="true"]', 'textarea', 'div[contenteditable="true"]'],
    send: ['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]'], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['[data-message-author-role="assistant"]', '[class*="markdown"]'], hasMemory: true,
  },
  huggingchat: {
    label: 'HuggingChat', open: true, url: 'https://huggingface.co/chat/',
    composer: ['textarea', 'div[contenteditable="true"]'],
    send: ['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]'], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['[data-message-role="assistant"]', '.prose'], hasMemory: false,
  },
  openwebui: {
    label: 'Open WebUI', open: true, local: true, url: 'http://localhost:3000/',
    composer: ['#chat-input', 'textarea', 'div[contenteditable="true"]'],
    send: ['#send-message-button', ...['button[type="submit"]', 'button[aria-label*="Send" i]', 'button[data-testid*="send" i]', 'button[class*="send" i]']], stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
    reply: ['#response-content-container', '[class*="markdown"]'], hasMemory: true,
  },
};

const stripNul = (s) => (typeof s === 'string' ? s.replace(/\u0000/g, '') : s);
export const fmtDate = (iso) => (iso ? String(iso).slice(0, 10) : '');
export const slug = (s) =>
  String(s || 'chat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'chat';

// ---------- Reading Claude's conversation format ----------

export function messageText(m) {
  if (!m) return '';
  const texts = [];
  const tools = [];
  if (Array.isArray(m.content)) {
    for (const b of m.content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) texts.push(b.text);
      else if (b.type === 'tool_use') {
        const inp = b.input || {};
        const hint = inp.title || inp.query || inp.url || inp.path || '';
        // Artifacts and files Claude wrote carry their full content here: keep it.
        const body = [inp.content, inp.file_text, inp.new_str].find((v) => typeof v === 'string' && v.trim());
        if (body) {
          const lang = inp.language || (inp.type && String(inp.type).split('/').pop()) || '';
          texts.push(`[Artifact: ${hint || b.name || 'file'}]\n\`\`\`${lang}\n${body}\n\`\`\``);
        } else {
          tools.push(`[Used tool: ${b.name || 'tool'}${hint ? ` (${String(hint).slice(0, 120)})` : ''}]`);
        }
      }
    }
  }
  if (!texts.length && typeof m.text === 'string' && m.text.trim()) texts.push(m.text);
  return stripNul([...texts, ...tools].join('\n\n').trim());
}

export function attachmentNames(m) {
  const names = [];
  for (const list of [m.attachments, m.files, m.files_v2]) {
    for (const a of list || []) {
      const n = a && (a.file_name || a.name);
      if (n) names.push(stripNul(String(n)));
    }
  }
  return [...new Set(names)];
}

// Claude keeps every edit/retry branch. Walk back from the current leaf to get
// the branch you actually see; fall back to message order.
export function mainBranch(messages, leafUuid) {
  if (!Array.isArray(messages) || !messages.length) return [];
  const byId = new Map(messages.map((m) => [m.uuid, m]));
  if (leafUuid && byId.has(leafUuid) && messages.some((m) => m.parent_message_uuid)) {
    const path = [];
    const seen = new Set();
    let cur = byId.get(leafUuid);
    while (cur && !seen.has(cur.uuid)) {
      seen.add(cur.uuid);
      path.push(cur);
      cur = byId.get(cur.parent_message_uuid);
    }
    return path.reverse();
  }
  return [...messages].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

export function normalizeConversation(raw) {
  const msgs = mainBranch(raw.chat_messages || [], raw.current_leaf_message_uuid);
  return {
    uuid: raw.uuid,
    name: stripNul(raw.name || '').trim() || 'Untitled chat',
    summary: stripNul(raw.summary || '') || null,
    model: raw.model || null,
    project_uuid: raw.project_uuid || (raw.project && raw.project.uuid) || null,
    created_at: raw.created_at || null,
    updated_at: raw.updated_at || null,
    messages: msgs.map((m, i) => ({
      uuid: m.uuid || `${raw.uuid}:${i}`,
      position: i,
      sender: m.sender === 'human' ? 'human' : m.sender === 'assistant' ? 'assistant' : String(m.sender || 'unknown'),
      text: messageText(m),
      attachments: attachmentNames(m),
      created_at: m.created_at || null,
    })),
  };
}

// ---------- Markdown ----------

const who = (m) => (m.sender === 'human' ? 'Me' : 'Claude');

function renderMessage(m, cap = Infinity) {
  let t = m.text || '(no text)';
  let cut = false;
  if (t.length > cap) {
    t = t.slice(0, cap) + ' …[cut]';
    cut = true;
  }
  const att = m.attachments && m.attachments.length ? ` (attached: ${m.attachments.join(', ')})` : '';
  return { text: `**${who(m)}${att}:**\n${t}`, cut };
}

export function conversationToMarkdown(c, { headingLevel = 2 } = {}) {
  const h = '#'.repeat(headingLevel);
  const meta = [fmtDate(c.created_at), `${c.messages.length} messages`].filter(Boolean).join(' · ');
  const out = [`${h} ${c.name}`, `_${meta}_`, ''];
  for (const m of c.messages) out.push(renderMessage(m).text, '');
  return out.join('\n');
}

export function allToMarkdown(convs, exportedAt = new Date()) {
  const head = `# My Claude chats\n\nExported ${exportedAt.toISOString().slice(0, 10)} · ${convs.length} chats\n\n`;
  return head + convs.map((c) => conversationToMarkdown(c)).join('\n---\n\n');
}

// ---------- Mode 1: everything as one context file ----------

export function buildContextPack({ memory = '', titles = [], conversations = [], exportedAt = new Date() }) {
  const out = ['# My context, moved from Claude', `Exported on ${exportedAt.toISOString().slice(0, 10)}.`, ''];
  if (memory.trim()) out.push('## What Claude knew about me', '', memory.trim(), '');
  if (titles.length) {
    out.push(`## Topics of my past chats (${titles.length})`, '');
    for (const t of titles.slice(0, MAX_TITLES)) out.push(`- ${t.name}${t.updated_at ? ` (${fmtDate(t.updated_at)})` : ''}`);
    if (titles.length > MAX_TITLES) out.push(`- …and ${titles.length - MAX_TITLES} more`);
    out.push('');
  }
  if (conversations.length) {
    out.push(`## Full text of ${conversations.length} chats`, '');
    out.push(conversations.map((c) => conversationToMarkdown(c, { headingLevel: 3 })).join('\n---\n\n'));
  }
  return out.join('\n');
}

const PACK_ASK = {
  chatgpt: (where) =>
    `I'm moving to ChatGPT from Claude. ${where} has what Claude knew about me and my past chats. ` +
    `Please read all of it, save the lasting facts about me, my work and my preferences to your memory, ` +
    `and then list what you saved so I can check it.`,
  deepseek: (where) =>
    `I'm moving here from Claude. ${where} has what Claude knew about me and my past chats. ` +
    `Please read all of it and use it as background for our conversations. ` +
    `Start by summarizing the key facts about me so I can check them.`,
};

export function packPayload(target, pack) {
  if (pack.length <= INLINE_LIMIT) {
    const ask = PACK_ASK[target] || PACK_ASK.deepseek;
    return { text: `${ask('The text below')}\n\n---\n${pack}`, fileText: null, fileName: null };
  }
  return { text: (PACK_ASK[target] || PACK_ASK.deepseek)('The attached file'), fileText: pack, fileName: 'claude-context.txt' };
}

// ---------- Mode 2: replicate chat by chat ----------

export const estimateTokens = (text) => Math.ceil((text || '').length / 4);

// Tokens of a chat as it is, before any trimming: the "before" number.
export const fullTokens = (conv) => estimateTokens(conversationToMarkdown(conv));

// "31,200 → 12,100 tokens (61% saved)"
export function tokenLine(before, after) {
  const n = (x) => Math.round(x).toLocaleString('en-US');
  if (!before || after >= before) return `${n(after)} tokens`;
  return `${n(before)} → ${n(after)} tokens (${Math.round((1 - after / before) * 100)}% saved)`;
}

// Token saver: squeeze a message in code, before any model sees it.
// Long code blocks keep their first and last lines; blank runs and tool notes go.
export function compactText(t, { shrinkCode = true } = {}) {
  let s = String(t || '').replace(/\r\n/g, '\n');
  s = s.replace(/^\[Used tool: [^\]\n]*\]\s*$/gm, '');
  if (shrinkCode) {
    s = s.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (whole, lang, body) => {
      const lines = body.replace(/\n$/, '').split('\n');
      if (lines.length <= 12) return whole;
      return '```' + lang + '\n' + lines.slice(0, 4).join('\n') +
        `\n… [${lines.length - 8} lines of code left out] …\n` + lines.slice(-4).join('\n') + '\n```';
    });
  }
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Compact form: "U:" for you, "A:" for Claude. The legend is sent in every
// message, because the new AI has never seen this shorthand before.
export const LEAN_LEGEND = 'U = me, A = Claude.';

function renderLean(m, cap = Infinity, shrinkCode = true) {
  let t = compactText(m.text, { shrinkCode });
  if (!t && !(m.attachments && m.attachments.length)) return null;
  let cut = false;
  if (t.length > cap) {
    t = t.slice(0, cap) + ' …[cut]';
    cut = true;
  }
  const att = m.attachments && m.attachments.length ? ` (files: ${m.attachments.join(', ')})` : '';
  return { text: `${m.sender === 'human' ? 'U' : 'A'}${att}: ${t || '(file only)'}`, cut };
}

// Keeps the first message (the original ask) and as many of the latest messages
// as fit in maxChars. Very long single messages are cut. With lean on, your own
// messages get more room than Claude's: they carry what you were after, and the
// new AI can redo the answers.
export function trimTranscript(conv, maxChars, { lean = false } = {}) {
  let msgs = conv.messages || [];
  if (!msgs.length) return { text: '(This chat had no messages.)', omitted: 0, cut: false };
  const finite = Number.isFinite(maxChars);
  if (lean) {
    const lastA = msgs.map((m) => m.sender).lastIndexOf('assistant');
    // Full keeps every message whole, code included: only the compact labels
    // and dropped tool notes / blank runs apply. Short and Medium trim.
    const capFor = (m, i) =>
      !finite ? Infinity
        : m.sender === 'human' || i === lastA ? Math.max(400, Math.floor(maxChars / 4))
          : Math.max(300, Math.floor(maxChars / 8));
    const pieces = msgs.map((m, i) => renderLean(m, capFor(m, i), finite)).filter(Boolean);
    if (!pieces.length) return { text: '(This chat had no messages.)', omitted: 0, cut: false };
    return packPieces(pieces, maxChars);
  }
  if (!finite) {
    return { text: msgs.map((m) => renderMessage(m).text).join('\n\n'), omitted: 0, cut: false };
  }
  const cap = Math.max(500, Math.floor(maxChars / 3));
  return packPieces(msgs.map((m) => renderMessage(m, cap)), maxChars);
}

function packPieces(pieces, maxChars) {
  if (!Number.isFinite(maxChars)) {
    return { text: pieces.map((p) => p.text).join('\n\n'), omitted: 0, cut: pieces.some((p) => p.cut) };
  }
  let used = pieces[0].text.length;
  const tail = [];
  for (let i = pieces.length - 1; i >= 1; i--) {
    const len = pieces[i].text.length + 2;
    if (used + len > maxChars && tail.length) break;
    tail.unshift(i);
    used += len;
  }
  const omitted = pieces.length - 1 - tail.length;
  const parts = [pieces[0].text];
  if (omitted > 0) parts.push(`[… ${omitted} messages from the middle left out to save space …]`);
  for (const i of tail) parts.push(pieces[i].text);
  const cut = [0, ...tail].some((i) => pieces[i].cut);
  return { text: parts.join('\n\n'), omitted, cut };
}

// sizeKey is a key of SIZES, or a character budget as a number.
export function replicaPayload(conv, sizeKey = 'medium', { lean = false } = {}) {
  const chars = typeof sizeKey === 'number' ? sizeKey : (SIZES[sizeKey] || SIZES.medium).chars;
  const tr = trimTranscript(conv, chars, { lean });
  const shortened = tr.omitted || tr.cut ? ' Some parts were shortened to save space.' : '';
  const date = fmtDate(conv.created_at) || 'earlier';
  const opener = lean
    ? `Continuing my Claude chat "${conv.name}" (${date}). ${LEAN_LEGEND}${shortened} ` +
      `Read it, then reply only with a 2–3 line summary of where we left off.`
    : `Continuing my Claude chat "${conv.name}" (from ${date}).\n` +
      `I'm moving this chat over from Claude so we can keep going here.${shortened} ` +
      `Read it, then reply only with a short summary (2–3 lines) of where we left off. Don't redo any of the work.`;
  const body = tr.text;
  if (opener.length + body.length + 8 <= INLINE_LIMIT) {
    return { text: `${opener}\n\n---\n${body}`, fileText: null, fileName: null, omitted: tr.omitted };
  }
  return {
    text: `${opener}\nThe chat is in the attached file.`,
    fileText: `# ${conv.name}\n\n${body}`,
    fileName: `claude-chat-${slug(conv.name)}.txt`,
    omitted: tr.omitted,
  };
}

const MEMORY_ASK = {
  chatgpt:
    `Here's what my previous assistant (Claude) knew about me. Please save the lasting facts about me, ` +
    `my work and my preferences to your memory, then list what you saved so I can check it.`,
  deepseek:
    `Here's background about me from my previous assistant (Claude). ` +
    `Please read it and reply with a short summary so I can check it.`,
};

export function memoryPayload(target, memory) {
  const m = memory.trim();
  if (!MEMORY_ASK[target]) target = TARGETS[target] && TARGETS[target].hasMemory ? 'chatgpt' : 'deepseek';
  if (MEMORY_ASK[target].length + m.length + 8 <= INLINE_LIMIT) {
    return { text: `${MEMORY_ASK[target]}\n\n---\n${m}`, fileText: null, fileName: null };
  }
  return { text: `${MEMORY_ASK[target]} It's in the attached file.`, fileText: m, fileName: 'claude-memory.txt' };
}

// ---------- Neon (Postgres) ----------

export const NEON_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS claude_conversations (
     uuid text PRIMARY KEY,
     name text,
     summary text,
     model text,
     project_uuid text,
     created_at timestamptz,
     updated_at timestamptz,
     message_count int,
     exported_at timestamptz DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS claude_messages (
     uuid text PRIMARY KEY,
     conversation_uuid text NOT NULL REFERENCES claude_conversations(uuid) ON DELETE CASCADE,
     position int NOT NULL,
     sender text NOT NULL,
     text text,
     attachments jsonb,
     created_at timestamptz
   )`,
  `CREATE INDEX IF NOT EXISTS claude_messages_conv_idx ON claude_messages (conversation_uuid, position)`,
  `CREATE TABLE IF NOT EXISTS claude_memory (
     id bigserial PRIMARY KEY,
     content text NOT NULL,
     imported_at timestamptz DEFAULT now()
   )`,
];

const UPSERT_CONV = `INSERT INTO claude_conversations
  (uuid, name, summary, model, project_uuid, created_at, updated_at, message_count, exported_at)
  VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::int, now())
  ON CONFLICT (uuid) DO UPDATE SET
    name = EXCLUDED.name, summary = EXCLUDED.summary, model = EXCLUDED.model,
    project_uuid = EXCLUDED.project_uuid, created_at = EXCLUDED.created_at,
    updated_at = EXCLUDED.updated_at, message_count = EXCLUDED.message_count, exported_at = now()`;

const DELETE_MSGS = `DELETE FROM claude_messages WHERE conversation_uuid = $1`;

const INSERT_MSGS = `INSERT INTO claude_messages
  (uuid, conversation_uuid, position, sender, text, attachments, created_at)
  SELECT x.uuid, $1, x.position, x.sender, x.text, x.attachments, x.created_at
  FROM jsonb_to_recordset($2::jsonb) AS x(
    uuid text, position int, sender text, text text, attachments jsonb, created_at timestamptz)
  ON CONFLICT (uuid) DO UPDATE SET
    conversation_uuid = EXCLUDED.conversation_uuid, position = EXCLUDED.position,
    sender = EXCLUDED.sender, text = EXCLUDED.text,
    attachments = EXCLUDED.attachments, created_at = EXCLUDED.created_at`;

export const INSERT_MEMORY = `INSERT INTO claude_memory (content)
  SELECT $1::text WHERE NOT EXISTS (SELECT 1 FROM claude_memory WHERE content = $1::text)`;

const CHUNK_CHARS = 1_000_000;
const str = (v) => (v === null || v === undefined ? null : String(v));

// Returns a list of batches; each batch is one request (run as a transaction).
// Big chats are split so no single request gets too large.
export function neonConversationBatches(c) {
  const head = [
    {
      query: UPSERT_CONV,
      params: [c.uuid, c.name, str(c.summary), str(c.model), str(c.project_uuid), str(c.created_at), str(c.updated_at), String(c.messages.length)],
    },
    { query: DELETE_MSGS, params: [c.uuid] },
  ];
  const chunks = [];
  let cur = [];
  let size = 0;
  for (const m of c.messages) {
    const row = { uuid: m.uuid, position: m.position, sender: m.sender, text: m.text, attachments: m.attachments, created_at: m.created_at };
    const s = JSON.stringify(row).length;
    if (cur.length && size + s > CHUNK_CHARS) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(row);
    size += s;
  }
  if (cur.length) chunks.push(cur);
  const inserts = chunks.map((ch) => ({ query: INSERT_MSGS, params: [c.uuid, JSON.stringify(ch)] }));
  return [[...head, ...inserts.slice(0, 1)], ...inserts.slice(1).map((q) => [q])];
}

// Turns what was read off the page into the same shape as normalizeConversation.
export function normalizeScraped(uuid, meta, page) {
  const items = (page && page.messages) || [];
  return {
    uuid,
    name: stripNul((meta && meta.name) || page.title || '').trim() || 'Untitled chat',
    summary: null,
    model: null,
    project_uuid: (meta && meta.project_uuid) || null,
    created_at: (meta && meta.created_at) || null,
    updated_at: (meta && meta.updated_at) || null,
    source: 'page',
    messages: items.map((m, i) => ({
      uuid: `${uuid}:p${i}`,
      position: i,
      sender: m.role === 'user' ? 'human' : 'assistant',
      text: stripNul(m.text || '').trim(),
      attachments: [],
      created_at: null,
    })),
  };
}

// ---------- What's worth moving ----------

export const INTEREST_CHIPS = ['Work', 'Studies', 'Startup', 'Coding', 'Research', 'Money', 'Health', 'Personal'];
const STOP = new Set('a an and the of to for in on my me i with about is are be or at by from this that it all any'.split(' '));

// Words from "what matters to you", cut to a simple stem so "drones" matches "drone"
// and "studies" matches "study".
export function interestTerms(interests) {
  const stem = (w) => (w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(es|s|ing|ed)$/, '') : w);
  return [...new Set(String(interests || '').toLowerCase().split(/[^a-z0-9+#]+/)
    .filter((w) => w.length > 2 && !STOP.has(w)).map(stem).filter((w) => w.length > 2))];
}

// A short description of a chat for the judge: title, size and your first asks.
export function chatDigest(conv, max = 700) {
  const asks = conv.messages
    .filter((m) => m.sender === 'human')
    .map((m) => m.text.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((t) => t.slice(0, 220));
  return `Title: ${conv.name}\nMessages: ${conv.messages.length}\nWhat I asked: ${asks.join(' / ') || '(nothing)'}`.slice(0, max);
}

// Fallback when the on-device model isn't there: keep chats that match what
// matters to you, or are long; drop tiny throwaway ones.
export function quickImportance(conv, interests) {
  const terms = interestTerms(interests);
  const hay = (conv.name + ' ' + conv.messages.filter((m) => m.sender === 'human').map((m) => m.text).join(' ')).toLowerCase();
  const hits = terms.filter((t) => hay.includes(t)).length;
  const n = conv.messages.length;
  const chars = conv.messages.reduce((a, m) => a + (m.text || '').length, 0);
  const trivial = n <= 2 && chars < 600;
  return !trivial && (hits > 0 || n >= 8 || chars > 6000 || !terms.length);
}

export const JUDGE_SYSTEM = (interests) =>
  `You sort someone's old AI chats before they move to a new AI app. ` +
  `Say YES if the chat is worth keeping: real work, projects, decisions, learning, plans, ` +
  `or anything about ${interests ? `what matters to them: ${interests}` : 'their work and life'}. ` +
  `Say NO if it's throwaway: a quick fact, a test, small talk, or a one-off they wouldn't miss. ` +
  `Answer with only YES or NO.`;

export function parseYesNo(s) {
  const t = String(s || '').trim();
  if (/^\W*(yes|keep)\b/i.test(t)) return true;
  if (/^\W*(no|drop)\b/i.test(t)) return false;
  return null;
}

export function hashText(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36);
}

// Asked of ChatGPT / DeepSeek once, to learn what matters to you from its memory.
export const ASK_INTERESTS =
  'Based only on what you already know about me from memory or past chats, list the topics that matter most to me, ' +
  'as one line of short comma-separated words (at most 10). If you know nothing about me, reply only: NONE';

export function parseInterests(reply) {
  const t = String(reply || '').trim();
  if (!t || /^\W*none\b/i.test(t)) return '';
  const line = t.split('\n').map((l) => l.trim()).find((l) => l && !/^(sure|here|based on)/i.test(l)) || '';
  return line.replace(/^[\w\s]*:\s*/, '').replace(/[.*_#`]/g, '').split(',').map((w) => w.trim()).filter((w) => w && w.length < 40).slice(0, 10).join(', ');
}

// ---------- Plan: which kind of chat goes where ----------

export const ROUTE_TYPES = [
  { id: 'coding', label: 'Coding', icon: '</>', keywords: 'code, coding, bug, error, debug, python, javascript, typescript, java, sql, api, function, script, deploy, git, github, react, css, html, extension, docker, regex, compile' },
  { id: 'research', label: 'Research & study', icon: '∑', keywords: 'research, paper, study, class, homework, exam, course, quiz, assignment, analysis, dataset, math, statistics, thesis, learn, explain, professor, lecture' },
  { id: 'writing', label: 'Writing', icon: '✎', keywords: 'write, rewrite, email, essay, post, blog, draft, resume, cover letter, story, linkedin, tweet, caption, copy, letter, edit, proofread' },
  { id: 'work', label: 'Work & business', icon: '▦', keywords: 'startup, business, market, pitch, investor, strategy, product, customer, sales, roadmap, finance, pricing, competitor, grant, company' },
  { id: 'personal', label: 'Personal', icon: '♡', keywords: 'health, travel, trip, recipe, food, family, relationship, gift, workout, fitness, apartment, visa, budget, birthday' },
  { id: 'other', label: 'Everything else', icon: '…', keywords: '' },
];

export const PLAN_DESTS = ['chatgpt', 'deepseek', 'qwen', 'kimi', 'glm', 'mistral', 'huggingchat', 'openwebui', 'neon'];

// What we suggest for each kind of chat, with where the ranking comes from.
// Checked December 2026; rankings change, so each one links its source.
export const SUGGESTIONS = {
  overall: { best: 'chatgpt', open: 'kimi',
    why: 'ChatGPT (GPT-6.3 Astra) is #1 on LMArena text, Dec 17 2026. Kimi K3 is the largest open-weight model.',
    src: 'https://arena.ai/leaderboard/text' },
  coding: { best: 'chatgpt', open: 'glm',
    why: 'ChatGPT ranks highest of these apps on LMArena coding (Nov 22 2026). GLM 5.2 is #1 open-weight for coding on Kilo\'s ranking (SWE-bench Pro 62.1%); Kimi K3 leads the open front-end arena.',
    src: 'https://arena.ai/leaderboard/text/coding' },
  research: { best: 'chatgpt', open: 'qwen',
    why: 'ChatGPT leads LMArena text overall. Qwen is a strong free open-weight option with Qwen Chat.',
    src: 'https://arena.ai/leaderboard/text' },
  writing: { best: 'chatgpt', open: 'kimi',
    why: 'ChatGPT leads LMArena text overall. Kimi K3 is the largest open-weight model.',
    src: 'https://arena.ai/leaderboard/text' },
  work: { best: 'chatgpt', open: 'kimi',
    why: 'ChatGPT leads LMArena text overall. Kimi K3 is the largest open-weight model.',
    src: 'https://arena.ai/leaderboard/text' },
  personal: { best: 'openwebui', open: 'openwebui',
    why: 'Personal chats stay on your own computer with Open WebUI. Or archive them in Neon.',
    src: '' },
  other: { best: 'neon', open: 'neon', why: 'Keep everything else as an archive in your database.', src: '' },
};

// Sorts a chat into a type by its title (counts 3x) and your own messages.
export function classifyChat(conv, types = ROUTE_TYPES) {
  const title = String(conv.name || '').toLowerCase();
  const mine = (conv.messages || []).filter((m) => m.sender === 'human').map((m) => m.text).join(' ').toLowerCase().slice(0, 4000);
  let best = 'other';
  let bestScore = 0;
  for (const t of types) {
    if (!t.keywords) continue;
    let score = 0;
    for (const k of t.keywords.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)) {
      const re = new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
      score += (title.match(re) || []).length * 3 + Math.min(3, (mine.match(re) || []).length);
    }
    if (score > bestScore) { bestScore = score; best = t.id; }
  }
  return best;
}

export function suggestedWires(kind = 'best') {
  return ROUTE_TYPES.map((t) => [t.id, (SUGGESTIONS[t.id] || SUGGESTIONS.overall)[kind]]);
}

export function randomWires(rand = Math.random) {
  const ais = PLAN_DESTS.filter((d) => d !== 'neon' && d !== 'openwebui');
  const w = ROUTE_TYPES.map((t) => [t.id, ais[Math.floor(rand() * ais.length)]]);
  w.push(['other', 'neon']);
  return w;
}

// ---------- What your Claude chats say you care about ----------
// Counts the words your chat titles keep coming back to. No model, no sending.
const GENERIC = new Set(('help question questions how what why when where which who can could would should ' +
  'chat chats untitled new using use make making create creating build building best good get getting ' +
  'need want ideas idea list guide tips step steps quick simple about into from with your you this that ' +
  'and the for are was were will have has had not but all any one two some more most less very just ' +
  'write writing explain explanation summary summarize review check fix update vs versus between ' +
  'claude chatgpt ai assistant request draft version part notes note plan planning analysis').split(' '));

export function interestsFromTitles(titles, top = 8) {
  const counts = new Map();
  for (const t of titles) {
    const seen = new Set();
    for (const raw of String(t || '').toLowerCase().split(/[^a-z0-9+#]+/)) {
      if (raw.length < 3 || GENERIC.has(raw) || STOP.has(raw) || /^\d+$/.test(raw)) continue;
      const w = raw.length > 4 ? raw.replace(/(ies)$/, 'y').replace(/(es|s)$/, '') : raw;
      if (seen.has(w)) continue; // count each title once
      seen.add(w);
      counts.set(w, (counts.get(w) || 0) + 1);
    }
  }
  return [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, top).map(([w]) => w).join(', ');
}

export const TOPICS_PROMPT = (titles) =>
  'These are the titles of my past AI chats. List the 6 to 8 topics that matter most to me, ' +
  'as one line of short comma-separated words, nothing else.\n\n' + titles.slice(0, 200).map((t) => '- ' + t).join('\n');
