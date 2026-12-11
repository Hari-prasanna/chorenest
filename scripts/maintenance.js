#!/usr/bin/env node
// Maintenance mode for one environment: temporary editor tools that run the guarded setup helpers.
// Usage: node scripts/maintenance.js <dev|prod> <start|end>
//        (npm run maintenance:dev:start / maintenance:dev:end / maintenance:prod:start / maintenance:prod:end)
//
//   start  copies scripts/editor-tools.template.js, the one maintained template, to src/backend/EditorTools.js and sets
//          the manifest's web app access to MYSELF, which clasp-env.js requires while editor tools exist. The
//          environment and the original access value are remembered in a marker file.
//   end    deletes EditorTools.js (only if it is still exactly the template) and puts the original access value back,
//          changing nothing else in the manifest.
//
// It never runs clasp and never pushes or deploys. While the marker file exists, clasp-env.js allows nothing but a push
// to the marked environment: no push to the other environment, no deployment anywhere. A PROD push still needs a clean
// committed tree (only the two files written here may differ, and only as written here), PROD credentials and the typed
// confirmation.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MARKER = '.maintenance.json';
const TOOLS = path.join('src', 'backend', 'EditorTools.js');
const MANIFEST = path.join('src', 'appsscript.json');
const TEMPLATE = path.join(__dirname, 'editor-tools.template.js');
const ACCESS = /("access"\s*:\s*")([A-Z_]+)(")/;
const WINDOW_MINUTES = 30;
const ENVIRONMENTS = ['dev', 'prod'];

const TOOLS_SOURCE = fs.readFileSync(TEMPLATE, 'utf8');

function fail(message) {
  throw new Error(message);
}

function readJson(file, name) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(`${name} is missing or not valid JSON.`);
  }
}

/** Refuses anything that is not a plain project of this environment, so this can never prepare the other one. */
function checkProject(root, env) {
  const name = `.clasp.${env}.json`;
  const config = readJson(path.join(root, name), name);
  if (config.environment !== env.toUpperCase()) fail(`${name} must contain "environment": "${env.toUpperCase()}".`);
  if (typeof config.scriptId !== 'string' || !config.scriptId.trim() || config.rootDir !== 'src') fail(`${name} needs a scriptId and "rootDir": "src".`);
  const otherName = `.clasp.${env === 'dev' ? 'prod' : 'dev'}.json`;
  const otherFile = path.join(root, otherName);
  if (fs.existsSync(otherFile) && readJson(otherFile, otherName).scriptId === config.scriptId) fail('.clasp.dev.json and .clasp.prod.json point at the same scriptId.');
}

function checkEnvironment(env) {
  if (!ENVIRONMENTS.includes(env)) fail('Usage: node scripts/maintenance.js <dev|prod> <start|end>');
}

/** The environment of a maintenance run in progress ('dev' or 'prod'), null if none, or '?' if the marker is damaged. */
function activeMaintenance(root = ROOT) {
  const marker = path.join(root, MARKER);
  if (!fs.existsSync(marker)) return null;
  try {
    const environment = String(JSON.parse(fs.readFileSync(marker, 'utf8')).environment).toLowerCase();
    return ENVIRONMENTS.includes(environment) ? environment : '?';
  } catch (error) {
    return '?';
  }
}

function start(env, root = ROOT, now = new Date()) {
  checkEnvironment(env);
  const marker = path.join(root, MARKER);
  const tools = path.join(root, TOOLS);
  const manifest = path.join(root, MANIFEST);
  if (fs.existsSync(marker)) fail(`Maintenance mode is already on. Run "npm run maintenance:${activeMaintenance(root) || env}:end" first.`);
  if (fs.existsSync(tools)) fail('src/backend/EditorTools.js already exists, so it is not overwritten. Remove it or restore the manifest yourself first.');
  checkProject(root, env);

  const text = fs.readFileSync(manifest, 'utf8');
  const webapp = (readJson(manifest, MANIFEST).webapp) || {};
  const found = ACCESS.exec(text);
  if (!found || webapp.executeAs !== 'USER_DEPLOYING') fail('src/appsscript.json has no web app "access" setting with executeAs USER_DEPLOYING.');
  const original = found[2];

  fs.writeFileSync(marker, JSON.stringify({ environment: env.toUpperCase(), originalAccess: original }, null, 2) + '\n');
  try {
    fs.writeFileSync(tools, TOOLS_SOURCE, { flag: 'wx' });
    fs.writeFileSync(manifest, text.replace(ACCESS, '$1MYSELF$3'));
  } catch (error) {
    fs.rmSync(tools, { force: true });
    fs.writeFileSync(manifest, text);
    fs.rmSync(marker, { force: true });
    throw error;
  }
  const until = new Date(now.getTime() + WINDOW_MINUTES * 60 * 1000).toISOString();
  return [
    `${env.toUpperCase()} maintenance mode is on: src/backend/EditorTools.js written, manifest access set to MYSELF.`,
    env === 'prod' ? 'Next: npm run push:prod (clean tree and typed PROD confirmation required; PROD is never deployed from here).' : 'Next: npm run push:dev',
    `Script Property MAINTENANCE_UNTIL (valid for ${WINDOW_MINUTES} minutes): ${until}`,
  ];
}

function end(env, root = ROOT) {
  checkEnvironment(env);
  const marker = path.join(root, MARKER);
  const tools = path.join(root, TOOLS);
  const manifest = path.join(root, MANIFEST);
  if (!fs.existsSync(marker)) return ['Maintenance mode is not on: nothing to clean up.'];
  const { environment, originalAccess } = readJson(marker, MARKER);
  if (String(environment).toLowerCase() !== env) fail(`Maintenance mode is on for ${environment}, not ${env.toUpperCase()}. Run "npm run maintenance:${String(environment).toLowerCase()}:end".`);
  if (typeof originalAccess !== 'string' || !/^[A-Z_]+$/.test(originalAccess)) fail(`${MARKER} is damaged; restore the manifest access by hand and delete it.`);
  if (fs.existsSync(tools) && fs.readFileSync(tools, 'utf8') !== TOOLS_SOURCE) {
    fail('src/backend/EditorTools.js was changed after "start", so it is left alone. Remove it yourself, then run this again.');
  }
  const text = fs.readFileSync(manifest, 'utf8');
  if (!ACCESS.test(text)) fail('src/appsscript.json has no web app "access" setting to restore.');
  fs.writeFileSync(manifest, text.replace(ACCESS, `$1${originalAccess}$3`));
  fs.rmSync(tools, { force: true });
  fs.rmSync(marker, { force: true });
  return [
    `${env.toUpperCase()} maintenance mode is off: EditorTools.js removed, manifest access restored to ${originalAccess}.`,
    `Next: delete the MAINTENANCE_UNTIL Script Property. The ${env.toUpperCase()} editor code keeps the tools until you run "npm run ${env === 'prod' ? 'deploy:prod' : 'deploy:dev'}" (or push the release code again).`,
  ];
}

/**
 * True when the only uncommitted changes are the two files "start" wrote, exactly as written: EditorTools.js equal to
 * the template, and a manifest equal to the committed one except for access MYSELF. Used by clasp-env.js so a PROD push
 * during maintenance keeps its clean-tree rule: no other uncommitted code can reach PROD.
 */
function onlyMaintenanceChanges(root = ROOT) {
  const run = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const status = run(['status', '--porcelain', '--untracked-files=all']);
  if (status.status !== 0) return false;
  const lines = status.stdout.split('\n').filter(Boolean).map((line) => line.replace(/\\/g, '/'));
  const allowed = [`?? ${TOOLS.replace(/\\/g, '/')}`, ` M ${MANIFEST.replace(/\\/g, '/')}`];
  if (!lines.length || lines.some((line) => !allowed.includes(line))) return false;
  const tools = path.join(root, TOOLS);
  if (!fs.existsSync(tools) || fs.readFileSync(tools, 'utf8') !== TOOLS_SOURCE) return false;
  const committed = run(['show', `HEAD:${MANIFEST.replace(/\\/g, '/')}`]);
  if (committed.status !== 0) return false;
  const normal = (text) => text.replace(/\r\n/g, '\n');
  return normal(fs.readFileSync(path.join(root, MANIFEST), 'utf8')) === normal(committed.stdout).replace(ACCESS, '$1MYSELF$3');
}

if (require.main === module) {
  const [env, action] = process.argv.slice(2);
  try {
    if (action !== 'start' && action !== 'end') fail('Usage: node scripts/maintenance.js <dev|prod> <start|end>');
    (action === 'start' ? start(env) : end(env)).forEach((line) => console.log(line));
  } catch (error) {
    console.error(`\nError: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { MARKER, TOOLS_SOURCE, activeMaintenance, end, onlyMaintenanceChanges, start };
