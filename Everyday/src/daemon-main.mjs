#!/usr/bin/env node
// Start the broker daemon as its own process. The master password comes from
// a hidden prompt, or from the first line of stdin when it is piped in.
import { BlindfoldError } from './errors.mjs';
import { homeDir } from './home.mjs';
import { startDaemon } from './daemon.mjs';
import { readMasterPassword } from './password.mjs';

try {
  const masterPassword = await readMasterPassword('Master password: ');
  const daemon = await startDaemon({ home: homeDir(), masterPassword });
  console.log(`Blindfold broker is running (pid ${process.pid}). The vault key is in this process's memory only.`);
  const stop = async () => { await daemon.close(); process.exit(0); };
  daemon.onShutdown = stop;
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (err) {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(1);
}
