import assert from 'node:assert/strict';
import * as core from '../extension/core.js';

const ROOT = core.ROOT_PARENT;
const longCode = '```python\n' + Array.from({ length: 60 }, (_, i) => `x${i} = ${i}  # line ${i}`).join('\n') + '\n```';
const longAnswer = ('Here is a detailed explanation of the approach. '.repeat(60) + '\n\n' + longCode + '\n\nDone.');

// A chat with an edit branch: m2 was retried, leaf is m4 via m2b.
const raw = {
  uuid: 'conv-1', name: 'Drone swarm plan', created_at: '2026-11-01T10:00:00.000000Z', updated_at: '2026-11-02T10:00:00Z',
  current_leaf_message_uuid: 'm4',
  chat_messages: [
    { uuid: 'm1', parent_message_uuid: ROOT, index: 0, sender: 'human', text: 'Plan a drone swarm test', content: [{ type: 'text', text: 'Plan a drone swarm test' }], attachments: [{ file_name: 'specs.pdf' }] },
    { uuid: 'm2', parent_message_uuid: 'm1', index: 1, sender: 'assistant', text: '', content: [{ type: 'text', text: 'OLD BRANCH answer' }] },
    { uuid: 'm2b', parent_message_uuid: 'm1', index: 2, sender: 'assistant', text: '', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: longAnswer }, { type: 'tool_use', name: 'web_search', input: { query: 'drone swarm FAA rules' } }] },
    { uuid: 'm3', parent_message_uuid: 'm2b', index: 3, sender: 'human', text: 'Now the budget', content: [] },
    { uuid: 'm4', parent_message_uuid: 'm3', index: 4, sender: 'assistant', text: 'Budget is $12k.\u0000', content: [] },
  ],
};

const c = core.normalizeConversation(raw);
assert.deepEqual(c.messages.map((m) => m.uuid), ['m1', 'm2b', 'm3', 'm4'], 'follows the visible branch');
assert.ok(!c.messages.some((m) => m.text.includes('OLD BRANCH')), 'drops the old branch');
assert.ok(!c.messages[1].text.includes('hidden'), 'drops thinking');
assert.ok(c.messages[1].text.includes('[Used tool: web_search (drone swarm FAA rules)]'), 'notes tool use');
assert.deepEqual(c.messages[0].attachments, ['specs.pdf']);
assert.equal(c.messages[3].text, 'Budget is $12k.', 'strips NUL and uses text field');
assert.equal(c.messages[2].text, 'Now the budget', 'falls back to text when content is empty');

// no branches info: sorted by index
const flat = core.normalizeConversation({ uuid: 'c2', name: '', chat_messages: [{ uuid: 'b', index: 1, sender: 'assistant', text: 'B' }, { uuid: 'a', index: 0, sender: 'human', text: 'A' }] });
assert.deepEqual(flat.messages.map((m) => m.text), ['A', 'B']);
assert.equal(flat.name, 'Untitled chat');

// compactText shrinks long code, keeps short code
const ct = core.compactText(longAnswer);
assert.ok(ct.includes('lines of code left out'));
assert.ok(ct.includes('x0 = 0') && ct.includes('x59 = 59'), 'keeps first and last lines');
assert.ok(!ct.includes('x30 = 30'));
assert.equal(core.compactText('```js\nlet a=1\n```'), '```js\nlet a=1\n```');
assert.ok(!core.compactText('hi\n[Used tool: web_search (x)]\n').includes('Used tool'));

// A bigger synthetic chat: 30 turns
const turns = [];
for (let i = 0; i < 30; i++) {
  turns.push({ uuid: `h${i}`, sender: 'human', text: `Question ${i}: how do I handle step ${i} of the pipeline?`, attachments: [] });
  turns.push({ uuid: `a${i}`, sender: 'assistant', text: longAnswer, attachments: [] });
}
const big = { uuid: 'big', name: 'Pipeline', created_at: '2026-10-01', messages: turns.map((m, i) => ({ ...m, position: i, created_at: null })) };

for (const [key, s] of Object.entries(core.SIZES)) {
  for (const lean of [false, true]) {
    const p = core.replicaPayload(big, key, { lean });
    const total = p.text.length + (p.fileText ? p.fileText.length : 0);
    console.log(`size=${key.padEnd(6)} lean=${String(lean).padEnd(5)} inline=${!p.fileText} chars=${total} ~tokens=${core.estimateTokens(p.text) + core.estimateTokens(p.fileText)} omitted=${p.omitted}`);
    if (key !== 'full') assert.ok(!p.fileText, `${key} should fit inline`);
    if (key === 'full') assert.ok(p.fileText, 'full should attach a file');
    assert.ok(p.text.startsWith('Continuing my Claude chat "Pipeline"'));
    if (lean) assert.ok(p.text.includes(core.LEAN_LEGEND), 'legend shipped with shorthand');
    const body = p.fileText || p.text;
    assert.ok(body.includes('Question 0'), 'keeps the first ask');
    assert.ok(body.includes('Question 29'), 'keeps the latest ask');
  }
}

// lean keeps more of your own messages than plain mode at the same budget
const plainMed = core.replicaPayload(big, 'medium');
const leanMed = core.replicaPayload(big, 'medium', { lean: true });
const countQ = (s) => (s.match(/Question \d+/g) || []).length;
console.log('your messages kept at medium: plain', countQ(plainMed.text), 'lean', countQ(leanMed.text));
assert.ok(countQ(leanMed.text) > countQ(plainMed.text));

// fallback budget for a failed attach still fits inline
const fb = core.replicaPayload(big, core.INLINE_LIMIT - 1000, { lean: true });
assert.ok(!fb.fileText && fb.text.length <= core.INLINE_LIMIT);

// trimTranscript keeps first + tail and says how many were left out
const tr = core.trimTranscript(big, 4000);
assert.ok(tr.omitted > 0 && tr.text.includes(`${tr.omitted} messages from the middle left out`));

// empty chat
assert.equal(core.replicaPayload({ uuid: 'e', name: 'Empty', messages: [] }, 'short').fileText, null);

// pack + memory payloads
const small = core.packPayload('chatgpt', 'tiny pack');
assert.ok(small.text.includes('tiny pack') && !small.fileText);
const huge = core.packPayload('deepseek', 'x'.repeat(50000));
assert.ok(huge.fileText && huge.fileName === 'claude-context.txt' && huge.text.includes('attached file'));
const mem = core.memoryPayload('chatgpt', 'I like tea');
assert.ok(mem.text.includes('save the lasting facts') && mem.text.endsWith('I like tea'));

const pack = core.buildContextPack({ memory: 'Name: A', titles: [{ name: 'T1', updated_at: '2026-01-02' }], conversations: [c] });
assert.ok(pack.includes('## What Claude knew about me') && pack.includes('- T1 (2026-01-02)') && pack.includes('### Drone swarm plan'));
assert.ok(core.allToMarkdown([c]).includes('## Drone swarm plan'));

// Neon batches: big conversation splits into several requests
const huge2 = { ...big, messages: Array.from({ length: 300 }, (_, i) => ({ uuid: `u${i}`, position: i, sender: i % 2 ? 'assistant' : 'human', text: 'y'.repeat(9000), attachments: [], created_at: null })) };
const batches = core.neonConversationBatches(huge2);
const rows = batches.flat().filter((q) => q.query.includes('jsonb_to_recordset')).reduce((n, q) => n + JSON.parse(q.params[1]).length, 0);
console.log('neon batches for a 2.7M-char chat:', batches.length, 'rows', rows);
assert.equal(rows, 300);
assert.ok(batches.length > 1);
assert.equal(core.neonConversationBatches({ ...c, messages: [] }).length, 1);
console.log('ALL UNIT TESTS PASSED');
