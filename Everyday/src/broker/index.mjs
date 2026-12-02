// Builds a broker from the Blindfold home: configuration, vault, audit log.
import { homeDir, loadConfig, loadSessionKey, paths } from '../home.mjs';
import { FileVault } from '../vault/file-vault.mjs';
import { AuditLog } from './audit.mjs';
import { Broker } from './broker.mjs';
import acmepay from './recipes/acmepay.mjs';

export const recipes = { acmepay };

export function openBroker(home = homeDir()) {
  const p = paths(home);
  const config = loadConfig(home);
  const vault = new FileVault(p.vault, loadSessionKey(home));
  return new Broker({ config, vault, audit: new AuditLog(p.audit), recipes, logsDir: p.logs });
}
