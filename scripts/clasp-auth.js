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
// The DEV credential file as first created; authFor('dev') must keep this name so existing logins still work.
const AUTH_FILE = path.join(AUTH_DIR, 'chorenest.clasprc.json');
const LOGIN_COMMAND = 'npm run login';
const PROD_LOGIN_COMMAND = 'npm run login:prod';

/**
 * The credential files, the login command and the wording for one environment ("dev" is the default). Both files are
 * gitignored: *.clasprc.json holds OAuth tokens, account*.json the e-mail recorded at login.
 */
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

/** One environment's .clasp.<env>.json, checked: null when the file is missing; throws when it cannot be used. */
function readClaspConfig(root, env) {
  const name = `.clasp.${env}.json`;
  const file = path.join(root, name);
  if (!fs.existsSync(file)) return null;
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${name} is not valid JSON.`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${name} must hold a JSON object.`);
  if (config.environment !== env.toUpperCase()) throw new Error(`${name} must contain "environment": "${env.toUpperCase()}".`);
  if (typeof config.scriptId !== 'string' || !config.scriptId.trim()) throw new Error(`${name} has no scriptId.`);
  if (config.rootDir !== 'src') throw new Error(`${name} must use "rootDir": "src" so all environments share one source tree.`);
  return config;
}

/**
 * The config of `env` for push, deploy and maintenance. The other environment's config, when present, must be valid too
 * and must not share a scriptId or deploymentId, which catches a DEV config copied from PROD or the other way round.
 */
function readClaspConfigs(root, env) {
  const config = readClaspConfig(root, env);
  if (!config) throw new Error(`.clasp.${env}.json not found. Copy .clasp.example.json and fill it in.`);
  const other = readClaspConfig(root, env === 'dev' ? 'prod' : 'dev');
  if (other && other.scriptId === config.scriptId) throw new Error('.clasp.dev.json and .clasp.prod.json point at the same scriptId.');
  if (other && config.deploymentId && other.deploymentId === config.deploymentId) {
    throw new Error('.clasp.dev.json and .clasp.prod.json share the same deploymentId.');
  }
  return config;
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

module.exports = { ROOT, AUTH_DIR, AUTH_FILE, LOGIN_COMMAND, readClaspConfigs, PROD_LOGIN_COMMAND, authFor, claspBin, defaultRun, lookupEmail, readJson, hasRefreshToken, checkPersonalAuth };
