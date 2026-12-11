#!/usr/bin/env node
// One-time (and expiry) sign-in for ChoreNest, into the environment's own credential file.
// Usage: npm run login               DEV: sign in with your personal Google account
//        npm run login:prod          PROD: sign in with the dedicated PROD Google account (a different account)
//        npm run login:status        show which account each environment will use (no sign-in)
// The machine-wide ~/.clasprc.json (your other projects) is never written by this command.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const auth = require('./clasp-auth');

function fail(message) {
  throw new Error(message);
}

// Reports DEV and PROD. PROD is optional: only a missing PROD credential file is "not set up yet"; a PROD login that
// exists but is invalid is an error. Returns { lines, errors }; the command prints them and exits 1 on any error.
function status({ dir = auth.AUTH_DIR, run = auth.defaultRun } = {}) {
  const lines = [];
  const errors = [];
  for (const env of ['dev', 'prod']) {
    const target = auth.authFor(env, dir);
    if (env === 'prod' && !fs.existsSync(target.authFile)) {
      lines.push('ChoreNest clasp account (PROD): not set up yet. Run "npm run login:prod" when you create PROD.');
      continue;
    }
    const result = auth.checkPersonalAuth({ environment: env, dir, run });
    if (result.ok) lines.push(`ChoreNest clasp account (${result.label}): ${result.email}`);
    else errors.push(`${target.label}: ${result.reason}`);
  }
  lines.push('Machine-wide (default) clasp login: not used by this project.');
  return { lines, errors };
}

// Cheap, read-only, offline: is this file just a copy of another stored login (the machine-wide file or the other environment's)?
function sharesRefreshToken(file, others) {
  const refresh = (store, user) => store && store.tokens && store.tokens[user] && store.tokens[user].refresh_token;
  const own = refresh(auth.readJson(file), 'default');
  if (!own) return false;
  return others.some((other) => {
    const store = auth.readJson(other);
    return store && store.tokens && Object.keys(store.tokens).some((user) => refresh(store, user) === own);
  });
}

// The dependencies are replaceable so tests can use temporary files and a fake clasp.
function login(env, {
  dir = auth.AUTH_DIR,
  home = path.join(os.homedir(), '.clasprc.json'),
  signIn = (authFile) => {
    const bin = auth.claspBin();
    if (!bin) fail('clasp is not installed. Run "npm install".');
    return spawnSync(process.execPath, [bin, '--auth', authFile, 'login'], { cwd: auth.ROOT, stdio: 'inherit' }).status;
  },
  run = auth.defaultRun,
  log = console.log,
} = {}) {
  const target = auth.authFor(env, dir);
  fs.mkdirSync(dir, { recursive: true });

  const owner = target.env === 'prod' ? 'the DEDICATED PROD Google account that will own the PROD Apps Script project and send its email' : 'the PERSONAL Google account that owns the ChoreNest DEV Apps Script project';
  log(`A browser window opens. Sign in with ${owner}.\n`);
  // The credential file is passed explicitly, so clasp writes there and nowhere else.
  if (signIn(target.authFile) !== 0) fail(`clasp login did not complete. Nothing was recorded for ${target.label}.`);

  const discard = () => {
    fs.rmSync(target.authFile, { force: true });
    fs.rmSync(target.accountFile, { force: true });
  };
  if (sharesRefreshToken(target.authFile, [home, target.otherAuthFile])) {
    discard();
    fail('That login is identical to one already stored (the machine-wide clasp file or the other environment). Sign in with the right account instead.');
  }
  const email = auth.lookupEmail(run, target.authFile);
  if (!email) {
    discard();
    fail('Signed in, but the account e-mail could not be read. Run the login command again.');
  }
  const otherPinned = auth.readJson(target.otherAccountFile);
  if (otherPinned && typeof otherPinned.email === 'string' && otherPinned.email.toLowerCase() === email) {
    discard();
    fail(`DEV and PROD must use two different Google accounts, but ${email} is already recorded for ${auth.authFor(env === 'prod' ? 'dev' : 'prod', dir).label}.`);
  }
  fs.writeFileSync(target.accountFile, JSON.stringify({ email }, null, 2));
  log(`\nChoreNest ${target.label} will use: ${email}`);
}

if (require.main === module) {
  try {
    if (process.argv.includes('--status')) {
      const { lines, errors } = status();
      lines.forEach((line) => console.log(line));
      if (errors.length) fail(errors.join('\n'));
    } else {
      login(process.argv.includes('--prod') ? 'prod' : 'dev');
    }
  } catch (error) {
    console.error(`\nError: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { login, sharesRefreshToken, status };
