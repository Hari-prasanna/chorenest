#!/usr/bin/env node
// Runs clasp against exactly one environment's Apps Script project.
// Usage: node scripts/clasp-env.js <dev|prod> <push|deploy>
//   push    uploads src/ as the project's HEAD (what the editor and installed triggers run). It never creates or
//           changes a deployment, so the version the roommates use stays as it is.
//   deploy  pushes, then updates the deployment (the version the web app URL serves).
//
// Every run also passes the environment's own credential file via --auth (see clasp-auth.js): DEV uses the personal
// account, PROD the dedicated PROD account, and they must differ. A work login in ~/.clasprc.json is never used and a
// missing login fails instead of falling back.
// Each run passes the environment's own config file to clasp via --project,
// so there is no shared "active" .clasp.json that could point at the wrong project.
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');
const { authFor, checkPersonalAuth, claspBin, readClaspConfigs } = require('./clasp-auth');
const { activeMaintenance, onlyMaintenanceChanges } = require('./maintenance');

const ROOT = path.resolve(__dirname, '..');
const ENVIRONMENTS = ['dev', 'prod'];
const ACTIONS = ['push', 'deploy'];

function fail(message) {
  console.error(`\nError: ${message}\n`);
  process.exit(1);
}

function configFile(env) {
  return path.join(ROOT, `.clasp.${env}.json`);
}

// The temporary editor-only wrappers are browser-callable, so they may only ship while the web app is owner-only,
// and a PROD deployment never contains them: PROD maintenance uses `push` (HEAD only) and no deployment.
function assertWrappersAreSafe(env, action) {
  // Maintenance mode (scripts/maintenance.js): the temporary editor tools are on disk, so the only allowed operation is a
  // push to the environment being maintained. No push to the other environment and no deployment, whatever the manifest says.
  const active = activeMaintenance(ROOT);
  if (active === '?') fail('.maintenance.json is damaged. Restore the manifest access by hand and delete it before pushing or deploying.');
  if (active && (env !== active || action !== 'push')) {
    fail(`${active.toUpperCase()} maintenance mode is on: only "npm run push:${active}" is allowed. Run "npm run maintenance:${active}:end" first.`);
  }
  if (!fs.existsSync(path.join(ROOT, 'src', 'backend', 'EditorTools.js'))) return;
  if (env === 'prod' && action === 'deploy') {
    fail('src/backend/EditorTools.js must not be deployed to PROD. Delete it and commit before deploying; for maintenance use "npm run push:prod", which never deploys.');
  }
  const { webapp } = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'appsscript.json'), 'utf8'));
  if (!webapp || webapp.access !== 'MYSELF' || webapp.executeAs !== 'USER_DEPLOYING') {
    fail('src/backend/EditorTools.js (temporary editor-only wrappers) must be deleted before the web app is opened to anyone but its owner.');
  }
}

/**
 * The short HEAD commit and the `git status --porcelain` text ('' means a clean tree), or null when Git cannot report
 * either one (not installed, not a repository, no commit). A guard that reads a failure as "clean" would let an
 * unverifiable tree through, so callers stop on null.
 */
function gitState(run = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })) {
  const read = (args) => {
    const result = run(args);
    return result.status === 0 && typeof result.stdout === 'string' ? result.stdout.trim() : null;
  };
  const commit = read(['rev-parse', '--short', 'HEAD']);
  const status = read(['status', '--porcelain']);
  return commit && status !== null ? { commit, status } : null;
}

function runClasp(env, args) {
  const bin = claspBin(ROOT);
  if (!bin) fail('clasp is not installed. Run "npm install".');

  // --auth always names the environment's own credential file, so clasp can never fall back to ~/.clasprc.json.
  const result = spawnSync(process.execPath, [bin, '--auth', authFor(env).authFile, '--project', configFile(env), ...args], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) fail(`clasp ${args[0]} failed for ${env.toUpperCase()}.`);
}

function confirmProd(config, action, account, commit) {
  if (!process.stdin.isTTY) fail(`PROD ${action} requires an interactive terminal.`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    console.log(action === 'push' ? '\n*** PRODUCTION PUSH (editor code only; the deployment is not changed) ***' : '\n*** PRODUCTION DEPLOYMENT ***');
    console.log(`Google account: ${account}`);
    console.log(`Script ID:     ${config.scriptId}`);
    if (action === 'deploy') console.log(`Deployment ID: ${config.deploymentId || '(none: a new deployment will be created)'}`);
    if (fs.existsSync(path.join(ROOT, 'src', 'backend', 'EditorTools.js'))) {
      console.log('WARNING: EditorTools.js is included. Installed triggers run this code until you push the release commit again.');
    }
    console.log(`Commit:        ${commit}`);
    rl.question('\nType PROD to continue: ', (answer) => {
      rl.close();
      resolve(answer === 'PROD');
    });
  });
}

async function main() {
  const [env, action] = process.argv.slice(2);
  if (!ENVIRONMENTS.includes(env) || !ACTIONS.includes(action)) {
    fail('Usage: node scripts/clasp-env.js <dev|prod> <push|deploy>');
  }

  let config;
  try {
    config = readClaspConfigs(ROOT, env);
  } catch (error) {
    fail(error.message);
  }

  assertWrappersAreSafe(env, action);

  // Fail closed: without the personal login nothing is pushed or deployed, and no other account is tried.
  const login = checkPersonalAuth({ environment: env });
  if (!login.ok) fail(login.reason);
  console.log(`clasp account (${login.label}): ${login.email}`);

  // Fail closed again: if Git cannot name the commit or report the tree, nothing is pushed or deployed.
  const git = gitState();
  if (!git) fail(`${env.toUpperCase()} ${action} needs Git to report the current commit and working tree, and it could not. Nothing was pushed.`);
  const commit = git.commit;
  // During PROD maintenance the two files written by maintenance.js may differ, exactly as written, and nothing else.
  const dirty = git.status !== '' && !(env === 'prod' && action === 'push' && activeMaintenance(ROOT) === 'prod' && onlyMaintenanceChanges(ROOT));

  // A versioned deployment must be reproducible from a commit, in every environment, and PROD never receives
  // uncommitted code at all. Pushing DEV HEAD from a dirty tree stays allowed.
  if ((action === 'deploy' || env === 'prod') && dirty) fail(`${env.toUpperCase()} ${action} requires a clean working tree. Commit or stash your changes.`);
  if (env === 'prod') {
    if (!(await confirmProd(config, action, login.email, commit))) fail(`PROD ${action} cancelled.`);
  }

  // --force overwrites the remote manifest without an interactive prompt;
  // src/appsscript.json is the source of truth.
  runClasp(env, ['push', '--force']);
  if (action === 'push') return;

  const description = `${env.toUpperCase()} ${commit}${dirty ? '-dirty' : ''}`;
  const deployArgs = ['deploy', '--description', description];
  if (config.deploymentId) deployArgs.push('--deploymentId', config.deploymentId);
  runClasp(env, deployArgs);

  if (!config.deploymentId) {
    console.log(
      `\nA new deployment was created. Add its ID as "deploymentId" in ` +
        `${path.basename(configFile(env))} so future deploys keep the same URL.`
    );
  }
}

if (require.main === module) main();

module.exports = { gitState };
