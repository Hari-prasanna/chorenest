'use strict';

// The CI workflow (.github/workflows/ci.yml) must stay a read-only, credential-free check that never deploys.
// Text checks only: the workflow is plain block YAML, and this avoids a YAML dependency.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const code = workflow.replace(/^\s*#.*$/gm, ''); // comments may name the things the workflow must not do

test('CI runs for pull requests into master and on manual dispatch, and nothing else', () => {
  assert.match(code, /^on:\n {2}pull_request:\n {4}branches: \[master\]\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(code, /^ {2}(push|pull_request_target|schedule|workflow_run|release):/m);
});

test('CI has read-only permissions, no secrets and no deployment or clasp step', () => {
  assert.equal(code.match(/^\s*permissions:/gm).length, 1, 'one permissions block, for the whole workflow');
  assert.match(code, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(code, /:\s*write\b/);
  assert.doesNotMatch(code, /secrets\.|GITHUB_TOKEN|id-token|environment:/i);
  assert.doesNotMatch(code, /clasp|npm run (push|deploy|login|maintenance|secrets)|scripts\/(clasp|maintenance)/i);
});

test('CI installs from the lockfile on Node 22, then checks the bundle, runs npm test and then Playwright', () => {
  assert.match(code, /node-version: 22\n/);
  const steps = ['run: npm ci\n', 'run: npm run bundle:noble -- --check\n', 'run: npm test\n', 'run: npm run test:e2e '].map((step) => code.indexOf(step));
  assert.ok(steps.every((index) => index !== -1), 'every step is present: ' + steps);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'in this order');
  assert.equal(code.match(/^ {2}[a-z]+:\n {4}runs-on:/gm).length, 1, 'one job, so the steps cannot run in parallel');
});

test('the Playwright step never opens or serves the HTML report, which would hang a CI run', () => {
  const step = code.slice(code.indexOf('- name: Playwright tests'), code.indexOf('actions/upload-artifact'));
  assert.ok(step.includes('run: npm run test:e2e'), 'the e2e step was found');
  assert.match(step, /^\s+PLAYWRIGHT_HTML_OPEN: never\n/m);
});

test('a newer run cancels the older one, and a failed Playwright run uploads its report', () => {
  assert.match(code, /^concurrency:\n {2}group: .*github\.ref.*\n {2}cancel-in-progress: true\n/m);
  assert.match(code, /if: failure\(\) && steps\.e2e\.outcome == 'failure'\n[^]*actions\/upload-artifact@v4[^]*playwright-report\/\n\s+e2e\/results\//);
});
