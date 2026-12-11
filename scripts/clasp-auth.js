'use strict';
// ChoreNest signs in to clasp with its OWN credential file, never with the machine-wide ~/.clasprc.json
// (which may hold another account, e.g. a work login for a different project).
//
//   - Every clasp call made by this repo passes --auth <this file>, so clasp cannot fall back to the home file.
//   - A missing, unreadable or unpinned credential file is an error, not a reason to try another account.
//   - DEV and PROD have separate credential files and must belong to two different Google accounts, so a DEV
//     command can never run as the PROD owner and the other way round.
//   - Nothing here prints tokens. The only account detail ever shown is the e-mail address of the signed-in account.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const AUTH_DIR = path.join(ROOT, '.clasp-auth');
const AUTH_FILE = path.join(AUTH_DIR, 'chorenest.clasprc.json'); // gitignored: holds OAuth tokens
const ACCOUNT_FILE = path.join(AUTH_DIR, 'account.json'); // gitignored: the e-mail recorded at login
const PROD_AUTH_FILE = path.join(AUTH_DIR, 'chorenest-prod.clasprc.json'); // gitignored: the dedicated PROD account's tokens
const PROD_ACCOUNT_FILE = path.join(AUTH_DIR, 'account-prod.json');
const LOGIN_COMMAND = 'npm run login';
const PROD_LOGIN_COMMAND = 'npm run login:prod';

/** The credential files, the login command and the wording for one environment ("dev" is the default). */
function authFor(env = 'dev', dir = AUTH_DIR) {
  const dev = { authFile: path.join(dir, 'chorenest.clasprc.json'), accountFile: path.join(dir, 'account.json') };
  const prod = { authFile: path.join(dir, 'chorenest-prod.clasprc.json'), accountFile: path.join(dir, 'account-prod.json') };
  return String(env).toLowerCase() === 'prod'
    ? { env: 'prod', label: 'PROD', ...prod, command: PROD_LOGIN_COMMAND, otherAccountFile: dev.accountFile, otherAuthFile: dev.authFile }
    : { env: 'dev', label: 'DEV', ...dev, command: LOGIN_COMMAND, otherAccountFile: prod.accountFile, otherAuthFile: prod.authFile };
}

function claspBin(root = ROOT) {
  const pkgDir = path.join(root, 'node_modules', '@google', 'clasp');
  const pkgFile = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgFile)) return null;
  return path.join(pkgDir, JSON.parse(fs.readFileSync(pkgFile, 'utf8')).bin.clasp);
}

// Runs clasp and returns stdout only (stderr can carry warnings; neither is echoed by this module).
function defaultRun(args) {
  const bin = claspBin();
  if (!bin) return { status: 1, stdout: '' };
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: ROOT, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout || '' };
}

// Returns the signed-in e-mail for the given credential file (or the machine-wide default when authFile is omitted).
function lookupEmail(run, authFile) {
  const args = [...(authFile ? ['--auth', authFile] : []), '--json', 'show-authorized-user'];
  const { status, stdout } = run(args);
  if (status !== 0) return null;
  try {
    const info = JSON.parse(stdout);
    return info.loggedIn && typeof info.email === 'string' && info.email ? info.email.toLowerCase() : null;
  } catch (error) {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return null;
  }
}

function hasRefreshToken(file) {
  const store = readJson(file);
  return !!(store && store.tokens && store.tokens.default && store.tokens.default.refresh_token);
}

// ok:true only when the environment's credential file exists, holds a login, still belongs to the account recorded at
// login time, and is not the account recorded for the other environment. Without `environment` this is the DEV login.
function checkPersonalAuth({ run = defaultRun, environment = 'dev', dir, authFile, accountFile, otherAccountFile } = {}) {
  const target = authFor(environment, dir);
  authFile = authFile || target.authFile;
  accountFile = accountFile || target.accountFile;
  otherAccountFile = otherAccountFile === undefined ? target.otherAccountFile : otherAccountFile;
  const who = target.env === 'prod' ? 'the dedicated PROD Google account' : 'your personal Google account';
  const fix = `Run "${target.command}" and sign in with ${who}. No other account is used.`;
  const noun = target.env === 'prod' ? 'PROD' : 'personal';
  if (!fs.existsSync(authFile)) return { ok: false, reason: `ChoreNest has no ${noun} clasp credentials. ${fix}` };
  if (!hasRefreshToken(authFile)) return { ok: false, reason: `The ChoreNest ${target.label} credential file holds no login. ${fix}` };
  const pinned = readJson(accountFile);
  if (!pinned || typeof pinned.email !== 'string' || !pinned.email) {
    return { ok: false, reason: `The ${noun} account was never recorded. ${fix}` };
  }
  const email = lookupEmail(run, authFile);
  if (!email) return { ok: false, reason: `The ${noun} login is expired or revoked. ${fix}` };
  if (email !== pinned.email.toLowerCase()) {
    return { ok: false, reason: `The ${target.label} credential file now belongs to a different account than the one recorded. ${fix}` };
  }
  const other = otherAccountFile ? readJson(otherAccountFile) : null;
  if (other && typeof other.email === 'string' && other.email.toLowerCase() === email) {
    return { ok: false, reason: `DEV and PROD must use two different Google accounts, but both are ${email}. ${fix}` };
  }
  return { ok: true, email, label: target.label };
}

module.exports = { ROOT, AUTH_DIR, AUTH_FILE, ACCOUNT_FILE, PROD_AUTH_FILE, PROD_ACCOUNT_FILE, LOGIN_COMMAND, PROD_LOGIN_COMMAND, authFor, claspBin, defaultRun, lookupEmail, readJson, hasRefreshToken, checkPersonalAuth };
