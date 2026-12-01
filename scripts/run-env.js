#!/usr/bin/env node

const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const env = { ...process.env };

let commandIndex = 0;
while (commandIndex < args.length && args[commandIndex].includes('=')) {
  const [key, ...valParts] = args[commandIndex].split('=');
  env[key] = valParts.join('=');
  commandIndex++;
}

if (commandIndex >= args.length) {
  console.error('[run-env] No command specified');
  process.exit(1);
}

const command = args[commandIndex];
const commandArgs = args.slice(commandIndex + 1);

const isWin = process.platform === 'win32';
const spawnBin = isWin ? (process.env.ComSpec || 'cmd.exe') : command;
const spawnArgs = isWin ? ['/c', command, ...commandArgs] : commandArgs;

const child = spawn(spawnBin, spawnArgs, {
  stdio: 'inherit',
  env,
});

child.on('close', (code) => {
  process.exit(code || 0);
});

child.on('error', (err) => {
  console.error(`[run-env] Execution failed: ${err.message}`);
  process.exit(1);
});
