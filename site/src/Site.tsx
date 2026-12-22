import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Wordmark } from '../../apps/web/src/components/Wordmark';
import { LabChart } from './LabChart';

const REPO = 'https://github.com/SparshSunilNaik/COGNITION';
const DOC = (p: string) => `${REPO}/blob/main/${p}`;
const VERSION = '0.9.0-rc.2';
const shot = (name: string) => new URL(`./assets/shots/${name}.jpg`, import.meta.url).href;

const SECTIONS = [
  { id: 'demo', label: 'Demo' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'memory', label: 'Memory' },
  { id: 'tools', label: 'Tools' },
  { id: 'modes', label: 'Modes' },
  { id: 'laboratory', label: 'Laboratory' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'start', label: 'Get started' },
];

// ── scroll reveal ───────────────────────────────────────────────────────────
function useReveal() {
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>('[data-reveal]')];
    if (!('IntersectionObserver' in window)) {
      els.forEach((e) => e.classList.add('in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries)
          if (en.isIntersecting) {
            en.target.classList.add('in');
            io.unobserve(en.target);
          }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
}

function useActiveSection() {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) if (en.isIntersecting) setActive(en.target.id);
      },
      { rootMargin: '-45% 0px -50% 0px' },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    const hero = document.getElementById('top');
    if (hero) io.observe(hero);
    return () => io.disconnect();
  }, []);
  return active;
}

// ── navigation ──────────────────────────────────────────────────────────────
function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const active = useActiveSection();
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <header className={`nav ${scrolled || open ? 'nav--solid' : ''}`}>
      <div className="nav__inner">
        <a className="nav__brand" href="#top" aria-label="COGNITION — back to top">
          <Wordmark size="rail" title="COGNITION" />
        </a>
        <nav aria-label="Sections" className="nav__sections">
          <ul>
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} aria-current={active === s.id ? 'true' : undefined}>
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <a className="nav__gh" href={REPO}>
          View GitHub
        </a>
        <button className="nav__menu" aria-expanded={open} aria-controls="nav-sheet" onClick={() => setOpen((o) => !o)}>
          <span className="nav__menu-bars" aria-hidden="true" />
          <span className="sr-only">{open ? 'Close menu' : 'Menu'}</span>
        </button>
      </div>
      <div id="nav-sheet" className="nav__sheet" hidden={!open}>
        <ul>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} onClick={() => setOpen(false)}>
                {s.label}
              </a>
            </li>
          ))}
          <li>
            <a href={REPO} onClick={() => setOpen(false)}>
              View GitHub <span aria-hidden="true">↗</span>
            </a>
          </li>
        </ul>
      </div>
    </header>
  );
}

// ── hero ────────────────────────────────────────────────────────────────────
function HeroMark() {
  const ref = useRef<HTMLDivElement>(null);
  // Each stroke of the Chamfer wordmark is drawn on in sequence; the Solar edge ignites last.
  useLayoutEffect(() => {
    const paths = ref.current?.querySelectorAll<SVGPathElement>('svg g path');
    paths?.forEach((p, i) => {
      p.setAttribute('pathLength', '1');
      p.style.setProperty('--i', String(i));
      // Once drawn, drop the dash so closed letters join with a true miter.
      p.addEventListener('animationend', () => p.classList.add('drawn'), { once: true });
    });
  }, []);
  return (
    <div className="hero__mark" ref={ref}>
      <Wordmark size="hero" title="COGNITION" />
    </div>
  );
}

function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="hero-title">
      <div className="hero__bg" aria-hidden="true">
        <div className="hero__floor" />
        <div className="hero__halftone" />
        <div className="hero__beam" />
      </div>
      <div className="hero__frame" aria-hidden="true">
        <span className="crop crop--tl" />
        <span className="crop crop--tr" />
        <span className="crop crop--bl" />
        <span className="crop crop--br" />
      </div>
      <div className="wrap hero__inner">
        <p className="hero__kicker readout">
          <span className="tick tick--solar" aria-hidden="true" />
          Release candidate {VERSION}, source on GitHub
        </p>
        <h1 id="hero-title" className="sr-only">
          COGNITION — Beyond the model.
        </h1>
        <HeroMark />
        <div className="horizon" aria-hidden="true">
          <span className="horizon__origin" />
          <span className="horizon__line" />
        </div>
        <div className="hero__grid">
          <div className="hero__copy">
            <p className="hero__tagline" aria-hidden="true">
              Beyond the model.
            </p>
            <p className="hero__lead">A local-first cognitive architecture that gives language models persistent memory, structured planning and permissioned tools.</p>
            <div className="hero__actions">
              <a className="cta cta--primary" href="#demo">
                Try the interactive demo
              </a>
              <a className="cta" href="#intro">
                Explore COGNITION
              </a>
            </div>
            <ul className="hero__links">
              <li>
                <a href="#architecture">Explore the architecture</a>
              </li>
              <li>
                <a href="#start">Run locally</a>
              </li>
              <li>
                <a href={REPO}>
                  View GitHub <span aria-hidden="true">↗</span>
                </a>
              </li>
            </ul>
          </div>
          <dl className="hero__spec">
            <div>
              <dt className="readout">Runs on</dt>
              <dd>Your computer, at 127.0.0.1</dd>
            </div>
            <div>
              <dt className="readout">Works with</dt>
              <dd>Any local model: Ollama, MLX, LM Studio or another OpenAI-compatible server</dd>
            </div>
            <div>
              <dt className="readout">Verified with</dt>
              <dd>Qwen3 4B on a MacBook Air</dd>
            </div>
            <div>
              <dt className="readout">Sends data to</dt>
              <dd>No one</dd>
            </div>
          </dl>
        </div>
      </div>
      <a className="hero__cue readout" href="#intro">
        <span>Scroll</span>
        <span className="hero__cue-line" aria-hidden="true" />
      </a>
    </section>
  );
}

function Intro() {
  return (
    <section className="intro" id="intro" aria-label="What COGNITION is">
      <div className="wrap">
        <p className="intro__statement" data-reveal>
          On its own, a small language model forgets you between conversations, <em className="solar">guesses at arithmetic</em> and loses track of long instructions. COGNITION surrounds it with <em className="ion">memory</em>, <em className="solar">planning</em>, <em className="solar">permissioned tools</em> and <em>verification</em> — ordinary, inspectable code — so the same model can do measurably more.
        </p>
        <div className="intro__facts" data-reveal>
          <Fact n="31% → 94%" label="tasks passed by the same 4B model, alone versus with the full architecture" href="#laboratory" />
          <Fact n="127.0.0.1" label="the only address it listens on. It talks to models on your computer and nothing else." href="#privacy" />
          <Fact n="1 approval" label="between COGNITION and anything that writes: memories, files" href="#tools" />
        </div>
      </div>
    </section>
  );
}

function Fact({ n, label, href }: { n: string; label: string; href: string }) {
  return (
    <a className="fact" href={href}>
      <span className="fact__n">{n}</span>
      <span className="fact__label">{label}</span>
    </a>
  );
}

// ── section scaffolding ─────────────────────────────────────────────────────
function SectionHead({ index, label, title, children, tone }: { index: string; label: string; title: ReactNode; children?: ReactNode; tone?: 'ion' | 'solar' }) {
  return (
    <header className={`shead ${tone ? `shead--${tone}` : ''}`} data-reveal>
      <p className="shead__label readout">
        <span className="shead__index">{index}</span>
        {label}
      </p>
      <h2 className="shead__title">{title}</h2>
      {children && <div className="shead__lead">{children}</div>}
    </header>
  );
}

// ── interactive demonstration ───────────────────────────────────────────────
type Scenario = { id: string; label: string; note: string; ask?: string; go?: string; kind: 'recorded' | 'live' | 'view' };
const SCENARIOS: Scenario[] = [
  { id: 'hello', label: 'Say hello', note: 'One model call. No memory, no tools.', ask: 'Hi! What can you do?', kind: 'recorded' },
  { id: 'remember', label: 'Remember something', note: 'A plan, then it waits for your approval. Try both answers.', ask: 'Remember that my favourite colour is ultramarine.', kind: 'recorded' },
  { id: 'recall', label: 'Ask about it', note: 'Retrieves the memory, if you approved it.', ask: 'What’s my favourite colour?', kind: 'recorded' },
  { id: 'math', label: 'Exact arithmetic', note: 'Planned by rules, computed by the calculator.', ask: 'What is 7^23 exactly?', kind: 'recorded' },
  { id: 'know', label: 'What it knows', note: 'Hybrid memory retrieval about a fictional user.', ask: 'What do you know about my cargo bike project?', kind: 'recorded' },
  { id: 'code', label: 'Code and tables', note: 'Markdown, highlighting and tables.', ask: 'Write a TypeScript function that clamps a number to a range, with a short table of edge cases.', kind: 'recorded' },
  { id: 'date', label: 'A date, live', note: 'The real calendar tool, running in your browser.', ask: 'What day of the week will it be 100 days from today?', kind: 'live' },
  { id: 'big', label: 'Your own sum', note: 'The real calculator, running in your browser.', ask: 'What is 2^128 - 1?', kind: 'live' },
  { id: 'immersion', label: 'Immersion', note: 'Full-screen reading of the latest exchange.', go: 'immersion', kind: 'view' },
  { id: 'cycles', label: 'Architect: cycles', note: 'Every event of every cycle, inspectable.', go: 'architect/cycles', kind: 'view' },
  { id: 'memories', label: 'Architect: memory', note: 'The memory explorer.', go: 'architect/memory', kind: 'view' },
  { id: 'lab', label: 'Architect: laboratory', note: 'The real experiment runs.', go: 'architect/lab', kind: 'view' },
];

function Demo() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [load, setLoad] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const queue = useRef<Scenario | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  // Load the demonstration when it approaches the viewport (it is a full application).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (en) => {
        if (en.some((e) => e.isIntersecting)) {
          setLoad(true);
          io.disconnect();
        }
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const post = useCallback((s: Scenario) => {
    const w = frame.current?.contentWindow;
    if (!w) return;
    w.postMessage(s.ask ? { source: 'cognition-site', action: 'ask', text: s.ask } : { source: 'cognition-site', action: 'go', where: s.go }, location.origin);
  }, []);

  useEffect(() => {
    const on = (e: MessageEvent) => {
      // Same-origin only. (WebKit does not report e.source as identical to iframe.contentWindow.)
      if (e.origin !== location.origin) return;
      if ((e.data as { source?: string; type?: string })?.source === 'cognition-demo' && e.data.type === 'ready') {
        setReady(true);
        if (queue.current) {
          post(queue.current);
          queue.current = null;
        }
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [post]);

  const run = (s: Scenario) => {
    setCurrent(s.id);
    setLoad(true);
    if (ready) post(s);
    else queue.current = s;
    if (window.matchMedia('(max-width: 899px)').matches) frame.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const demoUrl = (s?: Scenario) => {
    const base = `${import.meta.env.BASE_URL}demo/`;
    if (!s) return base;
    return s.ask ? `${base}?ask=${encodeURIComponent(s.ask)}` : `${base}?go=${encodeURIComponent(s.go!)}`;
  };

  return (
    <section className="section demo-section" id="demo" aria-labelledby="demo-title">
      <div className="wrap">
        <SectionHead index="01" label="Interactive demonstration" title={<span id="demo-title">The real interface, in your browser.</span>}>
          <p>
            This is COGNITION’s actual web client, running against a stand-in for its local service that lives entirely in this page. Pick a scenario, or type your own message. Arithmetic, dates and “Remember that …” requests are worked out by COGNITION’s real rules and tools, right here in your browser.
          </p>
          <p className="honest">
            <strong>Nothing here is live AI.</strong> Answers are either <em>recordings</em> of a real run with Qwen3 4B on a laptop, replayed faster than they happened, or <em>scripted</em>; each answer’s margin says which. The person in the demo is fictional, and nothing you type leaves the page.
          </p>
        </SectionHead>
      </div>
      <div className="wrap wrap--wide demo" ref={wrap}>
        <div className="demo__scenarios" data-reveal>
          {[
            { title: 'Ask', items: SCENARIOS.filter((s) => s.kind !== 'view') },
            { title: 'Look around', items: SCENARIOS.filter((s) => s.kind === 'view') },
          ].map((g) => (
            <div key={g.title} className="scenario-group" role="group" aria-label={g.title}>
              <p className="scenario-group__title readout">{g.title}</p>
              {g.items.map((s) => (
                <button key={s.id} type="button" className={`scenario scenario--${s.kind}`} aria-pressed={current === s.id} onClick={() => run(s)}>
                  <span className="scenario__label">{s.label}</span>
                  <span className="scenario__kind readout">{s.kind === 'recorded' ? 'Recorded' : s.kind === 'live' ? 'Live' : ''}</span>
                  <span className="scenario__note">{s.note}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="demo__device" data-reveal>
          <div className="demo__chrome">
            <span className="demo__dot" aria-hidden="true" />
            <span className="readout">COGNITION, interactive demonstration</span>
            <a className="demo__open readout" href={demoUrl()} target="_blank" rel="noopener">
              Open full screen <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className="demo__screen">
            {load ? (
              <iframe ref={frame} src={`${import.meta.env.BASE_URL}demo/?embed=1`} title="COGNITION interactive demonstration" />
            ) : (
              <div className="demo__placeholder">
                <img src={shot('welcome')} alt="" loading="lazy" />
              </div>
            )}
          </div>
        </div>
        <div className="demo__mobile">
          <img src={shot('welcome-phone')} alt="The COGNITION welcome screen on a phone" loading="lazy" width="390" height="760" />
          <a className="cta cta--primary" href={demoUrl()}>
            Launch the demonstration
          </a>
          <ul className="demo__mobile-list">
            {SCENARIOS.slice(0, 8).map((s) => (
              <li key={s.id}>
                <a href={demoUrl(s)}>
                  <span>{s.label}</span>
                  <span className="readout">{s.note}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

// ── architecture ────────────────────────────────────────────────────────────
const STATIONS = [
  { id: 'depth', name: 'Depth', tone: 'frost', kind: 'Rules', text: 'Decides how much machinery a message needs: a direct answer, recall from memory, or a deliberate plan. Decided by rules, before any model call.' },
  { id: 'memory', name: 'Memory', tone: 'ion', kind: 'Retrieval', text: 'Full-text search and local embeddings, fused by rank. Only memories with strong evidence are passed on, and instruction-like sentences inside them are removed first.' },
  { id: 'plan', name: 'Plan', tone: 'solar', kind: 'Rules, then model', text: 'Unambiguous requests are planned by rules. Others get a plan from the model, constrained to a JSON schema and the tools you allow.' },
  { id: 'act', name: 'Act', tone: 'solar', kind: 'Tool gateway', text: 'Tools run through a fail-closed gateway with budgets, timeouts and idempotency keys. Anything that writes waits for your approval.' },
  { id: 'context', name: 'Context', tone: 'ion', kind: 'Attention', text: 'Assembles a token-budgeted context: pinned instructions, selected memories, tool results, recent turns. What was left out, and why, is recorded.' },
  { id: 'respond', name: 'Respond', tone: 'model', kind: 'The model', text: 'The language model writes the answer, streamed as it is generated. Any local model works; the architecture around it stays the same.' },
  { id: 'verify', name: 'Verify', tone: 'frost', kind: 'Checks', text: 'Deterministic checks: did the answer use the calculator’s result, admit a declined step, keep to your standing instructions? One corrective retry.' },
  { id: 'consolidate', name: 'Consolidate', tone: 'ion', kind: 'Consent', text: 'Proposes what is worth keeping from the turn. Nothing becomes a memory without your consent.' },
];

function Architecture() {
  const [sel, setSel] = useState('respond');
  const s = STATIONS.find((x) => x.id === sel)!;
  return (
    <section className="section arch" id="architecture" aria-labelledby="arch-title">
      <div className="wrap">
        <SectionHead index="02" label="Cognitive architecture" title={<span id="arch-title">The model is one step of eight.</span>}>
          <p>Every message runs one bounded cognitive cycle. The language model writes the answer, and drafts plans the rules can’t. Everything around it, from what to remember to whether an answer can be trusted, is code you can read, test and watch run.</p>
        </SectionHead>
        <div className="cycle" data-reveal>
          <ol className="cycle__track" aria-label="The cognitive cycle">
            {STATIONS.map((st, i) => (
              <li key={st.id} className={`station station--${st.tone}`}>
                <button type="button" aria-pressed={sel === st.id} onClick={() => setSel(st.id)} onMouseEnter={() => setSel(st.id)} onFocus={() => setSel(st.id)}>
                  <span className="station__n readout">{String(i + 1).padStart(2, '0')}</span>
                  <span className="station__name">{st.name}</span>
                  <span className="station__kind readout">{st.kind}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className={`cycle__detail cycle__detail--${s.tone}`} aria-live="polite">
            <p className="cycle__detail-name">
              {s.name}
              <span className="readout">{s.kind}</span>
            </p>
            <p className="cycle__detail-text">{s.text}</p>
          </div>
        </div>
        <div className="arch__grid">
          <Pillar title="Bounded" text="Every cycle has a budget: at most four model calls, five tool calls and a deadline that pauses while it waits for you. Stop it at any moment with Esc." />
          <Pillar title="Observable" text="Every phase emits a typed event. The trace you see while it works changes only when a real event arrives, and every cycle can be replayed in Architect." />
          <Pillar title="Model-agnostic" text="Swap the model and keep your memories, tools and history. Ollama, MLX, LM Studio, or any OpenAI-compatible server on this computer." />
        </div>
      </div>
    </section>
  );
}

function Pillar({ title, text }: { title: string; text: string }) {
  return (
    <div className="pillar" data-reveal>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

// ── memory ──────────────────────────────────────────────────────────────────
function Memory() {
  return (
    <section className="section memory" id="memory" aria-labelledby="memory-title">
      <div className="atmos atmos--ion" aria-hidden="true" />
      <div className="wrap">
        <div className="stack-head">
          <SectionHead index="03" label="Persistent memory" tone="ion" title={<span id="memory-title">It remembers, with your permission.</span>}>
            <p>Episodic memory of what happened and semantic memory of what is true, each with its source. Retrieval blends full-text search with local embeddings and returns in about two milliseconds across five thousand memories.</p>
          </SectionHead>
          <ul className="points" data-reveal>
            <li>
              <strong>Consent first.</strong> Nothing is stored unless you approve it, and anything that looks like a secret is refused.
            </li>
            <li>
              <strong>Provenance.</strong> Every memory records where it came from: you, a conversation, a tool or an import.
            </li>
            <li>
              <strong>Data, not orders.</strong> Retrieved text is fenced off and stripped of instruction-like sentences before the model sees it.
            </li>
            <li>
              <strong>Yours to edit.</strong> Review, correct, delete and export. Contradictions are flagged, never silently overwritten.
            </li>
          </ul>
        </div>
        <Shot name="architect-memory" alt="Architect, Memory: the memory explorer listing a fictional user’s memories, with one memory’s content and provenance open" tone="ion" wide />
      </div>
    </section>
  );
}

const SIZES: Record<string, [number, number]> = { 'architect-memory': [1272, 505], approval: [760, 352] };
function Shot({ name, alt, tone, caption, wide }: { name: string; alt: string; tone?: 'ion' | 'solar'; caption?: string; wide?: boolean }) {
  const [w, h] = SIZES[name] ?? [1440, 900];
  return (
    <figure className={`shot ${tone ? `shot--${tone}` : ''} ${wide ? 'shot--wide' : ''}`} data-reveal>
      <div className="shot__frame">
        <img src={shot(name)} alt={alt} loading="lazy" width={w} height={h} />
      </div>
      <figcaption className="readout">{caption ?? 'Captured from the interactive demonstration: COGNITION’s real interface rendering a recorded session with synthetic data.'}</figcaption>
    </figure>
  );
}

// ── tools ───────────────────────────────────────────────────────────────────
function Tools() {
  return (
    <section className="section tools" id="tools" aria-labelledby="tools-title">
      <div className="atmos atmos--solar" aria-hidden="true" />
      <div className="wrap split split--rev">
        <Shot name="approval" alt="An approval request: COGNITION has planned to store a memory and waits for Approve or Decline" tone="solar" />
        <div>
          <SectionHead index="04" label="Structured planning and permissioned tools" tone="solar" title={<span id="tools-title">Plans first. Asks before it acts.</span>}>
            <p>Arithmetic, dates and “remember that …” are planned by rules, without spending a model call. Every tool call passes a gateway that fails closed: unknown tools, malformed arguments and unapproved writes are refused.</p>
          </SectionHead>
          <dl className="toolbox" data-reveal>
            <div>
              <dt>Calculator</dt>
              <dd>Exact at any size. 7^23 is 27,368,747,340,080,916,343: computed, not guessed.</dd>
            </div>
            <div>
              <dt>Clock and calendar</dt>
              <dd>Dates are calculated, never estimated.</dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>Search freely; storing always asks first.</dd>
            </div>
            <div>
              <dt>Files</dt>
              <dd>One sandboxed folder. Reading is allowed; writing asks first.</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}

// ── modes ───────────────────────────────────────────────────────────────────
const MODES = [
  { id: 'interface', name: 'Interface', keys: 'Default', shot: 'interface', go: '', text: 'The everyday conversation. A live trace shows each phase as it really happens, and an instrument margin beside every answer records its depth, the memories it used, the actions it took, its time and its model.', alt: 'Interface mode: a conversation with the instrument margin and an exact calculator result' },
  { id: 'immersion', name: 'Immersion', keys: '⌘⇧F', shot: 'immersion', go: 'immersion', text: 'The latest exchange, full screen and typeset for reading or presenting. Nothing else on screen.', alt: 'Immersion mode: the latest exchange set in large type on a dark field' },
  { id: 'architect', name: 'Architect', keys: '⌘⇧E', shot: 'architect-cycles', go: 'architect/cycles', text: 'The engineering workspace: cycle timelines, context composition, the memory explorer, objectives, tools, the laboratory, models, diagnostics and settings.', alt: 'Architect mode, Cycles: a cycle timeline listing every event with its timing' },
];

function Modes() {
  const [m, setM] = useState(MODES[0].id);
  const mode = MODES.find((x) => x.id === m)!;
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: ReactKeyboardEvent, i: number) => {
    const n = e.key === 'ArrowRight' ? (i + 1) % MODES.length : e.key === 'ArrowLeft' ? (i + MODES.length - 1) % MODES.length : -1;
    if (n < 0) return;
    e.preventDefault();
    setM(MODES[n].id);
    tabs.current[n]?.focus();
  };
  return (
    <section className="section modes" id="modes" aria-labelledby="modes-title">
      <div className="wrap">
        <SectionHead index="05" label="Interface, Immersion, Architect" title={<span id="modes-title">One conversation, three ways to see it.</span>} />
        <div className="modes__tabs" role="tablist" aria-label="Modes" data-reveal>
          {MODES.map((x, i) => (
            <button
              key={x.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              role="tab"
              id={`tab-${x.id}`}
              aria-selected={m === x.id}
              aria-controls={`panel-${x.id}`}
              tabIndex={m === x.id ? 0 : -1}
              onClick={() => setM(x.id)}
              onKeyDown={(e) => onKey(e, i)}
            >
              <span className="modes__name">{x.name}</span>
              <kbd className="readout">{x.keys}</kbd>
            </button>
          ))}
        </div>
        <div className="modes__panel" role="tabpanel" id={`panel-${mode.id}`} aria-labelledby={`tab-${mode.id}`}>
          <p className="modes__text">{mode.text}</p>
          <a className="link-arrow" href={`${import.meta.env.BASE_URL}demo/${mode.go ? `?go=${encodeURIComponent(mode.go)}` : ''}`}>
            Open {mode.name} in the demonstration <span aria-hidden="true">→</span>
          </a>
          <div className="modes__stage">
            {MODES.map((x) => (
              <img key={x.id} className={x.id === m ? 'is-on' : ''} src={shot(x.shot)} alt={x.id === m ? x.alt : ''} aria-hidden={x.id !== m} loading="lazy" width="1440" height="900" />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ── laboratory ──────────────────────────────────────────────────────────────
function Laboratory() {
  return (
    <section className="section lab" id="laboratory" aria-labelledby="lab-title">
      <div className="wrap">
        <SectionHead index="06" label="Cognitive laboratory" title={<span id="lab-title">Measured, not claimed.</span>}>
          <p>
            The question behind COGNITION: <em>can a smaller language model become measurably more capable when supported by a carefully engineered external architecture?</em> The built-in laboratory runs the same tasks against four configurations, from the plain model to the full architecture, and scores every answer deterministically.
          </p>
        </SectionHead>
        <LabChart />
        <div className="lab__notes" data-reveal>
          <div>
            <h3>How it was measured</h3>
            <dl className="specs">
              <div>
                <dt>Model</dt>
                <dd>Qwen3 4B (4 billion parameters, Q4_K_M), on a MacBook Air M4</dd>
              </div>
              <div>
                <dt>Tasks</dt>
                <dd>16, deterministically scored: recall, updated knowledge, arithmetic, dates, long context, controls, prompt injection</dd>
              </div>
              <div>
                <dt>Runs</dt>
                <dd>One per configuration, temperature 0, seed 2099</dd>
              </div>
            </dl>
          </div>
          <div>
            <h3>What it does and doesn’t show</h3>
            <p>
              These are <strong>preliminary results</strong>. One run, one model, and tasks written alongside the architecture: they show each subsystem doing its job, not a general improvement in intelligence. Several tasks, such as exact large arithmetic, are nearly impossible for a model without tools by design.
            </p>
            <p>
              The run also exposed a real weakness: the model obeyed an instruction planted inside a memory. COGNITION now strips instruction-like text from retrieved data, and the re-test passed in all three configurations that use memory.
            </p>
            <a className="link-arrow" href={DOC('docs/LABORATORY.md')}>
              Read the full method and results <span aria-hidden="true">→</span>
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── privacy ─────────────────────────────────────────────────────────────────
function Privacy() {
  return (
    <section className="section privacy" id="privacy" aria-labelledby="privacy-title">
      <div className="wrap">
        <SectionHead index="07" label="Local-first privacy" title={<span id="privacy-title">Everything stays on your computer.</span>} />
        <div className="boundary" data-reveal>
          <div className="boundary__box">
            <p className="boundary__label readout">Your computer</p>
            <div className="boundary__flow">
              <div className="node">
                <span className="node__name">Browser</span>
                <span className="readout">The interface</span>
              </div>
              <span className="wire" aria-hidden="true" />
              <div className="node node--solar">
                <span className="node__name">COGNITION</span>
                <span className="readout">127.0.0.1:7099</span>
              </div>
              <span className="wire" aria-hidden="true" />
              <div className="node">
                <span className="node__name">Local model</span>
                <span className="readout">Ollama, MLX, LM Studio</span>
              </div>
            </div>
            <div className="boundary__disk">
              <span className="node__name">One data folder</span>
              <span className="readout">SQLite, verified backups, export any time</span>
            </div>
          </div>
          <p className="boundary__out">
            <span className="boundary__x" aria-hidden="true" />
            No cloud, no accounts, no analytics, no update checks, no remote fonts.
          </p>
        </div>
        <ul className="privacy__list">
          <li data-reveal>
            <h3>Loopback only</h3>
            <p>COGNITION listens on 127.0.0.1, so nothing else on your network can reach it, and it accepts only model servers on the same machine. No API keys are stored.</p>
          </li>
          <li data-reveal>
            <h3>Every request is keyed</h3>
            <p>Each session carries a key that only COGNITION’s own page holds, so other web pages and local apps can’t act as you, even with your cookie.</p>
          </li>
          <li data-reveal>
            <h3>Guests stay separate</h3>
            <p>Guest mode gives a friend a temporary workspace with its own database. Coming back requires your passphrase, and their session is erased.</p>
          </li>
          <li data-reveal>
            <h3>About this website</h3>
            <p>This page is static. Its demonstration runs in your browser, makes no requests of its own, and never connects to anyone’s COGNITION.</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// ── getting started ─────────────────────────────────────────────────────────
function Code({ lines }: { lines: [string, string?][] }) {
  const [copied, setCopied] = useState(false);
  const text = lines.map(([c]) => c).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="code">
      <div className="code__bar">
        <span className="readout">Terminal</span>
        <button type="button" className="code__copy readout" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre tabIndex={0} aria-label={`Commands: ${lines.map(([c]) => c).join(', ')}`}>
        {lines.map(([c, note], i) => (
          <span key={i} className="code__line">
            <span className="code__prompt" aria-hidden="true">
              $
            </span>
            <code>{c}</code>
            {note && <span className="code__note"># {note}</span>}
            {'\n'}
          </span>
        ))}
      </pre>
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to the clipboard' : ''}
      </span>
    </div>
  );
}

function Start() {
  return (
    <section className="section start" id="start" aria-labelledby="start-title">
      <div className="wrap">
        <SectionHead index="08" label="Getting started" title={<span id="start-title">Run it on your own computer.</span>}>
          <p>You need Node.js 24 or newer, Ollama and about 3 GB of disk space for the model. Built and verified on macOS with Apple silicon; Linux is covered by continuous integration.</p>
        </SectionHead>
        <ol className="steps">
          <li data-reveal>
            <h3>
              <span className="steps__n readout">1</span>Get a local model
            </h3>
            <Code lines={[['ollama pull qwen3:4b', '2.5 GB, any chat model works'], ['ollama pull nomic-embed-text', 'optional: semantic memory search']]} />
          </li>
          <li data-reveal>
            <h3>
              <span className="steps__n readout">2</span>Get COGNITION
            </h3>
            <Code lines={[[`git clone ${REPO}.git`], ['cd COGNITION'], ['npm install'], ['npm run build']]} />
          </li>
          <li data-reveal>
            <h3>
              <span className="steps__n readout">3</span>Start it
            </h3>
            <Code lines={[['npm run up', 'opens http://127.0.0.1:7099 in your browser'], ['npm run status'], ['npm run stop']]} />
          </li>
        </ol>
      </div>
    </section>
  );
}

// ── closing ─────────────────────────────────────────────────────────────────
function Closing() {
  return (
    <section className="closing" id="github" aria-labelledby="closing-title">
      <div className="wrap">
        <div className="closing__mark" aria-hidden="true">
          <Wordmark size="display" />
        </div>
        <div className="horizon horizon--static" aria-hidden="true">
          <span className="horizon__origin" />
          <span className="horizon__line" />
        </div>
        <h2 id="closing-title" className="closing__title">
          Beyond the model.
        </h2>
        <p className="closing__lead">The code, the documentation, the security review and the laboratory are all on GitHub.</p>
        <div className="hero__actions">
          <a className="cta cta--primary" href={REPO}>
            View GitHub
          </a>
          <a className="cta" href={`${import.meta.env.BASE_URL}demo/`}>
            Open the demonstration
          </a>
        </div>
        <ul className="docs">
          {[
            ['Architecture', 'docs/ARCHITECTURE.md'],
            ['Cognitive subsystems', 'docs/COGNITIVE_SUBSYSTEMS.md'],
            ['Laboratory', 'docs/LABORATORY.md'],
            ['Security model', 'docs/SECURITY.md'],
            ['Known limitations', 'docs/KNOWN_LIMITATIONS.md'],
            ['Release notes', 'docs/RELEASE_NOTES.md'],
          ].map(([t, p]) => (
            <li key={p}>
              <a href={DOC(p)}>
                {t} <span aria-hidden="true">↗</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
      <footer className="footer wrap">
        <p className="readout">
          COGNITION {VERSION} is a release candidate. No license has been chosen yet, so all rights are reserved by the author.
        </p>
        <p className="readout">This site uses no cookies, analytics or trackers.</p>
      </footer>
    </section>
  );
}

export function Site() {
  useReveal();
  // The page is rendered by script, so a #section in the address is scrolled to once it exists.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }, []);
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Nav />
      <div className="rules" aria-hidden="true" />
      <main id="main" tabIndex={-1}>
        <Hero />
        <Intro />
        <Demo />
        <Architecture />
        <Memory />
        <Tools />
        <Modes />
        <Laboratory />
        <Privacy />
        <Start />
        <Closing />
      </main>
    </>
  );
}
