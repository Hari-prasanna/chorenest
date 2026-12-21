'use strict';

// Security regression tests for the signed-in V1 model: what the browser can reach, what it can learn, and what it
// can write. Identity always comes from a server-signed session, never from the request.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { DEV_SPREADSHEET_ID, PROD_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain } = require('./support/appsScript');
const { asSignedIn } = require('./support/appsScript');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const WRAPPERS = 'EditorTools.js';
const backendFiles = () => fs.readdirSync(path.join(ROOT, 'src', 'backend')).filter((f) => f.endsWith('.js'));
const declared = (source) => [...source.matchAll(/^function ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]);
// google.script.run can call every top-level function whose name does not end in an underscore.
const browserCallable = (files) => files.flatMap((file) => declared(read(`src/backend/${file}`))).filter((name) => !name.endsWith('_')).sort();

const NOW = new Date('2026-01-13T12:00:00Z'); // the fixture turn (Sam's, covered by Alex) is open
const ALL_SHEETS = ['ROOMMATES', 'ROTATION', 'CLEANING_LOGS', 'SWAPS', 'VACATIONS', 'MESSAGES'];

function database({ marker = 'DEV', sheets = {}, ...options } = {}) {
  const values = Object.fromEntries(ALL_SHEETS.map((name) => [name, fixtureSheet(name)]));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker, sheets: { ...values, ...sheets }, ...options });
}

function webApp(spreadsheet, { environment = 'DEV', ...options } = {}) {
  return loadProject({
    properties: { ENVIRONMENT: environment, SPREADSHEET_ID: DEV_SPREADSHEET_ID },
    spreadsheets: [spreadsheet],
    now: NOW,
    maintenance: false,
    ...options,
  });
}

const schedule = (project) => plain(project.get('getRotationSchedule')(asSignedIn(project)));
const mark = (project, request) => plain(project.get('markCleaned')(asSignedIn(project, request)));
const claimFor = (project, overrides = {}) => {
  const { current } = schedule(project);
  return { roommate_id: current.assignee.roommate_id, rotation_id: current.rotation_id, due_at: current.due_at, ...overrides };
};

// What the browser can reach

test('the browser can call exactly the page and sign-in functions; maintenance logic is private', () => {
  const files = backendFiles().filter((file) => file !== WRAPPERS);
  // Sign-in, password change and sign-out; then the schedule, cleaning and vacations, each behind a session.
  assert.deepEqual(browserCallable(files), [
    'acceptSwap', 'adminAddRoommate', 'adminChangeRole', 'adminCreateInvitation', 'adminDisableSignIn', 'adminEndSessions', 'adminHealthCheck', 'adminLinkTelegramChat', 'adminListAccounts', 'adminListFeedback', 'adminMonitoringSummary', 'adminProvisionAccount', 'adminResetSignIn', 'adminSetFeedbackStatus',
    'attachCleaningPhoto', 'cancelRentPayment', 'cancelSwap', 'cancelVacation', 'changePassword', 'checkTelegramPairing', 'completePasswordReset', 'confirmTelegramPairing', 'declineSwap', 'deleteCleaningPhoto', 'dismissWelcome', 'doGet', 'endVacation', 'exportCleaningHistory', 'getCleaningPhoto', 'getLeaderboard', 'getMemberProfile', 'getRentOverview', 'getRotationSchedule', 'listCleaningHistory', 'listRentPayments', 'listRentStatuses', 'listSwaps', 'listVacations',
    'markCleaned', 'registerWithInvitation', 'requestPasswordReset', 'requestSwap', 'runFridayReminder', 'runRentReminder', 'saveVacation', 'setMyAvatar', 'setRentStatus', 'signIn', 'signOut', 'startTelegramPairing', 'submitFeedback', 'submitRentPayment', 'updateVacation', 'verifyPasswordReset',
  ]);
  for (const file of backendFiles()) {
    assert.doesNotMatch(read(`src/backend/${file}`), /^(const|let|var) [A-Za-z0-9]+ = (async )?(function|\()/m, `${file}: functions must be declarations`);
  }

  const project = loadProject();
  for (const helper of ['setupDatabase_', 'diagnoseDatabase_', 'onboardRoommate_', 'resolveOverdueTurn_', 'createAccount_', 'resetAccountPassword_', 'setupPhotoFolder_', 'assertMaintenanceAllowed_']) {
    assert.equal(typeof project.get(helper), 'function', helper);
  }
  for (const [file, source] of [...backendFiles().map((f) => [f, read(`src/backend/${f}`)])]) {
    if (file === WRAPPERS) continue;
    assert.doesNotMatch(source, /^function (setupDatabase|diagnoseDatabase|onboardRoommate|resolveOverdueTurn|createAccount|resetAccountPassword|previewFridayReminder|installFridayReminder|removeFridayReminder|setupPhotoFolder)\(/m, `${file}: maintenance entry points must be private`);
  }
  for (const file of fs.readdirSync(path.join(ROOT, 'src', 'frontend'))) {
    assert.doesNotMatch(read(`src/frontend/${file}`), /setupDatabase|diagnoseDatabase|onboardRoommate|resolveOverdueTurn|createAccount|resetAccountPassword|previewFridayReminder|installFridayReminder|removeFridayReminder|setupPhotoFolder|runFridayReminder/, `${file}: the page never calls maintenance`);
  }
});

test('the separate admin projects are gone, and there is one web app project per environment', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'admin')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'targets.js')), false);
  const manifest = read('package.json');
  assert.doesNotMatch(manifest, /admin/i);
  assert.doesNotMatch(read('scripts/clasp-env.js'), /push-admin|admin/i);
  assert.doesNotMatch(read('.gitignore'), /admin|\.build/);
  assert.doesNotMatch(read('README.md'), /push-admin|admin project|dev-admin|prod-admin/i);
});

test('the temporary editor wrappers are ten one-line delegations, and only exist while the web app is owner-only', () => {
  const file = path.join(ROOT, 'src', 'backend', WRAPPERS);
  if (!fs.existsSync(file)) return; // deleted for release: nothing left to check
  const source = fs.readFileSync(file, 'utf8');
  assert.deepEqual(browserCallable([WRAPPERS]), ['createAccount', 'diagnoseDatabase', 'installFridayReminder', 'onboardRoommate', 'previewFridayReminder', 'removeFridayReminder', 'resetAccountPassword', 'resolveOverdueTurn', 'setupDatabase', 'setupPhotoFolder']);
  for (const name of ['setupDatabase', 'diagnoseDatabase', 'onboardRoommate', 'resolveOverdueTurn', 'createAccount', 'resetAccountPassword', 'previewFridayReminder', 'installFridayReminder', 'removeFridayReminder', 'setupPhotoFolder']) {
    assert.match(source, new RegExp(`function ${name}\\(\\) {\\n  return ${name}_\\(\\);\\n}`), name);
  }
  assert.match(source, /TEMPORARY/);
  const { webapp } = JSON.parse(read('src/appsscript.json'));
  assert.deepEqual(webapp, { executeAs: 'USER_DEPLOYING', access: 'MYSELF' }, 'wrappers must never coexist with a widened web app');
});

test('even while the wrappers exist, a browser caller is refused: closed window, no owner, nothing opened', () => {
  if (!fs.existsSync(path.join(ROOT, 'src', 'backend', WRAPPERS))) return;
  for (const [options, pattern] of [[{ maintenance: false }, /Maintenance is closed/], [{ activeUser: '' }, /only be run by the script owner/], [{ activeUser: 'roommate@example.com' }, /only be run by the script owner/]]) {
    const spreadsheet = database();
    const before = spreadsheet.snapshot();
    const project = webApp(spreadsheet, { maintenance: true, ...options });
    if (options.maintenance === false) project.properties.MAINTENANCE_UNTIL = undefined;
    for (const name of ['setupDatabase', 'diagnoseDatabase', 'onboardRoommate', 'resolveOverdueTurn', 'createAccount', 'resetAccountPassword', 'previewFridayReminder', 'installFridayReminder', 'removeFridayReminder', 'setupPhotoFolder']) assert.throws(() => project.get(name)(), pattern, name);
    assert.deepEqual(project.opened, []);
    assert.equal(spreadsheet.snapshot(), before);
  }
});

test('the push script refuses to ship the wrappers once access is widened, in either environment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-push-'));
  try {
    for (const entry of ['scripts', 'src', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    const config = (environment, scriptId) => fs.writeFileSync(path.join(dir, `.clasp.${environment.toLowerCase()}.json`), JSON.stringify({ environment, scriptId, rootDir: 'src' }));
    config('DEV', 'FAKEDEVDEVDEV');
    config('PROD', 'FAKEPRODPROD');
    const manifest = path.join(dir, 'src', 'appsscript.json');
    const wrappers = path.join(dir, 'src', 'backend', WRAPPERS);
    const run = (env) => {
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, 'push'], { cwd: dir, encoding: 'utf8' });
      return { status: result.status, output: result.stderr + result.stdout };
    };
    const setAccess = (access) => {
      const json = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      json.webapp.access = access;
      fs.writeFileSync(manifest, JSON.stringify(json));
    };
    // The scratch copy has no clasp, so a push that passes the guard stops with "clasp is not installed", offline.
    const stopsAtGuard = (output) => /EditorTools\.js/.test(output);

    fs.writeFileSync(wrappers, fs.existsSync(wrappers) ? fs.readFileSync(wrappers, 'utf8') : 'function setupDatabase() {}\n');
    setAccess('MYSELF');
    assert.equal(stopsAtGuard(run('dev').output), false, 'owner-only access may ship the wrappers');
    for (const access of ['ANYONE', 'ANYONE_ANONYMOUS', 'DOMAIN']) {
      setAccess(access);
      assert.equal(stopsAtGuard(run('dev').output), true, `DEV with ${access}`);
      assert.equal(run('dev').status, 1);
    }
    const json = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    json.webapp = { executeAs: 'USER_ACCESSING', access: 'MYSELF' };
    fs.writeFileSync(manifest, JSON.stringify(json));
    assert.equal(stopsAtGuard(run('dev').output), true, 'running as the visitor is refused too');

    fs.rmSync(wrappers);
    setAccess('ANYONE');
    json.webapp = { executeAs: 'USER_DEPLOYING', access: 'ANYONE' };
    fs.writeFileSync(manifest, JSON.stringify(json));
    assert.equal(stopsAtGuard(run('dev').output), false, 'with the wrappers deleted, access can be widened');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PROD never deploys the wrappers, and push:prod is the maintenance path: HEAD only, clean tree, confirmation, no deployment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-prod-'));
  try {
    for (const entry of ['scripts', 'src', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    for (const environment of ['DEV', 'PROD']) {
      fs.writeFileSync(path.join(dir, `.clasp.${environment.toLowerCase()}.json`), JSON.stringify({ environment, scriptId: `FAKE${environment}${environment}`, rootDir: 'src' }));
    }
    fs.writeFileSync(path.join(dir, 'src', 'backend', WRAPPERS), 'function setupDatabase() {}\n');
    // As on a PROD maintenance branch (see README): the scratch copy's manifest is made owner-only, whatever the release manifest says.
    const manifest = path.join(dir, 'src', 'appsscript.json');
    const json = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    json.webapp = { executeAs: 'USER_DEPLOYING', access: 'MYSELF' };
    fs.writeFileSync(manifest, JSON.stringify(json));
    const run = (env, action) => {
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, action], { cwd: dir, encoding: 'utf8' });
      return { status: result.status, output: result.stderr + result.stdout };
    };
    // The manifest is owner-only (MYSELF), which still does not let PROD deploy them.
    const deploy = run('prod', 'deploy');
    assert.equal(deploy.status, 1);
    assert.match(deploy.output, /must not be deployed to PROD/);
    assert.match(deploy.output, /push:prod/);
    // A PROD push passes the wrapper guard (it never deploys) and goes on to the personal-login check.
    const push = run('prod', 'push');
    assert.doesNotMatch(push.output, /EditorTools\.js/);
    assert.match(push.output, /no PROD clasp credentials/);
    // DEV is unchanged: owner-only access may still deploy the wrappers.
    assert.doesNotMatch(run('dev', 'deploy').output, /must not be deployed to PROD/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const script = read('scripts/clasp-env.js');
  assert.match(read('package.json'), /"push:prod": "node scripts\/clasp-env\.js prod push"/);
  assert.match(script, /if \(\(action === 'deploy' \|\| env === 'prod'\) && dirty\) fail\(`[^`]*requires a clean working tree/, 'PROD push needs a clean tree');
  assert.match(script, /if \(env === 'prod'\) \{\s*if \(!\(await confirmProd\(config, action, login\.email(, commit)?\)\)\)/, 'PROD push needs the typed confirmation');
  assert.match(script, /runClasp\(env, \['push', '--force'\]\);\s*if \(action === 'push'\) return;/, 'push returns before any deploy call');
  assert.doesNotMatch(script.split("if (action === 'push') return;")[0], /\['deploy'/, 'no deploy call before the push-only return');
});

test('deployment access: the web app runs as the deployer; the public login page (ANYONE_ANONYMOUS) is the release setting, owner-only whenever the editor wrappers exist', () => {
  const { webapp } = JSON.parse(read('src/appsscript.json'));
  assert.equal(webapp.executeAs, 'USER_DEPLOYING', 'never as the visitor');
  assert.deepEqual(Object.keys(webapp).sort(), ['access', 'executeAs']);
  // The release is public on purpose: the page is only a login screen, and every household call needs a session (see
  // authorization.test.js). Anything wider or different, such as ANYONE or DOMAIN, still fails here.
  assert.ok(['ANYONE_ANONYMOUS', 'MYSELF'].includes(webapp.access), `unexpected access: ${webapp.access}`);
  if (fs.existsSync(path.join(ROOT, 'src', 'backend', WRAPPERS))) assert.equal(webapp.access, 'MYSELF', 'the editor wrappers are only allowed while the web app is owner-only');
});

test('a visitor without a session gets no household data from any browser-callable function', () => {
  const project = webApp(database());
  // The page itself holds no household data: the frontend files contain no roommate names or dates (see frontend.test.js).
  for (const name of ['getRotationSchedule', 'listCleaningHistory', 'getLeaderboard', 'getMemberProfile', 'getCleaningPhoto', 'listVacations', 'listSwaps', 'adminListAccounts']) {
    const result = plain(project.get(name)({ token: '', roommate_id: FIXTURES.ROOMMATES[0].roommate_id, log_id: 'x', period: 'all' }));
    assert.equal(result.ok, false, name);
    assert.ok(['UNAUTHENTICATED', 'INVALID_REQUEST'].includes(result.error.code), `${name}: ${result.error.code}`);
    assert.doesNotMatch(JSON.stringify(result), /Example|@example\.com|ALX-|pbkdf2/, `${name}: nothing about the household`);
  }
});

// Minimal information

test('the schedule response contains only what the page needs', () => {
  const project = webApp(database());
  const result = schedule(project);
  assert.deepEqual(Object.keys(result).sort(), ['current', 'generated_at', 'ok', 'roommates', 'upcoming', 'vacations', 'viewer']);
  assert.deepEqual(result.vacations, plain(project.get('listVacations')(asSignedIn(project))).vacations, 'exactly what listVacations gives the same roommate, nothing more');
  assert.deepEqual(Object.keys(result.viewer).sort(), ['must_change_password', 'name', 'role', 'roommate_id', 'telegram_connected', 'telegram_required', 'welcome_dismissed']);
  const turnKeys = ['assignee', 'due_at', 'opens_at', 'owner', 'rotation_id', 'skipped', 'swap_id', 'vacation_conflict_id', 'weekend_starts_at'];
  assert.deepEqual(Object.keys(result.current).sort(), [...turnKeys, 'status'].sort());
  for (const turn of result.upcoming) assert.deepEqual(Object.keys(turn).sort(), turnKeys);
  const people = [result.current.owner, result.current.assignee, ...result.upcoming.flatMap((t) => [t.owner, t.assignee, ...t.skipped])];
  for (const person of people) assert.deepEqual(Object.keys(person).sort(), ['name', 'roommate_id']);
  for (const roommate of result.roommates) assert.deepEqual(Object.keys(roommate).sort(), ['avatar', 'name', 'roommate_id'], 'the household list also carries the chosen avatar ID');

  const json = JSON.stringify(result);
  for (const roommate of FIXTURES.ROOMMATES) assert.equal(json.includes(roommate.email) || json.includes(roommate.member_code) || json.includes(roommate.telegram_username || '\u0000'), false);
  assert.doesNotMatch(json, /DEV|PROD|SPREADSHEET|ENVIRONMENT|log_id|created_at/);
});

test('DEV tells the page why a session was refused, from a fixed list; PROD never does', () => {
  const refused = (project, token) => plain(project.get('getRotationSchedule')({ token }));
  const dev = webApp(database());
  const good = asSignedIn(dev).token;
  assert.equal(refused(dev, 'v1.abc.def').error.reason, 'bad signature');
  assert.equal(refused(dev, '').error.reason, 'no session token');
  assert.equal(refused(webApp(database({ sheets: { ROOMMATES: [fixtureSheet('ROOMMATES')[0]] } })), good).error.reason, 'account unavailable');
  const later = webApp(database(), { now: new Date(NOW.getTime() + 62 * 24 * 60 * 60 * 1000) });
  assert.equal(refused(later, good).error.reason, 'inactive');
  const prod = webApp(database(), { environment: 'PROD' });
  assert.equal('reason' in refused(prod, 'v1.abc.def').error, false);
});

test('every failure shows a fixed message by code, and no internal detail ever reaches the browser', () => {
  const secret = 'Service Spreadsheets failed at row 9 of 1AbC-secret';
  const broken = database();
  broken.getSheetByName('ROTATION').getDataRange = () => {
    throw new Error(secret);
  };
  const duplicatePosition = fixtureSheet('ROTATION').map((row, i) => (i > 1 ? row.map((v, j) => (j === 1 ? 1 : v)) : row));
  const extraColumn = fixtureSheet('SWAPS').map((row, i) => [...row, i === 0 ? 'due_date' : '']);
  const headerOnly = (name) => [fixtureSheet(name)[0]];

  const reads = [
    ['CONFIG_INVALID', webApp(database(), { environment: 'staging' })],
    ['DATABASE_NOT_SET_UP', webApp(database({ marker: null }))],
    ['DATABASE_ENVIRONMENT_MISMATCH', webApp(database({ marker: 'PROD' }))],
    ['TIMEZONE_MISMATCH', webApp(database({ timeZone: 'America/Los_Angeles' }))],
    ['SCHEMA_INVALID', webApp(database({ sheets: { SWAPS: extraColumn } }))],
    ['ROTATION_EMPTY', webApp(database({ sheets: { ROTATION: headerOnly('ROTATION'), CLEANING_LOGS: headerOnly('CLEANING_LOGS'), SWAPS: headerOnly('SWAPS') } }))],
    ['UNAUTHENTICATED', webApp(database({ sheets: { ROOMMATES: headerOnly('ROOMMATES') } }))],
    ['ROTATION_DATA_INVALID', webApp(database({ sheets: { ROTATION: duplicatePosition } }))],
    ['INTERNAL_ERROR', webApp(broken)],
  ];
  const messages = webApp(database()).get('PUBLIC_ERROR_MESSAGES');
  const leak = /secret|row 9|Spreadsheet|[0-9a-f]{8}-[0-9a-f]{4}-|ROOMMATES|ROTATION|SWAPS|column|position|due_date|staging|America/;
  for (const [code, project] of reads) {
    const result = schedule(project);
    // Only a data problem after a valid sign-in also says who is signed in.
    assert.deepEqual(Object.keys(result).filter((key) => key !== 'viewer'), ['ok', 'error'], code);
    assert.equal('viewer' in result, code === 'ROTATION_DATA_INVALID' || code === 'ROTATION_EMPTY', code);
    const { request_id: reference, reason, ...error } = result.error; // a server fault also carries its request reference; DEV adds a short reason to a refused session
    assert.ok(reason === undefined || (code === 'UNAUTHENTICATED' && /^[a-z ]{1,30}$/.test(reason)), code);
    assert.ok(reference === undefined || /^[0-9a-f]{12}$/.test(reference), code);
    assert.deepEqual({ ok: result.ok, error }, { ok: false, error: { code, message: messages[code] } }, code);
    assert.doesNotMatch(result.error.message, leak, code);
  }

  const writing = webApp(database());
  const failingWrite = database();
  failingWrite.getSheetByName('CLEANING_LOGS').appendRow = () => {
    throw new Error(secret);
  };
  const base = claimFor(writing);
  const writes = [
    ['INVALID_REQUEST', webApp(database()), null],
    ['NOT_YOUR_TURN', webApp(database()), { ...base, roommate_id: FIXTURES.ROOMMATES[2].roommate_id }],
    ['STALE_TURN', webApp(database()), { ...base, rotation_id: FIXTURES.ROTATION[0].rotation_id }],
    ['WRITE_FAILED', webApp(failingWrite), base],
    ['BUSY', webApp(database(), { lock: { events: [], held: false, deny: true } }), base],
  ];
  for (const [code, project, request] of writes) {
    const result = mark(project, request);
    const { request_id: reference, ...error } = result.error;
    assert.ok(reference === undefined || /^[0-9a-f]{12}$/.test(reference), code);
    assert.deepEqual({ ok: result.ok, error }, { ok: false, error: { code, message: messages[code] } }, code);
    assert.doesNotMatch(result.error.message, leak, code);
  }
});

test('an unknown error code can never reach the browser, and every browser-reachable code has a public message', () => {
  const project = webApp(database());
  const apiError = project.get('apiError_');
  const unknown = plain(apiError({ code: 'SOMETHING_NEW', message: 'internal 1AbC-secret' }, 'INTERNAL_ERROR'));
  assert.deepEqual(unknown, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Try again later.' } });
  assert.deepEqual(plain(apiError(null, 'ROTATION_DATA_INVALID')).error.code, 'ROTATION_DATA_INVALID');
  assert.deepEqual(plain(apiError({ code: '__proto__' }, 'INTERNAL_ERROR')).error.code, 'INTERNAL_ERROR');

  const messages = project.get('PUBLIC_ERROR_MESSAGES');
  // Only maintenance code, which the browser cannot call, uses the other codes.
  const maintenanceOnly = ['MAINTENANCE_CLOSED', 'RESOLVE_INVALID', 'TURN_NOT_OVERDUE', 'RESOLVE_MISMATCH'];
  for (const file of backendFiles()) {
    for (const [, code] of read(`src/backend/${file}`).matchAll(/appError_\('([A-Z_]+)'/g)) {
      assert.ok(code in messages || maintenanceOnly.includes(code), `${file}: ${code} has no public message`);
    }
  }
});

// Every write is validated on the server

test('markCleaned accepts only the exact formats the page sends, and rejects everything else before locking', () => {
  const project = webApp(database());
  const good = asSignedIn(project, claimFor(project));
  const before = project.lock.events.length;
  const bad = [
    { ...good, roommate_id: 'has space' }, { ...good, roommate_id: FIXTURES.ROOMMATES[1].roommate_id }, { ...good, token: 5 }, { ...good, token: ['a'] },
    { ...good, token: { toString: () => good.token } }, { ...good, rotation_id: '../etc' }, { ...good, rotation_id: ['a'] }, { rotation_id: good.rotation_id, due_at: good.due_at },
    { ...good, due_at: 'Jan 13 2026' }, { ...good, due_at: '2026-01-13' }, { ...good, due_at: '2026-01-11T23:00:00' }, { ...good, due_at: '2026-01-11T23:00:00+01:00' },
    { ...good, due_at: '2026-13-45T25:61:61Z' }, { ...good, due_at: 1768172400000 }, { ...good, due_at: null },
    { ...good, role: 'admin' }, { ...good, is_admin: true }, { ...good, constructor: 'x' }, { ...good, __proto__x: 1 },
    JSON.parse('{"token":"a","rotation_id":"b","due_at":"2026-01-11T23:00:00.000Z","__proto__":{"admin":true}}'),
    'x'.repeat(1e6), 12, true, [], [good], null, undefined,
  ];
  for (const request of bad) {
    const result = plain(project.get('markCleaned')(request)); // sent exactly as is
    assert.deepEqual(result.error.code, 'INVALID_REQUEST', String(JSON.stringify(request)).slice(0, 80));
  }
  assert.equal(project.lock.events.length, before, 'invalid requests never reach the lock or the Sheet');
});

test('claiming to be an admin, the owner or someone else grants nothing and writes nothing', () => {
  const spreadsheet = database();
  const project = webApp(spreadsheet);
  const good = claimFor(project); // { roommate_id: the assignee, ... }, signed in by the mark() helper
  const signed = asSignedIn(project, good);
  const before = spreadsheet.snapshot();
  // Other roommates' real sessions: still not their turn.
  for (const roommate_id of [FIXTURES.ROOMMATES[1].roommate_id, FIXTURES.ROOMMATES[3].roommate_id]) {
    assert.equal(mark(project, { ...good, roommate_id }).error.code, 'NOT_YOUR_TURN', roommate_id);
  }
  // Names with no account behind them cannot even get a session.
  for (const roommate_id of ['admin', 'owner', 'root', 'owner@example.com']) {
    assert.equal(mark(project, { ...good, roommate_id }).error.code, 'UNAUTHENTICATED', roommate_id);
  }
  // Adding a claim to a real session is refused outright.
  for (const claim of [{ roommate_id: FIXTURES.ROOMMATES[0].roommate_id }, { role: 'ADMIN' }, { is_admin: true }]) {
    assert.equal(plain(project.get('markCleaned')({ ...signed, ...claim })).error.code, 'INVALID_REQUEST');
  }
  // A token re-signed with a guessed secret is not a session.
  const [version, payload] = signed.token.split('.');
  assert.equal(plain(project.get('markCleaned')({ ...signed, token: version + '.' + payload + '.' + 'A'.repeat(43) })).error.code, 'UNAUTHENTICATED');
  assert.equal(spreadsheet.snapshot(), before);
  // The only identity the server acts on is the session's roommate, and only the current assignee may complete.
  assert.equal(plain(project.get('markCleaned')(signed)).ok, true);
});

test('the same request cannot be replayed to record a second cleaning', () => {
  const spreadsheet = database();
  const project = webApp(spreadsheet);
  const request = claimFor(project);
  assert.equal(mark(project, request).ok, true);
  const rows = spreadsheet.getSheetByName('CLEANING_LOGS').values.length;
  for (let i = 0; i < 5; i++) assert.equal(mark(project, request).ok, false);
  assert.equal(spreadsheet.getSheetByName('CLEANING_LOGS').values.length, rows);
});

test('a PROD web app cannot touch a DEV spreadsheet, and the reverse', () => {
  const dev = database();
  const prodOnDev = webApp(dev, { environment: 'PROD' });
  assert.equal(schedule(prodOnDev).error.code, 'DATABASE_ENVIRONMENT_MISMATCH');
  assert.equal(mark(prodOnDev, claimFor(webApp(database()))).error.code, 'DATABASE_ENVIRONMENT_MISMATCH');
  assert.equal(PROD_SPREADSHEET_ID === DEV_SPREADSHEET_ID, false);
});
