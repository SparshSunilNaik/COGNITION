// Lexical retrieval + attention latency at scale (in-process, no embeddings).
import { openDatabase } from '../../apps/server/src/db/database.ts';
import { MemoryStore } from '../../apps/server/src/memory/store.ts';
import { Retriever } from '../../apps/server/src/memory/retrieval.ts';
import { selectMemories, TokenEstimator } from '../../apps/server/src/attention/working-memory.ts';
const words = 'river lattice amber quantum harbor violet thesis cedar orbit falcon prism meadow copper signal tundra ember glacier saffron cobalt atlas'.split(' ');
const rnd = (n: number) => Math.floor(Math.random() * n);
for (const N of [1000, 5000]) {
  const db = openDatabase(':memory:', 'workspace');
  const store = new MemoryStore(db);
  const t0 = performance.now();
  db.exec('BEGIN');
  for (let i = 0; i < N; i++) {
    const w = Array.from({ length: 12 }, () => words[rnd(words.length)]).join(' ');
    store.create({ kind: 'semantic', title: `note ${i} ${words[rnd(20)]}`, content: `Fact ${i}: ${w} measured at ${rnd(1000)} units.`, source: 'user', origin: 'observed' });
  }
  db.exec('COMMIT');
  const insertMs = performance.now() - t0;
  const r = new Retriever(store, null);
  const est = new TokenEstimator();
  const times: number[] = [];
  for (let q = 0; q < 200; q++) {
    const query = `what do I know about ${words[rnd(20)]} and ${words[rnd(20)]}?`;
    const s = performance.now();
    const res = await r.search(query, { limit: 12, semantic: false });
    selectMemories(res.candidates, { budgetTokens: 1600, maxItems: 6, includeSensitive: false, estimate: (x) => est.estimate(x) });
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ memories: N, insertPerMemoryMs: +(insertMs / N).toFixed(3), retrievalP50Ms: +times[100].toFixed(2), retrievalP95Ms: +times[190].toFixed(2), retrievalMaxMs: +times[199].toFixed(2) }));
}
