import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declared, projects, resolvePlan, visualApps } from './scope.mjs';
import { verify } from './gate.mjs';

test('declared validates ci:* labels and ignores unrelated labels', () => {
  assert.deepEqual([...declared(['ci:blog', 'bug'])], ['blog']);
  assert.deepEqual([...declared(['ci:blog', 'ci:financial'])], ['blog', 'financial']);
  assert.deepEqual([...declared(['ci:all'])], visualApps);
  assert.deepEqual([...declared(['ci:none'])], []);
  assert.deepEqual([...declared(['ci:none', 'ci:ai'])], ['ai']);
  assert.equal(declared(['bug', 'enhancement']), null);
  assert.throws(() => declared(['ci:unknown']), /Unknown CI scope label/);
});

test('resolvePlan skips all visual jobs when no ci:* label is set and runs all on workflow_dispatch', () => {
  assert.ok(visualApps.every(p => !resolvePlan([])[p]));
  assert.ok(visualApps.every(p => !resolvePlan(['bug'])[p]));
  assert.ok(visualApps.every(p => !resolvePlan(['ci:none'])[p]));
  assert.deepEqual(
    visualApps.filter(p => resolvePlan(['ci:blog', 'ci:tavern', 'bug'])[p]),
    ['blog', 'tavern'],
  );
  assert.ok(visualApps.every(p => resolvePlan(['ci:all'])[p]));
  assert.deepEqual(visualApps.filter(p => resolvePlan(['ci:none', 'ci:images'])[p]), ['images']);
  assert.ok(visualApps.every(p => resolvePlan([], true)[p]));
});

test('gate aggregation rejects failure, cancellation, missing analysis and unexpected skips', () => {
  const plan = Object.fromEntries(projects.map(p => [p, String(p === 'blog')]));
  const needs = Object.fromEntries(projects.map(p => [p, { result: p === 'blog' ? 'success' : 'skipped' }]));
  needs.changes = { result: 'success' };
  assert.doesNotThrow(() => verify(plan, needs));
  for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
    assert.throws(() => verify(plan, { ...needs, blog: { result } }));
  }
  assert.throws(() => verify(plan, { ...needs, changes: { result: 'failure' } }));
  assert.throws(() => verify(plan, { ...needs, financial: { result: 'success' } }), /financial/);
  assert.throws(() => verify({}, needs), /Invalid change plan/);
  assert.throws(() => verify({ ...plan, blog: undefined }, needs), /Invalid change plan/);
  assert.throws(() => verify({ ...plan, blog: 'unknown' }, needs), /Invalid change plan/);
});
