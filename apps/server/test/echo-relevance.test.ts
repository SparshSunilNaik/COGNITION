import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FenceEchoFilter } from '../src/providers/types.ts';
import { openDatabase } from '../src/db/database.ts';
import { MemoryStore } from '../src/memory/store.ts';
import { Retriever } from '../src/memory/retrieval.ts';
import { selectMemories, TokenEstimator } from '../src/attention/working-memory.ts';

const run = (chunks: string[]) => {
  const f = new FenceEchoFilter();
  return chunks.map((c) => f.push(c)).join('') + f.flush();
};

test('echoed internal context blocks never reach the user, even when tags split across chunks', () => {
  const answer = 'Here is the table.\n\n<retrieved_memory>\n- User likes ultramarine\n</retrieved_memory>\nDone.';
  for (const size of [1, 3, 7, 1000]) {
    const chunks = answer.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
    assert.equal(run(chunks), 'Here is the table.\n\n\nDone.', `chunk size ${size}`);
  }
  assert.equal(run(['stray </tool_results> tag']), 'stray  tag');
  assert.equal(run(['if a < b and <div> stays']), 'if a < b and <div> stays');
  assert.equal(run(['x <conversation_summary', '>hidden']), 'x ');
});

test('attention selects memories only on real evidence (no rank-relative false positives)', async () => {
  const store = new MemoryStore(openDatabase(':memory:', 'workspace'));
  const add = (title: string, content: string) => store.create({ kind: 'semantic', title, content, source: 'user', origin: 'observed' });
  add('Colour', 'My favourite colour is ultramarine.');
  add('Coffee', 'I prefer my coffee with oat milk and no sugar.');
  add('Partner', 'Priya Raman is my lab partner; she specialises in Raman spectroscopy.');
  add('Function note', 'The function keys on my keyboard are remapped.');
  const r = new Retriever(store, null);
  const est = new TokenEstimator();
  const pick = async (q: string) => {
    const res = await r.search(q, { limit: 12, semantic: false });
    return selectMemories(res.candidates, { budgetTokens: 2000, maxItems: 6, includeSensitive: false, estimate: (s) => est.estimate(s) }).selected.map((s) => s.memory.title);
  };
  assert.deepEqual(await pick('Write a TypeScript function that debounces another function. Then give a small table comparing debounce and throttle.'), []);
  assert.deepEqual(await pick("What's my favourite colour?"), ['Colour']);
  assert.deepEqual(await pick('How do I take my coffee?'), ['Coffee']);
  assert.deepEqual(await pick('Who is my lab partner, and what does she specialise in?'), ['Partner']);
});
