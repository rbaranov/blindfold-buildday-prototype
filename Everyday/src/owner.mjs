// The owner's side: operations that need the master password and are never
// reachable through MCP.
import { loadConfig, vaultSpec } from './home.mjs';
import { openVault } from './vault/index.mjs';

export function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    console.error(`Blindfold needs Node.js 20 or newer. This is Node.js ${process.versions.node}.`);
    process.exit(1);
  }
}

export async function ownerVault(home, masterPassword) {
  return openVault(vaultSpec(home, loadConfig(home)), masterPassword);
}

/** Read every stored value. Used by the leak scan only. */
export async function revealAll(home, masterPassword) {
  const vault = await ownerVault(home, masterPassword);
  const out = [];
  for (const ref of await vault.list()) {
    const entry = await vault.get(ref);
    if (entry?.value) out.push({ ref, value: entry.value });
  }
  return out;
}
