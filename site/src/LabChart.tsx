import { useState } from 'react';
import lab from './demo/lab.json';

/**
 * The laboratory result, drawn from the exported run itself (site/src/demo/lab.json), not retyped.
 * Two measures of different scale → two small multiples on their own axes, never a dual axis.
 */
type Summary = { config: 'A' | 'B' | 'C' | 'D'; label: string; n: number; successRate: number; meanLatencyMs: number; medianLatencyMs: number; byCategory: Record<string, { n: number; success: number }> };

const RUN_ID = 'lab_0mxxvih7jcd22597f62ff';
const run = (lab as unknown as { details: Record<string, { summary: Summary[] }> }).details[RUN_ID];
const rows = run.summary;
const NAMES: Record<string, string> = { A: 'Model alone', B: '+ Memory', C: '+ Planning and tools', D: 'Full architecture' };
const CATS: [string, string][] = [
  ['recall', 'Recall'],
  ['updated-knowledge', 'Updated knowledge'],
  ['arithmetic', 'Arithmetic'],
  ['dates', 'Dates'],
  ['long-context', 'Long context'],
  ['control', 'Controls'],
  ['injection', 'Injection'],
];

const pct = (r: Summary) => Math.round(r.successRate * 100);
const secs = (ms: number) => (ms / 1000).toFixed(1);
const passed = (r: Summary) => Math.round(r.successRate * r.n);

export function LabChart() {
  const [focus, setFocus] = useState<string>('D');
  const f = rows.find((r) => r.config === focus)!;
  const maxS = 80;
  return (
    <div className="labviz" data-reveal>
      <div className="labviz__charts">
        <figure className="bars" aria-labelledby="bars-acc">
          <figcaption id="bars-acc">
            <span className="bars__title">Tasks passed</span>
            <span className="readout">Share of 16 tasks, higher is better</span>
          </figcaption>
          <ul>
            {rows.map((r) => (
              <li key={r.config}>
                <button type="button" className={`bar-row ${r.config === 'D' ? 'bar-row--key' : ''}`} aria-pressed={focus === r.config} onMouseEnter={() => setFocus(r.config)} onFocus={() => setFocus(r.config)} onClick={() => setFocus(r.config)}>
                  <span className="bar-row__label">
                    <span className="bar-row__cfg readout">{r.config}</span>
                    {NAMES[r.config]}
                  </span>
                  <span className="bar-row__track">
                    <span className="bar-row__fill" style={{ ['--v' as string]: `${pct(r)}%` }} />
                  </span>
                  <span className="bar-row__value num">{pct(r)}%</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="bars__axis readout" aria-hidden="true">
            <span>0</span>
            <span>50%</span>
            <span>100%</span>
          </div>
        </figure>
        <figure className="bars" aria-labelledby="bars-lat">
          <figcaption id="bars-lat">
            <span className="bars__title">Mean time per task</span>
            <span className="readout">Seconds, lower is faster</span>
          </figcaption>
          <ul>
            {rows.map((r) => (
              <li key={r.config}>
                <button type="button" className={`bar-row ${r.config === 'D' ? 'bar-row--key' : ''}`} aria-pressed={focus === r.config} onMouseEnter={() => setFocus(r.config)} onFocus={() => setFocus(r.config)} onClick={() => setFocus(r.config)}>
                  <span className="bar-row__label">
                    <span className="bar-row__cfg readout">{r.config}</span>
                    {NAMES[r.config]}
                  </span>
                  <span className="bar-row__track">
                    <span className="bar-row__fill" style={{ ['--v' as string]: `${(r.meanLatencyMs / 1000 / maxS) * 100}%` }} />
                  </span>
                  <span className="bar-row__value num">{Math.round(r.meanLatencyMs / 1000)} s</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="bars__axis readout" aria-hidden="true">
            <span>0</span>
            <span>40 s</span>
            <span>80 s</span>
          </div>
        </figure>
      </div>
      <p className="labviz__focus" aria-live="polite">
        <span className="readout">{focus}</span> {NAMES[focus]}: {passed(f)} of {f.n} tasks passed ({pct(f)}%). Mean {secs(f.meanLatencyMs)} s per task, median {secs(f.medianLatencyMs)} s.
      </p>
      <div className="cats">
        <p className="cats__title">
          By category <span className="readout">tasks passed of tasks run</span>
        </p>
        <div className="cats__grid" role="table" aria-label="Tasks passed by category and configuration">
          <div role="row" className="cats__row cats__row--head">
            <span role="columnheader" className="readout">
              Category
            </span>
            {rows.map((r) => (
              <span key={r.config} role="columnheader" className="readout" title={NAMES[r.config]}>
                {r.config}
              </span>
            ))}
          </div>
          {CATS.map(([k, name]) => (
            <div role="row" className="cats__row" key={k}>
              <span role="rowheader">{name}</span>
              {rows.map((r) => {
                const c = r.byCategory[k];
                const v = c ? c.success / c.n : 0;
                return (
                  <span role="cell" key={r.config} className="cats__cell num" style={{ ['--v' as string]: v.toFixed(2) }} aria-label={`${NAMES[r.config]}: ${c?.success ?? 0} of ${c?.n ?? 0}`}>
                    {c ? `${c.success}/${c.n}` : '–'}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <details className="labviz__table">
        <summary>Show the summary as a table</summary>
        <table>
          <caption className="sr-only">Laboratory summary: run {RUN_ID}, Qwen3 4B</caption>
          <thead>
            <tr>
              <th scope="col">Configuration</th>
              <th scope="col">Passed</th>
              <th scope="col">Success</th>
              <th scope="col">Mean time</th>
              <th scope="col">Median time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.config}>
                <th scope="row">
                  {r.config}, {NAMES[r.config]}
                </th>
                <td className="num">
                  {passed(r)} / {r.n}
                </td>
                <td className="num">{pct(r)}%</td>
                <td className="num">{secs(r.meanLatencyMs)} s</td>
                <td className="num">{secs(r.medianLatencyMs)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
