import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BrainAdapter } from '../src/integrations/universal-brain.ts';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-mcp.mjs');

test('Universal Brain adapter: read-only tool only, output fenced as untrusted, disabled by default', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cog-mcp-')), 'calls.log');
  const disabled = new BrainAdapter(() => ({ enabled: false, command: process.execPath, args: [fake, log] }));
  assert.equal(disabled.enabled, false);
  await assert.rejects(disabled.search('x'), /not enabled/);

  const brain = new BrainAdapter(() => ({ enabled: true, command: process.execPath, args: [fake, log] }));
  try {
    const r = await brain.search('thesis', AbortSignal.timeout(10_000));
    assert.equal(r.server, 'fake-brain');
    assert.equal(r.tool, 'memory_search');
    assert.equal(r.results.length, 1);
    const text = r.results[0].text;
    assert.match(text, /^<external_memory>/);
    assert.equal((text.match(/<\/external_memory>/g) ?? []).length, 1, 'a closing tag inside the data must be neutralised');
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call:memory_search']);
    assert.ok(!calls.some((c) => c.includes('memory_create')), 'write tools are never invoked');
    assert.equal(brain.status().connected, true);
  } finally {
    brain.stop();
  }
});

test('Universal Brain adapter: a missing command fails cleanly with a reported error', async () => {
  const brain = new BrainAdapter(() => ({ enabled: true, command: '/nonexistent/ub-mcp', args: [] }));
  await assert.rejects(brain.search('x', AbortSignal.timeout(5_000)));
  assert.ok(brain.status().error);
  brain.stop();
});
