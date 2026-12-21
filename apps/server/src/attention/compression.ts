import type { Provider } from '../providers/types.ts';
import type { Workspace } from '../workspace.ts';

/**
 * Working-memory compression. When the unsummarised part of a conversation grows past half of
 * the context budget, earlier messages are condensed into a new *versioned* summary. Summaries
 * are derived, fallible artifacts: they carry provenance (method, covered range, source hash),
 * are marked stale automatically if covered messages change, and standing user instructions
 * are pinned separately so compression can never silently drop them.
 */
export async function maybeCompress(
  ws: Workspace,
  conversationId: string,
  opts: { provider: Provider | null; model: string; contextTokens: number; estimate: (s: string) => number; keepRecent?: number },
): Promise<{ version: number; method: 'model' | 'extractive' } | null> {
  const history = ws.history(conversationId);
  const prev = ws.latestSummary(conversationId);
  const uncovered = history.filter((m) => !prev || prev.stale || m.seq > prev.coversUntilSeq);
  const tokens = uncovered.reduce((n, m) => n + opts.estimate(m.content), 0);
  if (tokens < opts.contextTokens * 0.5) return null;
  const keep = opts.keepRecent ?? 6;
  const toCover = history.slice(0, Math.max(0, history.length - keep));
  if (toCover.length < 4) return null;
  const until = toCover.at(-1)!.seq;
  if (prev && !prev.stale && prev.coversUntilSeq >= until) return null;

  const fresh = toCover.filter((m) => !prev || prev.stale || m.seq > prev.coversUntilSeq);
  const transcript = fresh.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1500)}`).join('\n');
  const prior = prev && !prev.stale ? `Previous summary:\n${prev.content}\n\n` : '';

  if (opts.provider) {
    try {
      let text = '';
      for await (const chunk of opts.provider.chat({
        model: opts.model,
        messages: [
          {
            role: 'system',
            content:
              'You compress conversations for an assistant’s working memory. Write at most 12 terse bullet points covering: the user’s goals, decisions made, facts the user stated about themselves, unresolved questions, and any standing instructions (quote them verbatim). No preamble.',
          },
          { role: 'user', content: `${prior}Conversation to compress:\n${transcript}` },
        ],
        temperature: 0.2,
        maxTokens: 600,
        contextTokens: opts.contextTokens,
        signal: AbortSignal.timeout(120_000),
      })) {
        if (chunk.type === 'text') text += chunk.text;
        if (chunk.type === 'reset') text = '';
      }
      if (text.trim()) {
        const version = ws.addSummary(conversationId, text.trim().slice(0, 4000), until, 'model');
        return { version, method: 'model' };
      }
    } catch {
      /* fall back to extractive */
    }
  }
  const bullets = [
    ...(prior ? [prior.trim()] : []),
    ...fresh
      .filter((m) => m.role === 'user')
      .map((m) => `- User: ${(m.content.split(/(?<=[.!?])\s/)[0] ?? m.content).slice(0, 200)}`),
  ];
  const version = ws.addSummary(conversationId, bullets.join('\n').slice(0, 4000), until, 'extractive');
  return { version, method: 'extractive' };
}
