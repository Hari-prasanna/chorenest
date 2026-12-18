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

test('the manual run has one switch, full_browser, that is off by default', () => {
  assert.match(code, /^ {2}workflow_dispatch:\n {4}inputs:\n {6}full_browser:\n {8}description: .*\n {8}type: boolean\n {8}default: false\n/m);
  assert.equal(code.match(/^ {6}[a-z_]+:\n {8}description:/gm).length, 1, 'no other input');
});

test('CI has read-only permissions, no secrets and no deployment or clasp step', () => {
  assert.equal(code.match(/^\s*permissions:/gm).length, 1, 'one permissions block, for the whole workflow');
  assert.match(code, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(code, /:\s*write\b/);
  assert.doesNotMatch(code, /secrets\.|GITHUB_TOKEN|id-token|environment:/i);
  assert.doesNotMatch(code, /clasp|npm run (push|deploy|login|maintenance|secrets)|scripts\/(clasp|maintenance)/i);
});

test('CI installs from the lockfile on Node 22, then checks the bundle, runs npm test and then Playwright (smoke by default, everything on request)', () => {
  assert.match(code, /node-version: 22\n/);
  const steps = ['run: npm ci\n', 'run: npm run bundle:noble -- --check\n', 'run: npm test\n', "run: npm run ${{ inputs.full_browser && 'test:e2e' || 'test:e2e:smoke' }} -- "].map((step) => code.indexOf(step));
  assert.ok(steps.every((index) => index !== -1), 'every step is present: ' + steps);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'in this order');
  assert.equal(code.match(/^ {2}[a-z]+:\n {4}runs-on:/gm).length, 1, 'one job, so the steps cannot run in parallel');
});

test('the Playwright step never opens or serves the HTML report, which would hang a CI run', () => {
  const step = code.slice(code.indexOf('- name: Playwright tests'), code.indexOf('actions/upload-artifact'));
  assert.ok(step.includes("'test:e2e' || 'test:e2e:smoke'"), 'the e2e step was found');
  assert.match(step, /^\s+PLAYWRIGHT_HTML_OPEN: never\n/m);
});

test('the smoke run covers a phone and a desktop width, and the whole suite stays available', () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['test:e2e'], 'playwright test', 'the full suite runs every test on every project');
  assert.equal(scripts['test:e2e:smoke'], 'playwright test --grep @smoke --project=mobile-375 --project=desktop-1280');
  const spec = fs.readFileSync(path.join(__dirname, '..', 'e2e', 'app.spec.js'), 'utf8');
  const tagged = spec.match(/\{ tag: '@smoke' \}/g) || [];
  assert.ok(tagged.length >= 8 && tagged.length <= 15, 'a small set of tagged tests: ' + tagged.length);
  const projects = fs.readFileSync(path.join(__dirname, '..', 'playwright.config.js'), 'utf8');
  for (const name of ['mobile-375', 'desktop-1280']) assert.ok(projects.includes("name: '" + name + "'"), name);
});

test('a newer run cancels the older one, and a failed Playwright run uploads its report', () => {
  assert.match(code, /^concurrency:\n {2}group: .*github\.ref.*\n {2}cancel-in-progress: true\n/m);
  assert.match(code, /if: failure\(\) && steps\.e2e\.outcome == 'failure'\n[^]*actions\/upload-artifact@v4[^]*playwright-report\/\n\s+e2e\/results\//);
});
