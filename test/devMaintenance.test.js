'use strict';

// DEV maintenance mode (database setup and diagnosis, photo folder) (scripts/dev-maintenance.js, guarded by scripts/clasp-env.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { MARKER, TOOLS_SOURCE, end, start } = require('../scripts/dev-maintenance');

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

test('start writes only the logging wrapper and changes only the manifest access; end restores both exactly', () => {
  const dir = project();
  try {
    const lines = start(dir, new Date('2026-01-13T12:00:00Z'));
    assert.match(lines.join('\n'), /npm run push:dev/);
    assert.match(lines.join('\n'), /2026-01-13T12:30:00\.000Z/, 'the maintenance window timestamp is printed');
    assert.equal(read(dir, tools), TOOLS_SOURCE);
    for (const helper of ['setupDatabase_', 'diagnoseDatabase_', 'setupPhotoFolder_', 'resetAccountPassword_', 'assertMaintenanceAllowed_']) assert.match(TOOLS_SOURCE, new RegExp(helper + '\\(\\)'));
    assert.deepEqual(TOOLS_SOURCE.match(/^function \w+/gm), ['function setupDatabaseLogged', 'function diagnoseDatabaseLogged', 'function setupPhotoFolderLogged', 'function resetAccountPasswordLogged', 'function mailCheckLogged']);
    assert.equal(read(dir, manifest), MANIFEST.replace('ANYONE_ANONYMOUS', 'MYSELF'), 'nothing else in the manifest changes');
    assert.ok(read(dir, manifest).includes('drive.file') && !/auth\/drive"/.test(read(dir, manifest)), 'scopes stay as they were');
    assert.ok(fs.existsSync(path.join(dir, MARKER)));

    end(dir);
    assert.equal(read(dir, manifest), MANIFEST, 'the manifest is back, byte for byte');
    assert.ok(!fs.existsSync(path.join(dir, tools)));
    assert.ok(!fs.existsSync(path.join(dir, MARKER)));
    assert.match(end(dir).join(' '), /nothing to clean up/, 'ending twice is harmless');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('uncommitted manifest edits made while maintenance mode is on survive end', () => {
  const dir = project();
  try {
    start(dir);
    const edited = read(dir, manifest).replace('"timeZone": "Europe/Berlin"', '"timeZone": "Europe/Berlin",\n  "exceptionLogging": "STACKDRIVER"');
    fs.writeFileSync(path.join(dir, manifest), edited);
    end(dir);
    assert.equal(read(dir, manifest), edited.replace('MYSELF', 'ANYONE_ANONYMOUS'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('start and end refuse to overwrite or delete anything they did not write', () => {
  const dir = project();
  try {
    fs.writeFileSync(path.join(dir, tools), '// my own tools\n');
    assert.throws(() => start(dir), /already exists/);
    assert.equal(read(dir, manifest), MANIFEST, 'nothing was changed');
    assert.ok(!fs.existsSync(path.join(dir, MARKER)));
    fs.rmSync(path.join(dir, tools));

    start(dir);
    assert.throws(() => start(dir), /already on/);
    fs.appendFileSync(path.join(dir, tools), '// edited\n');
    assert.throws(() => end(dir), /left alone/);
    assert.ok(fs.existsSync(path.join(dir, tools)), 'a changed file is kept');
    assert.ok(fs.existsSync(path.join(dir, MARKER)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('start refuses a project that is not plainly DEV', () => {
  for (const [file, content, expected] of [
    ['.clasp.dev.json', JSON.stringify({ environment: 'PROD', scriptId: 'X', rootDir: 'src' }), /"environment": "DEV"/],
    ['.clasp.dev.json', JSON.stringify({ environment: 'DEV', scriptId: 'FAKEPROD', rootDir: 'src' }), /same scriptId/],
    ['.clasp.dev.json', '{', /not valid JSON/],
  ]) {
    const dir = project();
    try {
      fs.writeFileSync(path.join(dir, file), content);
      assert.throws(() => start(dir), expected);
      assert.equal(read(dir, manifest), MANIFEST);
      assert.ok(!fs.existsSync(path.join(dir, tools)));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('while maintenance mode is on, clasp-env allows a DEV push only: no PROD operation, no deployment', () => {
  const dir = project();
  try {
    for (const entry of ['scripts', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    start(dir);
    const run = (env, action) => {
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, action], { cwd: dir, encoding: 'utf8' });
      return { status: result.status, output: result.stderr + result.stdout };
    };
    for (const [env, action] of [['prod', 'push'], ['prod', 'deploy'], ['dev', 'deploy']]) {
      const result = run(env, action);
      assert.equal(result.status, 1, `${env} ${action}`);
      assert.match(result.output, /maintenance mode is on: only "npm run push:dev"/, `${env} ${action}`);
      assert.doesNotMatch(result.output, /PRODUCTION|clasp account/, 'stops before anything else');
    }
    const push = run('dev', 'push');
    assert.doesNotMatch(push.output, /maintenance mode is on/, 'a DEV push passes this guard');
    assert.match(push.output, /no personal clasp credentials/, 'and reaches the usual login check, which stops it here');

    end(dir);
    assert.doesNotMatch(run('prod', 'push').output, /maintenance mode is on/, 'the guard is gone after end');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
