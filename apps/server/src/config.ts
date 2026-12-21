import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  /** Directory that holds all runtime data. Never inside the source repository. */
  home: string;
  host: '127.0.0.1';
  port: number;
  /** Extra origins allowed to call the API (used only by the Vite dev server). */
  devOrigins: string[];
  /** Built web client to serve, or null when running API-only (dev mode). */
  webDist: string | null;
  /** Expose the deterministic fixture provider. Tests and lab fixtures only. */
  enableFixture: boolean;
  /** Skip probing real providers (tests). */
  offline: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export const DEFAULT_PORT = 7099;
export const APP_VERSION = '0.9.0-rc.1';

export function defaultHome(): string {
  const h = os.homedir();
  if (process.platform === 'darwin') return path.join(h, 'Library', 'Application Support', 'COGNITION');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(h, 'AppData', 'Roaming'), 'COGNITION');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(h, '.local', 'share'), 'cognition');
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..', '..');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = path.resolve(env.COGNITION_HOME || defaultHome());
  const port = Number(env.COGNITION_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Invalid COGNITION_PORT: ${env.COGNITION_PORT}`);
  const dist = env.COGNITION_WEB_DIST ?? path.join(REPO_ROOT, 'apps', 'web', 'dist');
  const devOrigins = (env.COGNITION_DEV_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(s));
  return {
    home,
    host: '127.0.0.1',
    port,
    devOrigins,
    webDist: fs.existsSync(path.join(dist, 'index.html')) ? dist : null,
    enableFixture: env.COGNITION_ENABLE_FIXTURE === '1',
    offline: env.COGNITION_OFFLINE === '1',
    logLevel: (env.COGNITION_LOG_LEVEL as AppConfig['logLevel']) || 'info',
  };
}

export function ensureHome(home: string): void {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const d of ['guests', 'backups', 'files', 'logs']) fs.mkdirSync(path.join(home, d), { recursive: true, mode: 0o700 });
}
