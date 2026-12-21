// Development: API server (with the Vite origin allowed) + Vite dev server, stopped together.
import { spawn } from 'node:child_process';
const env = { ...process.env, COGNITION_DEV_ORIGINS: 'http://127.0.0.1:5173', COGNITION_NO_BROWSER: '1' };
const procs = [
  spawn(process.execPath, ['apps/server/src/main.ts'], { stdio: 'inherit', env }),
  spawn('npm', ['run', 'dev', '-w', '@cognition/web'], { stdio: 'inherit', env }),
];
const stop = () => {
  for (const p of procs) p.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => code && stop());
