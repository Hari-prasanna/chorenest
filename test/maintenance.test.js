'use strict';

// Maintenance mode for DEV and PROD (scripts/maintenance.js and its one template, guarded by scripts/clasp-env.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { MARKER, TOOLS_SOURCE, activeMaintenance, end, onlyMaintenanceChanges, start } = require('../scripts/maintenance');

const ROOT = path.join(__dirname, '..');
const MANIFEST = `{
  "timeZone": "Europe/Berlin",
  "webapp": {
    "executeAs": "USER_DEPLOYING",
    "access": "ANYONE_ANONYMOUS"
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/drive.file"
  ]
}
`;

function project(manifest = MANIFEST) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-maint-'));
  fs.mkdirSync(path.join(dir, 'src', 'backend'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'appsscript.json'), manifest);
  for (const env of ['DEV', 'PROD']) {
    fs.writeFileSync(path.join(dir, `.clasp.${env.toLowerCase()}.json`), JSON.stringify({ environment: env, scriptId: 'FAKE' + env, rootDir: 'src' }));
  }
  return dir;
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const tools = path.join('src', 'backend', 'EditorTools.js');
const manifest = path.join('src', 'appsscript.json');
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

test('the template holds every guarded tool as a one-purpose wrapper and nothing else', () => {
  assert.deepEqual(TOOLS_SOURCE.match(/^function \w+/gm), [
    'function setupDatabaseLogged', 'function diagnoseDatabaseLogged', 'function setupPhotoFolderLogged', 'function onboardRoommateLogged',
    'function createAccountLogged', 'function resetAccountPasswordLogged', 'function resolveOverdueTurnLogged',
    'function previewFridayReminderLogged', 'function installFridayReminderLogged', 'function removeFridayReminderLogged',
    'function previewRentReminderLogged', 'function installRentReminderLogged', 'function removeRentReminderLogged', 'function mailCheckLogged',
  ]);
  for (const helper of ['setupDatabase_', 'diagnoseDatabase_', 'setupPhotoFolder_', 'onboardRoommate_', 'createAccount_', 'resetAccountPassword_',
    'resolveOverdueTurn_', 'previewFridayReminder_', 'installFridayReminder_', 'removeFridayReminder_', 'previewRentReminder_', 'installRentReminder_', 'removeRentReminder_', 'assertMaintenanceAllowed_']) {
    assert.match(TOOLS_SOURCE, new RegExp(`\\b${helper}\\(\\)`), helper);
  }
  assert.doesNotMatch(TOOLS_SOURCE, /sendTelegramMessage_|sendFridayReminder_|MailApp\.sendEmail|UrlFetchApp|SpreadsheetApp|PropertiesService/, 'no tool sends anything or reaches a service itself');
  assert.doesNotMatch(TOOLS_SOURCE, /\b(?:password|token|secret)\b\s*[:=]\s*['"]/i, 'no credentials');
});

test('start writes the template and changes only the manifest access; end restores both exactly, for DEV and for PROD', () => {
  for (const env of ['dev', 'prod']) {
    const dir = project();
    try {
      const lines = start(env, dir, new Date('2026-01-13T12:00:00Z')).join('\n');
      assert.match(lines, new RegExp(`npm run push:${env}`));
      assert.match(lines, /2026-01-13T12:30:00\.000Z/, 'the maintenance window timestamp is printed');
      assert.equal(read(dir, tools), TOOLS_SOURCE);
      assert.equal(read(dir, manifest), MANIFEST.replace('ANYONE_ANONYMOUS', 'MYSELF'), 'nothing else in the manifest changes');
      assert.equal(JSON.parse(read(dir, MARKER)).environment, env.toUpperCase());
      assert.equal(activeMaintenance(dir), env);

      end(env, dir);
      assert.equal(read(dir, manifest), MANIFEST, 'the manifest is back, byte for byte');
      assert.ok(!fs.existsSync(path.join(dir, tools)) && !fs.existsSync(path.join(dir, MARKER)));
      assert.match(end(env, dir).join(' '), /nothing to clean up/, 'ending twice is harmless');
    } finally { cleanup(dir); }
  }
  assert.match(start('prod', project(), new Date()).join('\n'), /never deployed|typed PROD/, 'PROD says it is push only');
});

test('uncommitted manifest edits made while maintenance mode is on survive end', () => {
  const dir = project();
  try {
    start('dev', dir);
    const edited = read(dir, manifest).replace('"timeZone": "Europe/Berlin"', '"timeZone": "Europe/Berlin",\n  "exceptionLogging": "STACKDRIVER"');
    fs.writeFileSync(path.join(dir, manifest), edited);
    end('dev', dir);
    assert.equal(read(dir, manifest), edited.replace('MYSELF', 'ANYONE_ANONYMOUS'));
  } finally { cleanup(dir); }
});

test('start and end refuse to overwrite, delete or mix up anything they did not write', () => {
  const dir = project();
  try {
    fs.writeFileSync(path.join(dir, tools), '// my own tools\n');
    assert.throws(() => start('dev', dir), /already exists/);
    assert.equal(read(dir, manifest), MANIFEST, 'nothing was changed');
    assert.ok(!fs.existsSync(path.join(dir, MARKER)));
    fs.rmSync(path.join(dir, tools));

    assert.throws(() => start('staging', dir), /Usage/);
    start('prod', dir);
    assert.throws(() => start('prod', dir), /already on/);
    assert.throws(() => start('dev', dir), /already on/);
    assert.throws(() => end('dev', dir), /on for PROD, not DEV/, 'a run is ended by its own environment');
    fs.appendFileSync(path.join(dir, tools), '// edited\n');
    assert.throws(() => end('prod', dir), /left alone/);
    assert.ok(fs.existsSync(path.join(dir, tools)) && fs.existsSync(path.join(dir, MARKER)), 'a changed file is kept');
  } finally { cleanup(dir); }
});

test('start refuses a project that is not plainly the requested environment', () => {
  for (const [env, file, content, expected] of [
    ['dev', '.clasp.dev.json', JSON.stringify({ environment: 'PROD', scriptId: 'X', rootDir: 'src' }), /"environment": "DEV"/],
    ['dev', '.clasp.dev.json', JSON.stringify({ environment: 'DEV', scriptId: 'FAKEPROD', rootDir: 'src' }), /same scriptId/],
    ['prod', '.clasp.prod.json', JSON.stringify({ environment: 'DEV', scriptId: 'X', rootDir: 'src' }), /"environment": "PROD"/],
    ['prod', '.clasp.prod.json', JSON.stringify({ environment: 'PROD', scriptId: 'FAKEDEV', rootDir: 'src' }), /same scriptId/],
    ['prod', '.clasp.prod.json', '{', /not valid JSON/],
  ]) {
    const dir = project();
    try {
      fs.writeFileSync(path.join(dir, file), content);
      assert.throws(() => start(env, dir), expected);
      assert.equal(read(dir, manifest), MANIFEST);
      assert.ok(!fs.existsSync(path.join(dir, tools)) && !fs.existsSync(path.join(dir, MARKER)));
    } finally { cleanup(dir); }
  }
});

test('start applies the push checks to both configs, and a refusal leaves the manifest and EditorTools untouched', () => {
  const dev = { environment: 'DEV', scriptId: 'FAKEDEV', rootDir: 'src' };
  const prod = { environment: 'PROD', scriptId: 'FAKEPROD', rootDir: 'src' };
  for (const [env, files, expected] of [
    ['dev', { 'dev': { ...dev, deploymentId: 'D1' }, 'prod': { ...prod, deploymentId: 'D1' } }, /share the same deploymentId/],
    ['prod', { 'dev': { ...dev, scriptId: 'FAKEPROD' } }, /same scriptId/],
    ['prod', { 'dev': { ...dev, rootDir: 'other' } }, /\.clasp\.dev\.json must use "rootDir": "src"/], // the other config counts too
    ['dev', { 'prod': { ...prod, environment: 'DEV' } }, /\.clasp\.prod\.json must contain "environment": "PROD"/],
    ['dev', { 'dev': null }, /\.clasp\.dev\.json must hold a JSON object/],
    ['dev', { 'dev': [] }, /must hold a JSON object/],
    ['prod', { 'prod': 'PROD' }, /\.clasp\.prod\.json must hold a JSON object/],
    ['prod', { 'dev': null }, /\.clasp\.dev\.json must hold a JSON object/],
    ['dev', { 'dev': { ...dev, scriptId: ' ' } }, /\.clasp\.dev\.json has no scriptId/],
    ['prod', { 'prod': undefined }, /\.clasp\.prod\.json not found/],
  ]) {
    const dir = project();
    try {
      for (const [name, value] of Object.entries(files)) {
        const file = path.join(dir, `.clasp.${name}.json`);
        if (value === undefined) fs.rmSync(file);
        else fs.writeFileSync(file, JSON.stringify(value));
      }
      assert.throws(() => start(env, dir), expected);
      assert.equal(read(dir, manifest), MANIFEST, 'manifest unchanged');
      assert.ok(!fs.existsSync(path.join(dir, tools)) && !fs.existsSync(path.join(dir, MARKER)), 'no EditorTools.js and no marker');
    } finally { cleanup(dir); }
  }
  const dir = project();
  try {
    fs.rmSync(path.join(dir, '.clasp.prod.json'));
    fs.writeFileSync(path.join(dir, '.clasp.dev.json'), JSON.stringify({ ...dev, deploymentId: 'D1' }));
    assert.ok(start('dev', dir).length, 'a valid config without its counterpart still starts');
  } finally { cleanup(dir); }
});

test('while maintenance mode is on, clasp-env allows a push to that environment only: nothing else, and never a deployment', () => {
  const dir = project();
  try {
    for (const entry of ['scripts', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    const run = (env, action) => {
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, action], { cwd: dir, encoding: 'utf8' });
      return { status: result.status, output: result.stderr + result.stdout };
    };
    for (const [on, other, reaches] of [['dev', 'prod', /no personal clasp credentials/], ['prod', 'dev', /no PROD clasp credentials/]]) {
      start(on, dir);
      for (const [env, action] of [[other, 'push'], [other, 'deploy'], [on, 'deploy']]) {
        const result = run(env, action);
        assert.equal(result.status, 1, `${on} maintenance: ${env} ${action}`);
        assert.match(result.output, new RegExp(`${on.toUpperCase()} maintenance mode is on: only "npm run push:${on}"`), `${on}: ${env} ${action}`);
        assert.doesNotMatch(result.output, /PRODUCTION|clasp account/, 'stops before anything else');
      }
      const push = run(on, 'push');
      assert.doesNotMatch(push.output, /maintenance mode is on/, `a ${on} push passes the maintenance guard`);
      assert.match(push.output, reaches, 'and reaches the usual login check, which stops it here');
      end(on, dir);
      assert.doesNotMatch(run(other, 'push').output, /maintenance mode is on/, 'the guard is gone after end');
    }

    fs.writeFileSync(path.join(dir, MARKER), '{');
    for (const [env, action] of [['dev', 'push'], ['prod', 'push'], ['dev', 'deploy']]) assert.match(run(env, action).output, /\.maintenance\.json is damaged/, 'a damaged marker fails closed');
  } finally { cleanup(dir); }
});

test('during PROD maintenance only the two files written by start may be uncommitted', () => {
  const dir = project();
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  try {
    fs.writeFileSync(path.join(dir, '.gitignore'), MARKER + '\n'); // as in the real repository
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'release');
    assert.equal(onlyMaintenanceChanges(dir), false, 'a clean tree has no maintenance changes');
    start('prod', dir);
    assert.equal(onlyMaintenanceChanges(dir), true);

    fs.writeFileSync(path.join(dir, 'src', 'backend', 'Other.js'), 'const x = 1;\n');
    assert.equal(onlyMaintenanceChanges(dir), false, 'other uncommitted code is refused');
    fs.rmSync(path.join(dir, 'src', 'backend', 'Other.js'));
    assert.equal(onlyMaintenanceChanges(dir), true);

    fs.appendFileSync(path.join(dir, tools), '// extra\n');
    assert.equal(onlyMaintenanceChanges(dir), false, 'an edited tools file is refused');
    fs.writeFileSync(path.join(dir, tools), TOOLS_SOURCE);
    assert.equal(onlyMaintenanceChanges(dir), true);

    fs.writeFileSync(path.join(dir, manifest), read(dir, manifest).replace('"timeZone": "Europe/Berlin"', '"timeZone": "UTC"'));
    assert.equal(onlyMaintenanceChanges(dir), false, 'a manifest changed in any way but access is refused');
  } finally { cleanup(dir); }
});

test('nothing in the maintenance scripts pushes, deploys or runs clasp or Git writes', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts', 'maintenance.js'), 'utf8');
  assert.deepEqual([...source.matchAll(/spawnSync\(([^,]+),/g)].map((match) => match[1]), ["'git'"], 'the only program it runs is Git');
  assert.doesNotMatch(source, /node_modules|@google/, 'it never runs clasp');
  assert.deepEqual([...source.matchAll(/run\(\['(\w+)'/g)].map((match) => match[1]), ['status', 'show'], 'Git is only read');
  assert.match(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'), /"engines": \{\s*"node": ">=22"\s*\}/);
});
