// Turns the audit log into one page for the owner: what was done in their
// name while they were away. The log holds names, references and outcomes,
// never values, so the report cannot show one either.

export function parseAudit(text) {
  const entries = [];
  let unreadable = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object' && typeof entry.tool === 'string') entries.push(entry);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { entries, unreadable };
}

const list = (items) => (items.length ? items.join(', ') : 'none');

export function buildReport({ entries, unreadable = 0 }) {
  if (entries.length === 0) {
    return ['Blindfold report: the audit log is empty. Nothing has been done in your name yet.',
      ...(unreadable ? [`Lines that could not be read: ${unreadable}.`] : [])];
  }
  const ok = (tool) => entries.filter((e) => e.tool === tool && e.outcome?.ok);
  const args = (e) => e.args || {};

  const accounts = ok('register').map((e) => `${args(e).service}${e.outcome.terms ? ` (terms: ${e.outcome.terms})` : ''}`);
  const created = ok('provision').map((e) => {
    const scopes = Array.isArray(args(e).scopes) && args(e).scopes.length ? ` [${args(e).scopes.join(', ')}]` : '';
    const forTarget = args(e).target ? ` for ${args(e).target}` : '';
    return `${e.outcome.ref || `${args(e).service}/${args(e).kind}`}${scopes}${forTarget}`;
  });
  const delivered = ok('deliver').map((e) => `${args(e).target}: ${Object.keys(args(e).env || {}).join(', ')}`);
  const revoked = ok('revoke').map((e) => args(e).ref);

  const calls = new Map();
  for (const e of entries.filter((x) => x.tool === 'gateway.out')) {
    const key = `${args(e).target} -> ${args(e).service} ${args(e).method} ${args(e).path} with ${args(e).ref}: ${e.outcome?.status}`;
    calls.set(key, (calls.get(key) || 0) + 1);
  }
  const hooks = entries.filter((e) => e.tool === 'gateway.in');
  const hooksOk = hooks.filter((e) => e.outcome?.ok).length;
  const refusedCalls = entries.filter((e) => e.tool.startsWith('gateway.') && !e.outcome?.ok).length;

  const lines = [
    'Blindfold report: what was done in your name. The log stores no secret values, so none can appear here.',
    `Period: ${entries[0].time || '?'} to ${entries[entries.length - 1].time || '?'}, ${entries.length} entries.`,
    '',
    `Accounts registered: ${list(accounts)}`,
    'Secrets created at providers:',
    ...(created.length ? created.map((c) => `  ${c}`) : ['  none']),
    'Delivered to applications (as local stand-ins unless the target is in direct mode):',
    ...(delivered.length ? delivered.map((d) => `  ${d}`) : ['  none']),
    'Provider calls made with your credentials through the gateway:',
    ...(calls.size ? [...calls].map(([key, count]) => `  ${key}${count > 1 ? ` (x${count})` : ''}`) : ['  none']),
    `Provider webhooks verified and forwarded: ${hooksOk} of ${hooks.length}`,
    `Gateway requests refused (bad stand-in, bad signature, revoked): ${refusedCalls}`,
    `Revoked: ${list(revoked)}`,
  ];
  if (unreadable) lines.push(`Lines that could not be read: ${unreadable}.`);
  return lines;
}
