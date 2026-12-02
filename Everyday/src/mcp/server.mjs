#!/usr/bin/env node
// Blindfold MCP server (stdio). Stdout carries the protocol only.
// It holds no key and opens no vault: every tool call is forwarded to the
// broker daemon the owner started. Every tool returns names, references and
// statuses. No tool returns a value.
import fs from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { BlindfoldError } from '../errors.mjs';
import { loadConfig, paths } from '../home.mjs';
import { tools } from '../tools.mjs';

function notRunning() {
  return new BlindfoldError('broker_not_running', 'The Blindfold broker is not running, so the vault is locked.',
    'The owner starts it with `npm run services` in the Blindfold project folder and types the master password.');
}

async function callBroker(name, args) {
  loadConfig(); // reports a missing setup with its own hint
  let info;
  try {
    info = JSON.parse(fs.readFileSync(paths().broker, 'utf8'));
  } catch {
    throw notRunning();
  }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${info.port}/tool/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-blindfold-token': info.token },
      body: JSON.stringify(args ?? {}),
    });
  } catch {
    throw notRunning();
  }
  const body = await res.json();
  if (!body.ok) throw new BlindfoldError(body.error.error, body.error.message, body.error.hint);
  return body.result;
}

const server = new Server({ name: 'blindfold', version: '0.3.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    if (!tools.some((t) => t.name === request.params.name)) {
      throw new BlindfoldError('unknown_tool', `Blindfold has no tool "${request.params.name}".`);
    }
    const result = await callBroker(request.params.name, request.params.arguments);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const body = err instanceof BlindfoldError
      ? err.toJSON()
      : { error: 'internal_error', message: 'Blindfold hit an unexpected error. Details are in its stderr, not here.' };
    if (!(err instanceof BlindfoldError)) console.error(err);
    return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], isError: true };
  }
});

const shutdown = () => process.exit(0);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
