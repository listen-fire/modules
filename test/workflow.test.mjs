// Proof that the workflow, with its Node job, keeps the rules scripts/against-local-engine.sh holds it to:
// triggers pull_request_target and push only, contents: read for every job, no secret, no environment, no
// expression in a run: block, every checkout of main, and no step or script that checks out or takes in the
// pull request. It runs that script's own check (the ruby block of check_workflow), cut from the file, so the
// two never differ. Offline; it needs ruby, as that script does.
//
//   node --test test/workflow.test.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NO_RUBY = spawnSync('ruby', ['--version']).status !== 0 && 'ruby is not on PATH here, as scripts/against-local-engine.sh needs it';
const proof = fs.readFileSync(path.join(root, 'scripts/against-local-engine.sh'), 'utf8');
const ruby = /check_workflow\(\) \{\n  ruby -ryaml -e '\n([\s\S]*?)\n  ' "\$1"\n\}/.exec(proof)?.[1];

test('the workflow with its Node job passes the proof script\'s own check of check.yml', { skip: NO_RUBY }, () => {
  assert.ok(ruby, 'check_workflow is in scripts/against-local-engine.sh');
  const ran = spawnSync('ruby', ['-ryaml', '-e', ruby, root], { encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /scripts scripts\/fetch-pull-request\.sh, scripts\/program\.sh, scripts\/check-pull-request\.sh, scripts\/check-node-version\.sh, scripts\/list-checked\.sh;/);
});

test('"list checked" runs after both jobs, always, and decides by scripts/list-checked.sh, which reads the change itself', { skip: NO_RUBY }, () => {
  const read = spawnSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(File.read(ARGV[0]))["jobs"])', path.join(root, '.github/workflows/check.yml')], { encoding: 'utf8' });
  assert.equal(read.status, 0, read.stderr);
  const jobs = JSON.parse(read.stdout);
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, job.name])), { entries: 'entries checked', node: 'node version checked', checked: 'list checked' });
  assert.deepEqual(jobs.checked.needs, ['entries', 'node']);
  assert.equal(jobs.checked.if, 'always()');
  // The gate reads no job's output: only the two results, and the change from git (test/list-checked.test.mjs proves the script).
  const gate = jobs.checked.steps.at(-1);
  assert.deepEqual(gate.env, { ENTRIES: '${{ needs.entries.result }}', NODE: '${{ needs.node.result }}', EVENT: '${{ github.event_name }}', HEAD_COMMIT: '${{ github.event.pull_request.head.sha }}', BEFORE: '${{ github.event.before }}' });
  assert.match(gate.run, /scripts\/list-checked\.sh \. "\$HEAD_COMMIT"/);
  assert.match(gate.run, /scripts\/list-checked\.sh --push \. "\$BEFORE"/);
  assert.doesNotMatch(JSON.stringify(jobs.checked), /outputs/);
  assert.match(jobs.checked.steps.find((step) => /fetch-pull-request/.test(step.run ?? '')).run, /^scripts\/fetch-pull-request\.sh \. "\$NUMBER" "\$HEAD_COMMIT"$/);
  assert.equal(jobs.node.strategy['fail-fast'], false);
  assert.equal(jobs.node.if, "needs.entries.result == 'success' && needs.entries.outputs.node != '' && needs.entries.outputs.node != '[]'");
  assert.match(jobs.node.steps.at(-1).run, /^scripts\/check-node-version\.sh \. "\$COMMIT" "\$ENTRY" "\$VERSION"$/);
});
