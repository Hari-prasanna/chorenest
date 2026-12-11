#!/usr/bin/env node
// DEV-only maintenance mode: temporary editor tools that reuse the guarded setupDatabase_, diagnoseDatabase_ and
// setupPhotoFolder_.
// Usage: node scripts/dev-maintenance.js <start|end>      (npm run maintenance:dev:start / maintenance:dev:end)
//
//   start  writes src/backend/EditorTools.js (setupDatabaseLogged, diagnoseDatabaseLogged, setupPhotoFolderLogged,
//          resetAccountPasswordLogged and mailCheckLogged, each running the guarded helper and logging its result) and sets the manifest's web app access to MYSELF, which push:dev
//          requires while editor tools exist. The manifest's original access value is remembered in a marker file.
//   end    deletes EditorTools.js (only if it is still exactly what start wrote) and puts the original access value
//          back, changing nothing else in the manifest.
//
// It never runs git or clasp, and it never touches anything else, so uncommitted work is untouched. While the marker
// file exists, clasp-env.js allows nothing but "dev push": no PROD push, no deployment of any environment.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MARKER = '.dev-maintenance.json';
const TOOLS = path.join('src', 'backend', 'EditorTools.js');
const MANIFEST = path.join('src', 'appsscript.json');
const ACCESS = /("access"\s*:\s*")([A-Z_]+)(")/;
const WINDOW_MINUTES = 30;

const TOOLS_SOURCE = `// TEMPORARY: written by "npm run maintenance:dev:start" and removed by "npm run maintenance:dev:end".
// Never commit or deploy this file. The helpers only run for the script owner in the editor, inside the
// MAINTENANCE_UNTIL window. setupDatabase_ only appends missing sheets and columns; diagnoseDatabase_ is read-only.
function setupDatabaseLogged() {
  const result = setupDatabase_();
  console.log(JSON.stringify(result));
  return result;
}

function diagnoseDatabaseLogged() {
  const result = diagnoseDatabase_();
  console.log(JSON.stringify({ ok: result.ok }));
  return { ok: result.ok };
}

function setupPhotoFolderLogged() {
  const result = setupPhotoFolder_();
  console.log(JSON.stringify(result));
  return result;
}

// Needs ACCOUNT_MEMBER_CODE and ACCOUNT_TEMP_PASSWORD; both are deleted afterwards. The password is never logged.
function resetAccountPasswordLogged() {
  return resetAccountPassword_();
}

// Read-only: authorizes the mail scope and logs the remaining daily quota (a number, no address).
function mailCheckLogged() {
  assertMaintenanceAllowed_();
  const result = { remainingDailyQuota: MailApp.getRemainingDailyQuota() };
  console.log(JSON.stringify(result));
  return result;
}
`;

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

/** Refuses anything that is not a plain DEV project, so this can never prepare another environment. */
function checkDevProject(root) {
  const dev = readJson(path.join(root, '.clasp.dev.json'), '.clasp.dev.json');
  if (dev.environment !== 'DEV') fail('.clasp.dev.json must contain "environment": "DEV".');
  if (typeof dev.scriptId !== 'string' || !dev.scriptId.trim() || dev.rootDir !== 'src') fail('.clasp.dev.json needs a scriptId and "rootDir": "src".');
  const prodFile = path.join(root, '.clasp.prod.json');
  if (fs.existsSync(prodFile) && readJson(prodFile, '.clasp.prod.json').scriptId === dev.scriptId) fail('.clasp.dev.json and .clasp.prod.json point at the same scriptId.');
}

function start(root = ROOT, now = new Date()) {
  const marker = path.join(root, MARKER);
  const tools = path.join(root, TOOLS);
  const manifest = path.join(root, MANIFEST);
  if (fs.existsSync(marker)) fail('Maintenance mode is already on. Run "npm run maintenance:dev:end" first.');
  if (fs.existsSync(tools)) fail('src/backend/EditorTools.js already exists, so it is not overwritten. Remove it or restore the manifest yourself first.');
  checkDevProject(root);

  const text = fs.readFileSync(manifest, 'utf8');
  const webapp = (readJson(manifest, MANIFEST).webapp) || {};
  const found = ACCESS.exec(text);
  if (!found || webapp.executeAs !== 'USER_DEPLOYING') fail('src/appsscript.json has no web app "access" setting with executeAs USER_DEPLOYING.');
  const original = found[2];

  fs.writeFileSync(marker, JSON.stringify({ environment: 'DEV', originalAccess: original }, null, 2) + '\n');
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
    'DEV maintenance mode is on: src/backend/EditorTools.js written, manifest access set to MYSELF.',
    'Next: npm run push:dev',
    `Script Property MAINTENANCE_UNTIL (valid for ${WINDOW_MINUTES} minutes): ${until}`,
  ];
}

function end(root = ROOT) {
  const marker = path.join(root, MARKER);
  const tools = path.join(root, TOOLS);
  const manifest = path.join(root, MANIFEST);
  if (!fs.existsSync(marker)) return ['Maintenance mode is not on: nothing to clean up.'];
  const { originalAccess } = readJson(marker, MARKER);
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
    `DEV maintenance mode is off: EditorTools.js removed, manifest access restored to ${originalAccess}.`,
    'Next: npm run push:dev (so the editor code loses the tools), and delete the MAINTENANCE_UNTIL Script Property.',
  ];
}

if (require.main === module) {
  const action = process.argv[2];
  try {
    if (action !== 'start' && action !== 'end') fail('Usage: node scripts/dev-maintenance.js <start|end>');
    (action === 'start' ? start() : end()).forEach((line) => console.log(line));
  } catch (error) {
    console.error(`\nError: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { MARKER, TOOLS_SOURCE, end, start };
