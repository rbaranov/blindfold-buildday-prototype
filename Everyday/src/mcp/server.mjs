#!/usr/bin/env node
// Blindfold MCP server (stdio). Stdout carries the protocol only.
// Every tool returns names, references and statuses. No tool returns a value.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openBroker } from '../broker/index.mjs';
import { BlindfoldError } from '../errors.mjs';

const str = (description) => ({ type: 'string', description });

export const tools = [
  {
    name: 'describe_service',
    description: 'What a service offers through Blindfold: registration, secret kinds, allowed scopes, and the delivery targets the owner declared. Call this first.',
    inputSchema: { type: 'object', properties: { service: str('Service name, for example "acmepay".') }, required: ['service'] },
    run: (b, a) => b.describeService(a),
  },
  {
    name: 'register',
    description: 'Create an account with a service on the owner\'s behalf, through the identity provider. Works only for services the owner listed. The account key goes to the vault; you get a reference. Use this instead of asking the human to sign up.',
    inputSchema: { type: 'object', properties: { service: str('Service name.') }, required: ['service'] },
    run: (b, a) => b.register(a),
  },
  {
    name: 'provision',
    description: 'Create a secret at the service (an API token or a webhook) and store it in the vault. Returns a vault:// reference, never the value. Use this instead of asking the human to create a token or a webhook.',
    inputSchema: {
      type: 'object',
      properties: {
        service: str('Service name.'),
        kind: str('Secret kind from describe_service, for example "api_token" or "webhook".'),
        scopes: { type: 'array', items: { type: 'string' }, description: 'For tokens: the scopes to grant. Must be within the allowed scopes.' },
        target: str('For webhooks: the delivery target that will receive the events.'),
        name: str('Optional name of the vault entry, if the default is taken.'),
      },
      required: ['service', 'kind'],
    },
    run: (b, a) => b.provision(a),
  },
  {
    name: 'list_secrets',
    description: 'List what is in the vault: references, kinds, scopes and status. Values are never included.',
    inputSchema: { type: 'object', properties: {} },
    run: (b) => b.listSecrets(),
  },
  {
    name: 'deliver',
    description: 'Start a declared delivery target (for example the application server) with secrets in its environment. Pass variable names mapped to vault:// references. Use this instead of asking the human to put a token into the environment.',
    inputSchema: {
      type: 'object',
      properties: {
        target: str('Delivery target name from describe_service.'),
        env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Map of environment variable name to vault:// reference.' },
      },
      required: ['target', 'env'],
    },
    run: (b, a) => b.deliver(a),
  },
  {
    name: 'target_status',
    description: 'Health of a delivery target and the tail of its log, with secret values removed.',
    inputSchema: { type: 'object', properties: { target: str('Delivery target name.') }, required: ['target'] },
    run: (b, a) => b.targetStatus(a),
  },
  {
    name: 'revoke',
    description: 'Revoke a token or webhook at the service and mark the vault entry as revoked.',
    inputSchema: { type: 'object', properties: { ref: str('The vault:// reference to revoke.') }, required: ['ref'] },
    run: (b, a) => b.revoke(a),
  },
];

let broker = null;

async function callTool(name, args) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new BlindfoldError('unknown_tool', `Blindfold has no tool "${name}".`);
  // The broker is opened on every first use so that a missing setup is
  // reported as a tool error with a hint, not as a server that fails to start.
  broker ??= openBroker();
  return tool.run(broker, args ?? {});
}

const server = new Server({ name: 'blindfold', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const result = await callTool(request.params.name, request.params.arguments);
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
