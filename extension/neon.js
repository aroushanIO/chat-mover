// neon.js: talks to Neon's SQL-over-HTTP endpoint (the same one the
// @neondatabase/serverless driver uses), so no extra libraries are needed.

const asHttps = (conn) => conn.trim().replace(/^postgres(ql)?:\/\//i, 'https://');

export function validateNeonUrl(conn) {
  const s = (conn || '').trim();
  if (!s) return 'Paste your Neon connection string first.';
  if (!/^postgres(ql)?:\/\//i.test(s)) return 'The connection string should start with postgresql://';
  let u;
  try {
    u = new URL(asHttps(s));
  } catch {
    return "That doesn't look like a connection string.";
  }
  if (!/\.neon\.tech$/i.test(u.hostname)) return 'The host should end in .neon.tech. Copy it from the Neon console.';
  if (!u.username || !u.password) return 'The connection string needs a user name and password.';
  return null;
}

export function neonEndpoint(conn) {
  const host = new URL(asHttps(conn)).hostname;
  return 'https://' + host.replace(/^[^.]+\./, 'api.') + '/sql';
}

// body is either { query, params } or { queries: [{ query, params }, ...] }.
// A list of queries runs as one transaction.
export async function neonQuery(conn, body, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(neonEndpoint(conn), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Neon-Connection-String': conn.trim(),
        'Neon-Raw-Text-Output': 'true',
        'Neon-Array-Mode': 'true',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`Couldn't reach Neon: ${e.message}`);
  }
  const raw = await res.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(`Neon said: ${(data && data.message) || raw.slice(0, 300) || res.status}`);
  return data;
}
