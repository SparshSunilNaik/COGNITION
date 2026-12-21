import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { APP_VERSION } from '../config.ts';
import { fenceUntrusted } from '../security/content.ts';

/**
 * Minimal MCP (Model Context Protocol) client over stdio: newline-delimited JSON-RPC 2.0.
 * External MCP servers are a separate trust boundary: their output is treated as untrusted
 * data, the process gets a minimal environment, and only read-only tools are ever invoked.
 */
export class McpStdioClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buf = '';
  private command: string;
  private args: string[];
  stderrTail = '';

  constructor(command: string, args: string[]) {
    this.command = command;
    this.args = args;
  }

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null;
  }

  async start(timeoutMs = 20_000): Promise<{ serverName: string; tools: { name: string; description?: string; annotations?: { readOnlyHint?: boolean } }[] }> {
    this.proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '', LANG: 'en_US.UTF-8' },
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d: string) => this.onData(d));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-2000);
    });
    this.proc.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error('MCP server exited'));
      this.pending.clear();
    });
    this.proc.on('error', (e) => {
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
    });
    const init = (await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cognition', version: APP_VERSION } }, timeoutMs)) as {
      serverInfo?: { name?: string };
    };
    this.notify('notifications/initialized', {});
    const list = (await this.request('tools/list', {}, timeoutMs)) as { tools?: { name: string; description?: string; annotations?: { readOnlyHint?: boolean } }[] };
    return { serverName: init.serverInfo?.name ?? 'unknown', tools: list.tools ?? [] };
  }

  private onData(d: string) {
    this.buf += d;
    if (this.buf.length > 8_000_000) {
      this.stop();
      return;
    }
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP error'));
          else p.resolve(msg.result);
        }
      } catch {
        /* ignore non-JSON output */
      }
    }
  }

  request(method: string, params: unknown, timeoutMs = 20_000, signal?: AbortSignal): Promise<unknown> {
    if (!this.proc) return Promise.reject(new Error('MCP server not started'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, timeoutMs);
      const done = (fn: () => void) => {
        clearTimeout(timer);
        fn();
      };
      signal?.addEventListener('abort', () => done(() => reject(new Error('Cancelled'))), { once: true });
      this.pending.set(id, { resolve: (v) => done(() => resolve(v)), reject: (e) => done(() => reject(e)) });
      this.proc!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method: string, params: unknown) {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  stop() {
    this.proc?.kill('SIGTERM');
    this.proc = null;
  }
}

const READ_ONLY_NAME = /(search|recall|query|lookup|find|status|get|read|list)/i;
const WRITE_NAME = /(create|write|update|delete|remove|correct|tombstone|submit|import|approve|set|put|add)/i;

/** Read-only bridge to Universal Brain (https://github.com/SparshSunilNaik/mybrain). Owner-only; off by default. */
export class BrainAdapter {
  private client: McpStdioClient | null = null;
  private searchTool: string | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private getConfig: () => { enabled: boolean; command: string; args: string[] };
  lastError: string | null = null;
  serverName: string | null = null;

  constructor(getConfig: () => { enabled: boolean; command: string; args: string[] }) {
    this.getConfig = getConfig;
  }

  get enabled(): boolean {
    const c = this.getConfig();
    return c.enabled && !!c.command;
  }

  private async connect(): Promise<McpStdioClient> {
    if (this.client?.running && this.searchTool) return this.client;
    const c = this.getConfig();
    this.client = new McpStdioClient(c.command, c.args);
    try {
      const info = await this.client.start();
      this.serverName = info.serverName;
      const candidates = info.tools.filter((t) => (t.annotations?.readOnlyHint ?? READ_ONLY_NAME.test(t.name)) && !WRITE_NAME.test(t.name));
      this.searchTool = candidates.find((t) => /search/i.test(t.name))?.name ?? candidates.find((t) => /recall|query|find/i.test(t.name))?.name ?? null;
      if (!this.searchTool) throw new Error('No read-only search tool found on the MCP server');
      this.lastError = null;
      return this.client;
    } catch (err) {
      this.lastError = `${(err as Error).message}${this.client.stderrTail ? ` — ${this.client.stderrTail.slice(-300)}` : ''}`;
      this.client.stop();
      this.client = null;
      throw err;
    }
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), 5 * 60_000);
    this.idleTimer.unref();
  }

  async search(query: string, signal?: AbortSignal): Promise<{ server: string; tool: string; results: { text: string }[] }> {
    if (!this.enabled) throw new Error('Universal Brain is not enabled');
    const client = await this.connect();
    this.touch();
    const res = (await client.request('tools/call', { name: this.searchTool, arguments: { query } }, 20_000, signal)) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    if (res.isError) throw new Error(`Universal Brain error: ${res.content?.map((c) => c.text).join(' ').slice(0, 300)}`);
    const results = (res.content ?? []).filter((c) => c.type === 'text' && c.text).map((c) => ({ text: fenceUntrusted('external_memory', c.text!.slice(0, 4000)) }));
    return { server: this.serverName ?? 'universal-brain', tool: this.searchTool!, results };
  }

  status(): { enabled: boolean; connected: boolean; server: string | null; tool: string | null; error: string | null } {
    return { enabled: this.enabled, connected: !!this.client?.running, server: this.serverName, tool: this.searchTool, error: this.lastError };
  }

  stop() {
    this.client?.stop();
    this.client = null;
  }
}
