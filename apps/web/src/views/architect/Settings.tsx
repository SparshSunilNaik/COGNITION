import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Settings as SettingsT, Subsystems } from '@cognition/contracts';
import { patch, post } from '../../lib/api';
import { useStore } from '../../lib/store';
import { useApi, Section, Explain, ErrorNote, Switch, Notice, errorText, errorPaths, useBusy } from './kit';

type Saved = (s: SettingsT) => void;
const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Save button, discard and unsaved-state readout shared by every section. */
function SaveBar({ label, dirty, busy, invalid, onDiscard }: { label: string; dirty: boolean; busy: boolean; invalid?: boolean; onDiscard: () => void }) {
  return (
    <div className="section-save">
      <button type="submit" className="btn btn--primary btn--small" disabled={!dirty || busy || invalid}>
        {busy ? 'Saving…' : label}
      </button>
      {dirty ? (
        <>
          <button type="button" className="btn btn--quiet btn--small" onClick={onDiscard} disabled={busy}>
            Discard changes
          </button>
          <span className="readout">{invalid ? 'Fix the highlighted fields to save' : 'Unsaved changes'}</span>
        </>
      ) : (
        <span className="readout">No unsaved changes</span>
      )}
    </div>
  );
}

/** Patches one top-level settings key and reports the outcome. */
function useSave(onSaved: Saved) {
  const { busy, run } = useBusy();
  const [error, setError] = useState<{ text: string; paths: string[] } | null>(null);
  const save = (body: Partial<SettingsT>, done: string) =>
    run(
      'save',
      async () => {
        const r = await patch<{ settings: SettingsT }>('/api/settings', body);
        setError(null);
        onSaved(r.settings);
        toast('success', done);
      },
      (err) => setError({ text: errorText(err), paths: errorPaths(err) }),
    );
  return { busy: busy === 'save', error, setError, save };
}

function SettingRow({ id, label, desc, off, control }: { id: string; label: string; desc: ReactNode; off?: ReactNode; control: ReactNode }) {
  return (
    <div className="setting">
      <span className="setting__label" id={`${id}-label`}>
        {label}
      </span>
      <p className="setting__desc" id={`${id}-desc`}>
        {desc}
      </p>
      {off && <p className="setting__off">{off}</p>}
      <div className="setting__control">{control}</div>
    </div>
  );
}

// ───────────────────────────── subsystems ─────────────────────────────

const SUBSYSTEMS: { key: keyof Subsystems; label: string; desc: string; off: string }[] = [
  { key: 'memory', label: 'Memory', desc: 'Recalls relevant memories for each message and lets plans search them.', off: 'When off, answers use only the current conversation; nothing is recalled.' },
  { key: 'planning', label: 'Planning', desc: 'Writes an explicit step-by-step plan when a request needs tools or several steps.', off: 'When off, every request is answered in a single pass and no tools run.' },
  { key: 'tools', label: 'Tools', desc: 'Lets plans call tools, such as the calculator, clock and files, through the permissioned gateway.', off: 'When off, exact arithmetic and today’s date depend on the model alone.' },
  { key: 'reflection', label: 'Reflection', desc: 'Checks each answer against tool results, standing instructions and the memories it used, and rewrites it once if a check fails.', off: 'When off, answers are sent without being checked.' },
  { key: 'consolidation', label: 'Consolidation', desc: 'Turns what you tell COGNITION into memories, following the consolidation mode below.', off: 'When off, nothing new is learned from conversations. Memories you add yourself still work.' },
  { key: 'compression', label: 'Compression', desc: 'Summarises older messages in the background so long conversations keep their thread. Needs attention.', off: 'When off, older messages drop out once the context is full.' },
  { key: 'attention', label: 'Attention', desc: 'Pins standing instructions, such as “always answer briefly”, so they are never dropped, and chooses which earlier messages to include.', off: 'When off, only the most recent messages fit, standing instructions can be forgotten, and compression has no effect.' },
];

function SubsystemsSection({ settings, onSaved }: { settings: SettingsT; onSaved: Saved }) {
  const [draft, setDraft] = useState(settings.subsystems);
  const { busy, error, setError, save } = useSave(onSaved);
  useEffect(() => setDraft(settings.subsystems), [settings.subsystems]);
  const dirty = !same(draft, settings.subsystems);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save({ subsystems: draft }, 'Cognitive subsystems saved');
  };
  return (
    <Section title="Cognitive subsystems" description="Each part of the architecture can be switched off, for comparison or to save time." id="set-subsystems">
      <form onSubmit={submit} aria-labelledby="set-subsystems">
        {SUBSYSTEMS.map((s) => (
          <SettingRow
            key={s.key}
            id={`sub-${s.key}`}
            label={s.label}
            desc={s.desc}
            off={s.off}
            control={<Switch checked={draft[s.key]} labelledBy={`sub-${s.key}-label`} describedBy={`sub-${s.key}-desc`} onChange={(v) => setDraft({ ...draft, [s.key]: v })} />}
          />
        ))}
        {draft.planning !== draft.tools && <Notice tone="caution" title="Planning and tools work together">With only one of them on, requests are answered without a plan and no tool runs.</Notice>}
        {draft.compression && !draft.attention && <Notice tone="caution" title="Compression needs attention">With attention off, conversation summaries aren’t used.</Notice>}
        {error && <ErrorNote error={error.text} />}
        <SaveBar
          label="Save subsystems"
          dirty={dirty}
          busy={busy}
          onDiscard={() => {
            setDraft(settings.subsystems);
            setError(null);
          }}
        />
      </form>
    </Section>
  );
}

// ───────────────────────────── consolidation ─────────────────────────────

const MODES: { id: SettingsT['consolidationMode']; label: string; desc: string }[] = [
  { id: 'review', label: 'Review everything', desc: 'New memories from conversations wait in Memory until you approve them, including when you say “remember that…”.' },
  { id: 'explicit-auto', label: 'Trust explicit requests', desc: 'When you say “remember that…”, it is stored and used straight away. Facts mentioned in passing still wait for your review.' },
  { id: 'off', label: 'Off', desc: 'Nothing from conversations is stored. Memories you add in Memory, or approve through the Remember tool, still are.' },
];

function ConsolidationSection({ settings, onSaved }: { settings: SettingsT; onSaved: Saved }) {
  const [mode, setMode] = useState(settings.consolidationMode);
  const { busy, error, setError, save } = useSave(onSaved);
  useEffect(() => setMode(settings.consolidationMode), [settings.consolidationMode]);
  return (
    <Section title="Memory consolidation" description="How statements in conversations become memories. Secrets are never stored, and sensitive details are skipped." id="set-consolidation">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({ consolidationMode: mode }, 'Consolidation mode saved');
        }}
      >
        <fieldset className="plain-fieldset">
          <legend className="visually-hidden">Consolidation mode</legend>
          {MODES.map((m) => (
            <label key={m.id} className="option">
              <input type="radio" name="consolidation" value={m.id} checked={mode === m.id} onChange={() => setMode(m.id)} aria-describedby={`mode-${m.id}-desc`} />
              <span className="option__label">{m.label}</span>
              <span className="option__desc" id={`mode-${m.id}-desc`}>
                {m.desc}
              </span>
            </label>
          ))}
        </fieldset>
        {!settings.subsystems.consolidation && <Notice title="Consolidation is switched off">The mode applies once the consolidation subsystem above is on.</Notice>}
        {error && <ErrorNote error={error.text} />}
        <SaveBar
          label="Save mode"
          dirty={mode !== settings.consolidationMode}
          busy={busy}
          onDiscard={() => {
            setMode(settings.consolidationMode);
            setError(null);
          }}
        />
      </form>
    </Section>
  );
}

// ───────────────────────────── budgets ─────────────────────────────

const BUDGET_FIELDS: { key: keyof SettingsT['budget']; label: string; hint: string; min: number; max: number; unit?: string; seconds?: boolean }[] = [
  { key: 'maxModelCalls', label: 'Model calls per response', hint: 'Planning, answering and a corrective retry each use one. 1 to 20.', min: 1, max: 20, unit: 'calls' },
  { key: 'maxToolCalls', label: 'Tool calls per response', hint: '0 to 20. 0 means plans can’t run tools.', min: 0, max: 20, unit: 'calls' },
  { key: 'maxPlanSteps', label: 'Steps per plan', hint: 'Longer plans are rejected. 1 to 8.', min: 1, max: 8, unit: 'steps' },
  { key: 'maxOutputTokens', label: 'Longest answer', hint: '64 to 8,192 tokens. Thinking models also spend these on reasoning.', min: 64, max: 8192, unit: 'tokens' },
  { key: 'deadlineMs', label: 'Time limit per response', hint: '5 to 900 seconds. The response stops when it is reached.', min: 5, max: 900, unit: 'seconds', seconds: true },
  { key: 'approvalTimeoutMs', label: 'Approval wait', hint: 'How long a tool waits for your approval before the request expires. 5 to 900 seconds.', min: 5, max: 900, unit: 'seconds', seconds: true },
];

function BudgetSection({ settings, onSaved }: { settings: SettingsT; onSaved: Saved }) {
  const toDraft = (b: SettingsT['budget']) => Object.fromEntries(BUDGET_FIELDS.map((f) => [f.key, String(f.seconds ? b[f.key] / 1000 : b[f.key])])) as Record<keyof SettingsT['budget'], string>;
  const [draft, setDraft] = useState(() => toDraft(settings.budget));
  const { busy, error, setError, save } = useSave(onSaved);
  useEffect(() => setDraft(toDraft(settings.budget)), [settings.budget]);
  const invalidKeys = BUDGET_FIELDS.filter((f) => {
    const n = Number(draft[f.key]);
    return draft[f.key].trim() === '' || !Number.isInteger(n) || n < f.min || n > f.max;
  }).map((f) => f.key);
  const next = Object.fromEntries(BUDGET_FIELDS.map((f) => [f.key, f.seconds ? Number(draft[f.key]) * 1000 : Number(draft[f.key])])) as SettingsT['budget'];
  const dirty = !same(draft, toDraft(settings.budget));
  return (
    <Section title="Budgets" description="Hard limits for a single response, so no request can run away with time or compute." id="set-budgets">
      <form
        className="arch-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (invalidKeys.length) return;
          void save({ budget: next }, 'Budgets saved');
        }}
      >
        <div className="arch-form__row budget-grid">
          {BUDGET_FIELDS.map((f) => {
            const bad = invalidKeys.includes(f.key) || !!error?.paths.includes(`budget.${f.key}`);
            return (
              <div key={f.key} className="field">
                <label htmlFor={`b-${f.key}`}>{f.label}</label>
                <div className="unit-input">
                  <input id={`b-${f.key}`} className="input" type="number" inputMode="numeric" min={f.min} max={f.max} step={1} value={draft[f.key]} aria-invalid={bad} aria-describedby={`b-${f.key}-hint`} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
                  {f.unit && <span className="readout">{f.unit}</span>}
                </div>
                <p id={`b-${f.key}-hint`} className={bad ? 'field-error' : 'field-hint'}>
                  {bad ? `Enter a whole number from ${f.min.toLocaleString()} to ${f.max.toLocaleString()}.` : f.hint}
                </p>
              </div>
            );
          })}
        </div>
        {error && <ErrorNote error={error.text} />}
        <SaveBar
          label="Save budgets"
          dirty={dirty}
          busy={busy}
          invalid={invalidKeys.length > 0}
          onDiscard={() => {
            setDraft(toDraft(settings.budget));
            setError(null);
          }}
        />
      </form>
    </Section>
  );
}

// ───────────────────────────── voice ─────────────────────────────

function VoiceSection({ settings, onSaved }: { settings: SettingsT; onSaved: Saved }) {
  const [stt, setStt] = useState(settings.voice.sttEndpoint);
  const [tts, setTts] = useState(settings.voice.ttsEnabled);
  const { busy, error, setError, save } = useSave(onSaved);
  useEffect(() => {
    setStt(settings.voice.sttEndpoint);
    setTts(settings.voice.ttsEnabled);
  }, [settings.voice]);
  const dirty = stt.trim() !== settings.voice.sttEndpoint || tts !== settings.voice.ttsEnabled;
  const urlBad = !!error && error.text.includes('local');
  return (
    <Section title="Voice" description="Speak to COGNITION and hear answers read aloud, entirely on this computer." id="set-voice">
      <form
        className="arch-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save({ voice: { sttEndpoint: stt.trim(), ttsEnabled: tts } }, 'Voice settings saved');
        }}
      >
        <div className="field">
          <label htmlFor="v-stt">Speech-to-text server</label>
          <input id="v-stt" className="input mono-input" value={stt} placeholder="For example http://127.0.0.1:8178" aria-invalid={urlBad} aria-describedby="v-stt-hint" onChange={(e) => setStt(e.target.value)} />
          <p id="v-stt-hint" className="field-hint">
            A whisper.cpp server you run yourself. Audio goes from this browser to COGNITION to that server and never leaves the machine. No speech model is bundled: download a ggml model, start <code>whisper-server -m &lt;model.bin&gt; --port 8178</code>, then enter its address. Leave empty to turn voice input off.
          </p>
        </div>
        <SettingRow id="v-tts" label="Read answers aloud" desc="Uses your system’s built-in voices, on device. Turn it on per answer from the conversation." control={<Switch checked={tts} labelledBy="v-tts-label" describedBy="v-tts-desc" onChange={setTts} />} />
        {error && <ErrorNote error={urlBad ? `${error.text}. Use an address on this computer, such as http://127.0.0.1:8178.` : error.text} />}
        <SaveBar
          label="Save voice settings"
          dirty={dirty}
          busy={busy}
          onDiscard={() => {
            setStt(settings.voice.sttEndpoint);
            setTts(settings.voice.ttsEnabled);
            setError(null);
          }}
        />
      </form>
    </Section>
  );
}

// ───────────────────────────── universal brain ─────────────────────────────

function BrainSection({ settings, onSaved }: { settings: SettingsT; onSaved: Saved }) {
  const ub = settings.universalBrain;
  const [enabled, setEnabled] = useState(ub.enabled);
  const [command, setCommand] = useState(ub.command);
  const [args, setArgs] = useState(ub.args.join('\n'));
  const { busy, error, setError, save } = useSave(onSaved);
  useEffect(() => {
    setEnabled(ub.enabled);
    setCommand(ub.command);
    setArgs(ub.args.join('\n'));
  }, [ub]);
  const argList = args
    .split('\n')
    .map((a) => a.trim())
    .filter(Boolean);
  const dirty = enabled !== ub.enabled || command.trim() !== ub.command || !same(argList, ub.args);
  const tooMany = argList.length > 20;
  const tooLong = argList.some((a) => a.length > 500) || command.length > 500;
  const missingCommand = enabled && !command.trim();
  return (
    <Section title="Universal Brain" description="Optional, read-only search of your Universal Brain knowledge base." id="set-brain">
      <Explain
        what="When a plan needs it, COGNITION starts Universal Brain as a separate MCP process with the command below and calls only its search tool. Results enter context as untrusted data."
        limits="Read-only: COGNITION never writes to it. Owner-only: guests and laboratory runs can’t use it. It runs with your user’s permissions, so only enter a command you trust."
      />
      <form
        className="arch-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (tooMany || tooLong || missingCommand) return;
          void save({ universalBrain: { enabled, command: command.trim(), args: argList } }, 'Universal Brain settings saved');
        }}
      >
        <SettingRow id="ub-on" label="Use Universal Brain" desc="Adds the Universal Brain search tool to plans." control={<Switch checked={enabled} labelledBy="ub-on-label" describedBy="ub-on-desc" onChange={setEnabled} />} />
        <div className="field">
          <label htmlFor="ub-cmd">Command</label>
          <input id="ub-cmd" className="input mono-input" value={command} placeholder="node" aria-invalid={missingCommand || command.length > 500} aria-describedby="ub-cmd-hint" onChange={(e) => setCommand(e.target.value)} />
          <p id="ub-cmd-hint" className={missingCommand ? 'field-error' : 'field-hint'}>
            {missingCommand ? 'Enter the command that starts the MCP server, or turn the integration off.' : 'The program that starts the MCP server, for example node or an absolute path.'}
          </p>
        </div>
        <div className="field">
          <label htmlFor="ub-args">Arguments</label>
          <textarea id="ub-args" className="textarea mono-input" rows={3} value={args} aria-invalid={tooMany || tooLong} aria-describedby="ub-args-hint" onChange={(e) => setArgs(e.target.value)} />
          <p id="ub-args-hint" className={tooMany || tooLong ? 'field-error' : 'field-hint'}>
            {tooMany ? 'Use at most 20 arguments.' : tooLong ? 'Each argument can be at most 500 characters.' : 'One per line, passed exactly as written.'}
          </p>
        </div>
        {error && <ErrorNote error={error.text} />}
        <SaveBar
          label="Save Universal Brain settings"
          dirty={dirty}
          busy={busy}
          invalid={tooMany || tooLong || missingCommand}
          onDiscard={() => {
            setEnabled(ub.enabled);
            setCommand(ub.command);
            setArgs(ub.args.join('\n'));
            setError(null);
          }}
        />
        <p className="readout">
          Test the connection on the <a href="#/architect/system">System</a> tab after saving.
        </p>
      </form>
    </Section>
  );
}

// ───────────────────────────── interface ─────────────────────────────

function InterfaceSection() {
  const lowPower = useStore((s) => s.lowPower);
  const reducedMotion = useStore((s) => s.reducedMotion);
  const setLowPower = useStore((s) => s.setLowPower);
  const setReducedMotion = useStore((s) => s.setReducedMotion);
  return (
    <Section title="Interface" description="How COGNITION looks on this device. These apply immediately and are remembered in this browser only." id="set-interface">
      <SettingRow id="ui-power" label="Low power" desc="A flat background with no blur or ambient light. Saves battery and helps on slower machines." control={<Switch checked={lowPower} labelledBy="ui-power-label" describedBy="ui-power-desc" onChange={setLowPower} />} />
      <SettingRow id="ui-motion" label="Reduce motion" desc="Turns off animations and transitions. Your system’s reduced-motion setting is always respected as well." control={<Switch checked={reducedMotion} labelledBy="ui-motion-label" describedBy="ui-motion-desc" onChange={setReducedMotion} />} />
    </Section>
  );
}

// ───────────────────────────── passphrase ─────────────────────────────

function PassphraseSection({ isSet, onChanged }: { isSet: boolean; onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const shortErr = touched && next.length < 8 ? 'Use at least 8 characters.' : null;
  const matchErr = touched && confirm !== next ? 'The two passphrases don’t match.' : null;
  const currentErr = touched && isSet && !current ? 'Enter your current passphrase.' : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (next.length < 8 || confirm !== next || (isSet && !current)) return;
    void run(
      'save',
      async () => {
        await post('/api/auth/passphrase', isSet ? { current, passphrase: next } : { passphrase: next });
        toast('success', isSet ? 'Passphrase changed' : 'Passphrase set');
        setCurrent('');
        setNext('');
        setConfirm('');
        setTouched(false);
        setError(null);
        onChanged();
      },
      (err) => setError(errorText(err)),
    );
  };
  return (
    <Section title="Guest passphrase" description="Lets someone else use COGNITION without seeing your workspace." id="set-passphrase">
      <p className="arch-note">
        A guest gets a separate, empty space. To return to your own workspace afterwards, enter this passphrase. It is stored only as a hash. {isSet ? 'A passphrase is set.' : 'No passphrase is set yet; you’ll be asked for one the first time you start guest mode.'}
      </p>
      <form className="arch-form passphrase-form" onSubmit={submit} noValidate aria-label={isSet ? 'Change passphrase' : 'Set passphrase'}>
        {isSet && (
          <div className="field">
            <label htmlFor="pp-cur">Current passphrase</label>
            <input id="pp-cur" className="input" type="password" autoComplete="current-password" value={current} aria-invalid={!!currentErr} aria-describedby={currentErr ? 'pp-cur-err' : undefined} onChange={(e) => setCurrent(e.target.value)} />
            {currentErr && (
              <p id="pp-cur-err" className="field-error">
                {currentErr}
              </p>
            )}
          </div>
        )}
        <div className="arch-form__row">
          <div className="field">
            <label htmlFor="pp-new">{isSet ? 'New passphrase' : 'Passphrase'}</label>
            <input id="pp-new" className="input" type="password" autoComplete="new-password" value={next} maxLength={200} aria-invalid={!!shortErr} aria-describedby="pp-new-hint" onChange={(e) => setNext(e.target.value)} />
            <p id="pp-new-hint" className={shortErr ? 'field-error' : 'field-hint'}>
              {shortErr ?? 'At least 8 characters. A short sentence is easy to remember and hard to guess.'}
            </p>
          </div>
          <div className="field">
            <label htmlFor="pp-confirm">Repeat passphrase</label>
            <input id="pp-confirm" className="input" type="password" autoComplete="new-password" value={confirm} maxLength={200} aria-invalid={!!matchErr} aria-describedby={matchErr ? 'pp-confirm-err' : undefined} onChange={(e) => setConfirm(e.target.value)} />
            {matchErr && (
              <p id="pp-confirm-err" className="field-error">
                {matchErr}
              </p>
            )}
          </div>
        </div>
        {error && <ErrorNote error={error} />}
        <div className="arch-form__actions">
          <button type="submit" className="btn btn--primary btn--small" disabled={busy === 'save'}>
            {busy === 'save' ? 'Saving…' : isSet ? 'Change passphrase' : 'Set passphrase'}
          </button>
        </div>
      </form>
    </Section>
  );
}

// ───────────────────────────── page ─────────────────────────────

const TOC = [
  ['set-subsystems', 'Subsystems'],
  ['set-consolidation', 'Consolidation'],
  ['set-budgets', 'Budgets'],
  ['set-voice', 'Voice'],
  ['set-brain', 'Universal Brain'],
  ['set-interface', 'Interface'],
  ['set-passphrase', 'Guest passphrase'],
] as const;

export default function Settings() {
  const { data, error, loading, reload, setData } = useApi<{ settings: SettingsT; passphraseSet: boolean }>('/api/settings');
  const onSaved = (s: SettingsT) => setData((d) => (d ? { ...d, settings: s } : d));
  return (
    <div className="settings-page">
      <Section title="Settings" description="How COGNITION thinks, what it may do, and how it looks on this device.">
        <Explain
          what="Owner settings for the cognitive subsystems, memory consolidation, budgets, voice and integrations. Each section saves on its own, and only that section is sent."
          limits="Changes apply from the next message; a response already running keeps the settings it started with. Models and provider endpoints are on the Models tab."
        />
      <nav className="toc" aria-label="Settings sections">
        {TOC.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="btn btn--quiet btn--small"
            onClick={() => {
              const el = document.getElementById(id);
              el?.scrollIntoView({ block: 'start', behavior: useStore.getState().reducedMotion ? 'auto' : 'smooth' });
              el?.closest('section')?.querySelector<HTMLElement>('button, input, select, textarea')?.focus({ preventScroll: true });
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      </Section>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <p className="readout">Loading settings…</p>}
      {data && (
        <>
          <SubsystemsSection settings={data.settings} onSaved={onSaved} />
          <ConsolidationSection settings={data.settings} onSaved={onSaved} />
          <BudgetSection settings={data.settings} onSaved={onSaved} />
          <VoiceSection settings={data.settings} onSaved={onSaved} />
          <BrainSection settings={data.settings} onSaved={onSaved} />
        </>
      )}
      <InterfaceSection />
      {data && <PassphraseSection isSet={data.passphraseSet} onChanged={() => void reload()} />}
    </div>
  );
}
