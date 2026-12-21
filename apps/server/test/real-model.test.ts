import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Client, type Harness, ofType, startApp } from './helpers.ts';

const ENABLED = process.env.COGNITION_REAL_MODEL === '1';
const MODEL = process.env.COGNITION_REAL_MODEL_NAME || 'qwen3:4b';
const OLLAMA = process.env.COGNITION_OLLAMA_URL || 'http://127.0.0.1:11434';

describe(`real model (Ollama ${MODEL})`, { skip: ENABLED ? false : 'set COGNITION_REAL_MODEL=1 to run against a local Ollama model' }, () => {
  let h: Harness;
  let o: Client;

  before(async () => {
    h = await startApp();
    h.app.settings.update({
      defaultProvider: 'ollama',
      defaultModel: MODEL,
      providers: { ollama: { enabled: true, baseUrl: OLLAMA }, openaiCompatible: [] },
    });
    o = await h.owner();
    const models = await o.get('/api/models?refresh=1');
    const ollama = models.json.providers.find((p: { id: string }) => p.id === 'ollama');
    assert.ok(ollama?.ok, `Ollama is not reachable at ${OLLAMA}`);
    assert.ok(ollama.models.some((m: { id: string }) => m.id === MODEL), `${MODEL} is not installed (ollama pull ${MODEL})`);
  });
  after(async () => {
    await h?.close();
  });

  test('greeting: one direct model call with a clean, complete answer', { timeout: 240_000 }, async () => {
    const conv = await o.conversation();
    const { events, assistantMessage } = await o.run(conv, 'Hello! Who are you, in one sentence?', {}, { timeoutMs: 230_000 });
    assert.equal(events.at(-1)!.type, 'cycle.completed', JSON.stringify(ofType(events, 'cycle.failed')[0]?.error));
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'direct');
    const msg = (await o.get(`/api/conversations/${conv}`)).json.messages.find((m: { id: string }) => m.id === assistantMessage.id);
    assert.equal(msg.status, 'complete');
    assert.ok(msg.content.trim().length > 0);
    assert.doesNotMatch(msg.content, /<\/?think>/);
    assert.equal(msg.meta.provider, 'ollama');
    assert.equal(msg.meta.model, MODEL);
    assert.equal(ofType(events, 'cycle.completed')[0].usage.modelCalls >= 1, true);
  });

  test('arithmetic: plans, uses the calculator and states the exact result', { timeout: 330_000 }, async () => {
    const conv = await o.conversation();
    const { events, assistantMessage } = await o.run(conv, 'What is 48271 * 65537 - 1234? Give the exact number.', {}, { timeoutMs: 320_000 });
    assert.equal(events.at(-1)!.type, 'cycle.completed', JSON.stringify(ofType(events, 'cycle.failed')[0]?.error));
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'deliberate');
    assert.ok(ofType(events, 'tool.completed').some((e) => e.tool === 'math.evaluate' && e.ok), 'calculator was not used');
    const msg = (await o.get(`/api/conversations/${conv}`)).json.messages.find((m: { id: string }) => m.id === assistantMessage.id);
    assert.ok(msg.content.replace(/[\s,_ ]/g, '').includes('3163535293'), msg.content);
    assert.doesNotMatch(msg.content, /<\/?think>/);
    assert.notEqual(ofType(events, 'evaluation.completed')[0]?.verdict, 'fail');
  });
});
