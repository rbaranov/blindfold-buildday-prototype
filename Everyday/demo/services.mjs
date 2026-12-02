#!/usr/bin/env node
// Start everything the extended scenario needs and keep it running until
// Ctrl+C: the local providers (AcmeID, AcmePay, AcmeMail) and the Blindfold broker.
// The broker asks for the master password and keeps the vault key in memory
// only; stopping this command locks the vault again. The shop is not started
// here: Blindfold starts it when the agent calls `deliver`.
import { startDaemon } from '../src/daemon.mjs';
import { BlindfoldError } from '../src/errors.mjs';
import { homeDir, loadConfig } from '../src/home.mjs';
import { readMasterPassword } from '../src/password.mjs';
import { checkNode, startServices } from './lib.mjs';

checkNode();

try {
  const home = homeDir();
  loadConfig(home);
  const masterPassword = await readMasterPassword('Master password (hidden): ');
  const services = await startServices(home, { quiet: false });
  let daemon;
  try {
    daemon = await startDaemon({ home, masterPassword });
  } catch (err) {
    await services.stop();
    throw err;
  }
  console.log('\nBlindfold broker is running: the vault is unlocked in this process\'s memory only.');
  console.log('Keep this terminal open; press Ctrl+C to stop the services and lock the vault.');
  console.log(`The shop will listen on http://127.0.0.1:${services.config.ports.shop} once the agent delivers its secrets.`);
  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    await daemon.close();
    await services.stop();
    process.exit(code);
  };
  daemon.onShutdown = () => stop(0);
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  for (const child of services.children) {
    child.once('exit', (code) => {
      if (stopping) return;
      console.error(`A service stopped unexpectedly (exit code ${code}). Stopping the rest.`);
      stop(1);
    });
  }
} catch (err) {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(1);
}
