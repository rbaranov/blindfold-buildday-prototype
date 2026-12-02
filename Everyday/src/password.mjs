// Reading the master password without leaving it anywhere: a hidden prompt on
// a terminal, or the first line of stdin when another program pipes it in.
// BLINDFOLD_MASTER_PASSWORD is accepted for unattended runs; it is the least
// safe option, because other processes of the same user can read environments.
import { BlindfoldError } from './errors.mjs';

function promptHidden(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    // Raw mode first: once the question is visible, nothing typed is echoed,
    // not even a key pressed in the same instant.
    stdin.setRawMode(true);
    stdout.write(question);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (result) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
      resolve(result);
    };
    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(value);
        if (ch === '\u0003') { done(''); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    }
    stdin.on('data', onData);
  });
}

async function firstLineOfStdin() {
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.includes('\n')) break;
  }
  return text.split(/\r?\n/)[0];
}

export async function readMasterPassword(question, { allowEmpty = false } = {}) {
  let password;
  if (process.env.BLINDFOLD_MASTER_PASSWORD) password = process.env.BLINDFOLD_MASTER_PASSWORD;
  else if (process.stdin.isTTY) password = await promptHidden(question);
  else password = await firstLineOfStdin();
  if (!password && !allowEmpty) {
    throw new BlindfoldError('no_master_password', 'No master password was given.',
      'Run the command in your own terminal and type it, or pipe it in on stdin.');
  }
  return password;
}
