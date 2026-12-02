// The eight tools an agent sees. Shared by the MCP server (which lists them)
// and the broker daemon (which runs them). No tool returns a secret value.
const str = (description) => ({ type: 'string', description });

export const tools = [
  {
    name: 'preflight',
    description: 'Call this first, at the start of a task, with every service the task will need. It says what Blindfold will do by itself right now and what only the owner can do (identity verification, a captcha, a payment card, a policy change). If anything needs the owner, ask the owner once, at the start, with that whole list, then go on with everything that does not depend on it. Returns no secret value.',
    inputSchema: {
      type: 'object',
      properties: { services: { type: 'array', items: { type: 'string' }, description: 'Service names the task will need, for example ["acmepay"]. Omit to check every configured service.' } },
    },
    run: (b, a) => b.preflight(a),
  },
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
    description: 'Start a declared delivery target (for example the application server) so that it can use the secrets. Pass variable names mapped to vault:// references. Use this instead of asking the human to put a token into the environment.',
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
