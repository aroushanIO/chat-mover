import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import * as core from '../extension/core.js';
import { neonQuery, neonEndpoint, validateNeonUrl } from '../extension/neon.js';

const db = new PGlite();
const seen = [];
// Stand-in for Neon's /sql endpoint: same request and response shape, real Postgres behind it.
async function fakeNeonFetch(url, init) {
  seen.push({ url, headers: init.headers });
  const body = JSON.parse(init.body);
  // Neon sends every param as text (or null) and lets Postgres infer types
  const run = async (tx, q) => {
    assert.ok(q.params.every((p) => p === null || typeof p === 'string'), 'params must be strings or null');
    const r = await tx.query(q.query, q.params, { rowMode: 'array' });
    return { fields: r.fields, rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  };
  try {
    if (Array.isArray(body.queries)) {
      const results = await db.transaction(async (tx) => { const out = []; for (const q of body.queries) out.push(await run(tx, q)); return out; });
      return new Response(JSON.stringify({ results }), { status: 200 });
    }
    return new Response(JSON.stringify(await run(db, body)), { status: 200 });
  } catch (e) {
    return new Response(JSON.stringify({ message: e.message }), { status: 400 });
  }
}

const conn = 'postgresql://neondb_owner:p%40ss@ep-cool-sky-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
assert.equal(validateNeonUrl(conn), null);
assert.ok(validateNeonUrl('postgresql://u:p@localhost/db'));
assert.ok(validateNeonUrl('mysql://u:p@x.neon.tech/db'));
assert.ok(validateNeonUrl('postgresql://x.neon.tech/db'));
assert.equal(neonEndpoint(conn), 'https://api.us-east-2.aws.neon.tech/sql');

const q = (body) => neonQuery(conn, body, fakeNeonFetch);

await q({ queries: core.NEON_SCHEMA.map((query) => ({ query, params: [] })) });
await q({ queries: core.NEON_SCHEMA.map((query) => ({ query, params: [] })) }); // second run is a no-op
assert.equal(seen[0].headers['Neon-Connection-String'], conn);

await q({ query: core.INSERT_MEMORY, params: ['Name: Abhishek\nStudies at Purdue'] });
await q({ query: core.INSERT_MEMORY, params: ['Name: Abhishek\nStudies at Purdue'] });
assert.equal((await q({ query: 'SELECT count(*) FROM claude_memory', params: [] })).rows[0][0], 1, 'memory not duplicated');

const conv = {
  uuid: 'c1', name: "Rice export — 'quotes' & ünïcode 🚀", summary: null, model: 'claude-opus', project_uuid: null,
  created_at: '2026-11-01T10:00:00.123456Z', updated_at: '2026-11-02T10:00:00Z',
  messages: [
    { uuid: 'm1', position: 0, sender: 'human', text: 'Hi "there"\nline2 \\ backslash', attachments: ['a.pdf'], created_at: '2026-11-01T10:00:00Z' },
    { uuid: 'm2', position: 1, sender: 'assistant', text: 'Sure. $1 is not a param', attachments: [], created_at: null },
  ],
};
for (const b of core.neonConversationBatches(conv)) await q({ queries: b });
let r = await q({ query: 'SELECT c.name, c.message_count, m.position, m.sender, m.text, m.attachments, m.created_at FROM claude_messages m JOIN claude_conversations c ON c.uuid = m.conversation_uuid ORDER BY m.position', params: [] });
console.log(r.rows);
assert.equal(r.rows.length, 2);
assert.equal(r.rows[0][0], conv.name);
assert.equal(r.rows[0][4], conv.messages[0].text);
assert.equal(r.rows[1][4], 'Sure. $1 is not a param');

// Re-export after the chat changed (a branch was edited): no duplicates, old rows replaced
const conv2 = { ...conv, name: 'Renamed', messages: [conv.messages[0], { uuid: 'm2b', position: 1, sender: 'assistant', text: 'New answer', attachments: [], created_at: null }] };
for (const b of core.neonConversationBatches(conv2)) await q({ queries: b });
r = await q({ query: 'SELECT uuid, text FROM claude_messages WHERE conversation_uuid = $1 ORDER BY position', params: ['c1'] });
assert.deepEqual(r.rows, [['m1', conv.messages[0].text], ['m2b', 'New answer']]);
r = await q({ query: 'SELECT name, message_count FROM claude_conversations', params: [] });
assert.deepEqual(r.rows.map((x) => [x[0], Number(x[1])]), [['Renamed', 2]]);

// A big chat split over several requests
const big = { ...conv, uuid: 'c2', messages: Array.from({ length: 250 }, (_, i) => ({ uuid: `b${i}`, position: i, sender: 'human', text: 'z'.repeat(10000), attachments: [], created_at: null })) };
const batches = core.neonConversationBatches(big);
for (const b of batches) await q({ queries: b });
r = await q({ query: 'SELECT count(*) FROM claude_messages WHERE conversation_uuid = $1', params: ['c2'] });
assert.equal(Number(r.rows[0][0]), 250);
console.log('big chat batches:', batches.length);

// Errors come back readable
await assert.rejects(() => q({ query: 'SELECT * FROM nope', params: [] }), /Neon said: .*nope/);
console.log('ALL NEON TESTS PASSED');
