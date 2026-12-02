// Tiny HTTP helpers shared by the local example services. Node built-ins only.
import http from 'node:http';

export function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function send(res, status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(text);
}

export async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413, 'payload_too_large', `Request body is larger than ${limit} bytes.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return { raw, body: {} };
  try {
    const body = JSON.parse(raw);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return { raw, body };
  } catch {
    throw httpError(400, 'invalid_json', 'Request body must be a JSON object.');
  }
}

export function bearer(req) {
  const match = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  return match ? match[1] : null;
}

/** Start a server on 127.0.0.1. `handler(req, res, url)` may throw httpError. */
export function serve(name, port, handler) {
  const server = http.createServer(async (req, res) => {
    try {
      await handler(req, res, new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`));
    } catch (err) {
      if (err.status) return send(res, err.status, { error: err.code, message: err.message });
      console.error(`${name}: unexpected error: ${err.message}`);
      send(res, 500, { error: 'internal_error', message: 'Unexpected error.' });
    }
  });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE'
      ? `${name}: port ${port} is already in use. Stop the other process or pick another port.`
      : `${name}: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`${name} listening on http://127.0.0.1:${server.address().port}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
  return server;
}
