#!/usr/bin/env node
// Start the local provider services (AcmeID and AcmePay) for the extended
// scenario and keep them running until Ctrl+C. The shop is not started here:
// Blindfold starts it when the agent calls `deliver`.
import { BlindfoldError } from '../src/errors.mjs';
import { homeDir } from '../src/home.mjs';
import { checkNode, startServices } from './lib.mjs';

checkNode();

try {
  const services = await startServices(homeDir(), { quiet: false });
  console.log('\nLocal services are running. Keep this terminal open; press Ctrl+C to stop.');
  console.log(`The shop will listen on http://127.0.0.1:${services.config.ports.shop} once the agent delivers its secrets.`);
  const stop = async () => { await services.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  for (const child of services.children) {
    child.once('exit', async (code) => {
      console.error(`A service stopped unexpectedly (exit code ${code}). Stopping the rest.`);
      await services.stop();
      process.exit(1);
    });
  }
} catch (err) {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(1);
}
