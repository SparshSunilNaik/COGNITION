import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulesPlan } from '../src/executive/rules-planner.ts';

const ALL = new Set(['math.evaluate', 'clock.now', 'calendar.offset', 'memory.remember']);
const tools = (t: string) => rulesPlan(t, ALL, 5)?.steps.map((s) => [s.tool, s.args]) ?? null;

test('rules planner: unambiguous requests are planned deterministically', () => {
  assert.deepEqual(tools('What is 7^23 exactly?'), [['math.evaluate', { expression: '7^23' }]]);
  assert.deepEqual(tools('What is 48271 * 65537 - 1234? Give the exact number.'), [['math.evaluate', { expression: '48271 * 65537 - 1234' }]]);
  assert.deepEqual(tools('calculate 1,284 * 37 + 9,950'), [['math.evaluate', { expression: '1284 * 37 + 9950' }]]);
  assert.deepEqual(tools('What day of the week will it be 100 days from today?'), [['calendar.offset', { days: 100 }]]);
  assert.deepEqual(tools('What was the date 3 weeks ago?'), [['calendar.offset', { days: -21 }]]);
  assert.deepEqual(tools('What day is it tomorrow?'), [['calendar.offset', { days: 1 }]]);
  assert.deepEqual(tools("What is today's date?"), [['clock.now', {}]]);
  assert.deepEqual(tools('Remember that my favourite colour is ultramarine.'), [['memory.remember', { title: 'my favourite colour is ultramarine', content: 'my favourite colour is ultramarine' }]]);
});

test('rules planner: anything not fully covered goes to the model planner', () => {
  assert.equal(tools("What is today's date and what is 12 * 12?"), null);
  assert.equal(tools('A server costs $1,284 per month. What is the total for 37 months plus a $9,950 setup fee?'), null);
  assert.equal(tools('What is the capital of Australia?'), null);
  assert.equal(tools('Do you remember what I said about 2 + 2?'), null);
  assert.equal(tools('Remember that x? and y?'), null);
});

test('rules planner: never uses a tool the caller may not use', () => {
  assert.equal(rulesPlan('What is 2 + 2?', new Set(['clock.now']), 5), null);
  assert.equal(rulesPlan('Remember that I like tea', new Set(['math.evaluate']), 5), null);
});
