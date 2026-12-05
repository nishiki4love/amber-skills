// run-state：完整流程与轻量泳道的初始化、不覆盖已有台账、列表与泳道状态解析。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { initRepo, makeTempDir, removeDir } from './helpers.mjs';
import {
  initRunState,
  listRuns,
  parseLaneStates,
  resolveRunPaths,
} from '../skills/multi-agent-workflow/scripts/run-state.mjs';

let root;
let repo;
let env;

beforeEach(() => {
  root = makeTempDir();
  repo = initRepo(path.join(root, 'my-repo'));
  env = { MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'maw-home'), T3CODE_THREAD_ID: 'thread-123' };
});

afterEach(() => removeDir(root));

describe('initRunState', () => {
  test('full flow points at SPEC.md and has no Light Plan', () => {
    const res = initRunState('20261205-full', { cwd: repo, env });
    assert.equal(res.created, true);
    assert.equal(res.tier, 'full');
    const state = fs.readFileSync(res.statePath, 'utf8');
    assert.match(state, /- Process tier: `full`/);
    assert.ok(state.includes(`SPEC: \`${res.specPath}\` (approval status: pending)`));
    assert.doesNotMatch(state, /## Light Plan/);
    assert.match(state, /Coordinator thread: `thread-123`/);
    assert.doesNotMatch(state, /\{\{[A-Z_]+\}\}/, 'every placeholder is filled');
  });

  test('light lane keeps the plan in STATE.md and does not reference SPEC.md as required', () => {
    const res = initRunState('20261205-light', { cwd: repo, env, light: true });
    assert.equal(res.tier, 'light');
    const state = fs.readFileSync(res.statePath, 'utf8');
    assert.match(state, /- Process tier: `light`/);
    assert.match(state, /SPEC: not used \(light lane/);
    assert.match(state, /## Light Plan/);
    assert.ok(state.indexOf('## Light Plan') < state.indexOf('## Lanes'));
    assert.doesNotMatch(state, /\{\{[A-Z_]+\}\}/);
    assert.equal(fs.existsSync(res.specPath), false);
  });

  test('existing STATE.md is never overwritten', () => {
    const first = initRunState('r1', { cwd: repo, env });
    fs.appendFileSync(first.statePath, '\nmanual log line\n');
    const second = initRunState('r1', { cwd: repo, env, light: true });
    assert.equal(second.created, false);
    assert.match(fs.readFileSync(first.statePath, 'utf8'), /manual log line/);
    assert.match(fs.readFileSync(first.statePath, 'utf8'), /Process tier: `full`/);
  });

  test('run directory lives outside the repository, keyed by repo name', () => {
    const paths = resolveRunPaths('r1', { cwd: repo, env });
    assert.equal(paths.runDir, path.join(root, 'maw-home', 'runs', 'my-repo', 'r1'));
  });

  test('unsafe run-ids are rejected', () => {
    for (const bad of ['../x', '', '.hidden', 'a/b']) {
      assert.throws(() => resolveRunPaths(bad, { cwd: repo, env }), /Invalid run-id/);
    }
  });
});

describe('listRuns and parseLaneStates', () => {
  test('lists tier and open lanes', () => {
    const light = initRunState('light-run', { cwd: repo, env, light: true });
    initRunState('full-run', { cwd: repo, env });
    const text = fs.readFileSync(light.statePath, 'utf8').replace(
      /(\| --- \| --- \| --- \| --- \| --- \| --- \| --- \| --- \| --- \| --- \| --- \|)/,
      '$1\n| lane-a | executor | t1 | c1 | link | /wt/a | t3/a | abc | 1 | 2 | Running |\n| lane-b | executor | t2 | c2 | link | /wt/b | t3/b | def | 1 | 1 | Reclaimed |',
    );
    fs.writeFileSync(light.statePath, text);

    const { runs } = listRuns({ cwd: repo, env });
    const byId = Object.fromEntries(runs.map((r) => [r.runId, r]));
    assert.equal(byId['light-run'].tier, 'light');
    assert.equal(byId['full-run'].tier, 'full');
    assert.deepEqual(byId['light-run'].openLanes, ['lane-a']);
    assert.equal(byId['light-run'].laneCount, 2);
  });

  test('parseLaneStates reads both English and legacy Chinese headings', () => {
    const table = '| Lane | Status |\n| --- | --- |\n| a | Running |\n| b | 已回收 |\n\n## Next\n| x | y |';
    assert.deepEqual(parseLaneStates(`## Lanes\n\n${table}`), [
      { lane: 'a', state: 'Running' },
      { lane: 'b', state: '已回收' },
    ]);
    assert.equal(parseLaneStates(`## 泳道\n\n${table}`).length, 2);
    assert.deepEqual(parseLaneStates('# no lanes here'), []);
  });
});
