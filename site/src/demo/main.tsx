/**
 * Entry point of the public interactive demonstration: COGNITION's real web client (apps/web),
 * unmodified, running against the in-page simulated backend. See backend.ts.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/archivo/wdth-italic.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import '../../../apps/web/src/styles/tokens.css';
import '../../../apps/web/src/styles/base.css';
import '../../../apps/web/src/styles/shell.css';
import '../../../apps/web/src/styles/conversation.css';
import '../../../apps/web/src/styles/composer.css';
import '../../../apps/web/src/styles/markdown.css';
import '../../../apps/web/src/styles/overlays.css';
import '../../../apps/web/src/styles/immersion.css';
import '../../../apps/web/src/styles/architect.css';
import './demo.css';
import { installDemoBackend } from './backend.ts';
import { App } from '../../../apps/web/src/App';
import { useStore } from '../../../apps/web/src/lib/store';

installDemoBackend();

const params = new URLSearchParams(location.search);
const embedded = params.get('embed') === '1' || window.self !== window.top;
const siteUrl = new URL('../', location.href).href;

// The demonstration label is part of the page, outside the application, and always visible.
const bar = document.createElement('div');
bar.className = 'demo-bar';
bar.setAttribute('role', 'note');
const el = (tag: string, cls: string, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const textWrap = el('span', 'demo-bar__text');
textWrap.append(
  el('span', 'demo-bar__long', 'Runs entirely in your browser. Answers are recordings of a real local run or scripted — no AI runs here, and nothing you type leaves this page.'),
  el('span', 'demo-bar__short', 'Recorded and scripted answers. No AI runs here.'),
);
const link = el('a', 'demo-bar__link', embedded ? 'Open full screen ↗' : 'Back to the COGNITION site') as HTMLAnchorElement;
link.href = embedded ? new URL('./', location.href).href : siteUrl;
if (embedded) {
  link.target = '_blank';
  link.rel = 'noopener';
}
bar.append(el('span', 'demo-bar__tag', 'Interactive demonstration'), textWrap, link);
document.body.prepend(bar);
document.body.classList.toggle('demo--embedded', embedded);

// Embedded in the showcase, the demonstration must not take keyboard focus (and scroll the page to
// itself) until the visitor actually uses it: by clicking or typing in it, or by picking a scenario.
let focusAllowed = !embedded;
const allowFocus = () => {
  focusAllowed = true;
};
if (embedded) {
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (focusAllowed) focus.call(this, { ...options, preventScroll: true });
  };
  window.addEventListener('pointerdown', allowFocus, { capture: true, once: true });
  window.addEventListener('keydown', allowFocus, { capture: true, once: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/** Waits until the client has signed in to the simulated backend and loaded its models. */
function ready(): Promise<void> {
  return new Promise((resolve) => {
    const ok = () => !!useStore.getState().session && useStore.getState().modelsLoaded;
    if (ok()) return resolve();
    const off = useStore.subscribe(() => {
      if (ok()) {
        off();
        resolve();
      }
    });
  });
}

async function ask(text: string) {
  await ready();
  const st = useStore.getState();
  st.setOverlay(null);
  if (location.hash !== '#/' && location.hash !== '') location.hash = '#/';
  st.newConversation();
  await new Promise((r) => setTimeout(r, 30));
  await useStore.getState().send(text, []);
}

async function go(where: string) {
  await ready();
  const st = useStore.getState();
  st.setOverlay(null);
  if (where === 'immersion') {
    const id = st.activeId ?? st.conversations[0]?.id;
    location.hash = id ? `#/immersion/${id}` : '#/immersion';
  } else if (where.startsWith('architect')) location.hash = `#/${where}`;
  else location.hash = '#/';
}

// The showcase page drives scenarios through postMessage (same origin only).
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.source !== window.parent) return;
  const d = e.data as { source?: string; action?: string; text?: string; where?: string };
  if (d?.source !== 'cognition-site') return;
  allowFocus();
  if (d.action === 'ask' && typeof d.text === 'string') void ask(d.text.slice(0, 500));
  if (d.action === 'go' && typeof d.where === 'string') void go(d.where);
});

// Tell the showcase page (if embedded) that scenarios can be sent.
if (embedded && window.parent !== window) void ready().then(() => window.parent.postMessage({ source: 'cognition-demo', type: 'ready' }, location.origin));

// Deep links from the showcase on small screens: /demo/?ask=… or /demo/?go=architect/memory
const askParam = params.get('ask');
const goParam = params.get('go');
if (askParam || goParam) {
  history.replaceState(null, '', `${location.pathname}${embedded ? '?embed=1' : ''}${location.hash}`);
  if (askParam) void ask(askParam.slice(0, 500));
  else if (goParam) void go(goParam);
}
