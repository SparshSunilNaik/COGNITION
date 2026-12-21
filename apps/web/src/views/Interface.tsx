import { useStore } from '../lib/store';
import { Composer } from '../components/Composer';
import { Thread } from '../components/Thread';
import { Wordmark } from '../components/Wordmark';

const STARTERS = [
  { label: 'Remember that my favourite colour is ultramarine.', note: 'Memory, with your approval' },
  { label: 'What is 7^23 exactly?', note: 'Plans, then uses the calculator' },
  { label: 'What day of the week will it be 100 days from today?', note: 'Uses the calendar' },
];

function Presence() {
  const selection = useStore((s) => s.selection);
  const providers = useStore((s) => s.providers);
  const modelsLoaded = useStore((s) => s.modelsLoaded);
  const principal = useStore((s) => s.session?.principal);
  if (!modelsLoaded) return <p className="welcome__presence">Checking for local models…</p>;
  const p = selection ? providers.find((x) => x.id === selection.provider) : undefined;
  if (!p || !p.ok) {
    const ollama = providers.find((x) => x.kind === 'ollama');
    return (
      <p className="welcome__presence welcome__presence--setup" role="status">
        {ollama && !ollama.ok ? 'Ollama isn’t running. Open the Ollama app, then check again from the model menu.' : 'No language model is connected yet. Choose one from the model menu below.'}
      </p>
    );
  }
  return (
    <p className="welcome__presence">
      {principal === 'guest' ? (
        <>Guest session. Nothing said here reaches the owner’s memory, history or files, and it’s erased when the session ends.</>
      ) : (
        <>
          Running <strong>{selection!.model}</strong> on this computer{p.isFixture ? ' (test fixture, not a real model)' : ''}. Memory, planning and tools work around it.
        </>
      )}
    </p>
  );
}

export function Interface() {
  const messages = useStore((s) => s.messages);
  const activeId = useStore((s) => s.activeId);
  const loading = useStore((s) => s.loadingConversation);
  const send = useStore((s) => s.send);
  const empty = !activeId && messages.length === 0;

  if (empty) {
    return (
      <main id="main" className="stage stage--welcome">
        <section className="welcome" aria-labelledby="welcome-title">
          <h1 id="welcome-title" className="welcome__mark">
            <Wordmark size="hero" />
          </h1>
          <div className="welcome__horizon" aria-hidden="true" />
          <p className="welcome__tagline">Beyond the model.</p>
          <Presence />
          <Composer variant="hero" autoFocus />
          <ul className="starters" aria-label="Try">
            {STARTERS.map((s) => (
              <li key={s.label}>
                <button className="starter" onClick={() => void send(s.label, [])}>
                  <span className="starter__text">{s.label}</span>
                  <span className="starter__note readout">{s.note}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </main>
    );
  }

  return (
    <>
      <main id="main" className="stage stage--conversation">
        {loading && messages.length === 0 ? <p className="stage__loading readout">Opening conversation…</p> : <Thread />}
      </main>
      <div className="dock">
        <Composer variant="docked" />
      </div>
    </>
  );
}
