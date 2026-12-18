'use strict';

// Monitoring persistence (MonitorStore.js): the EVENTS, HOURLY and ACTIVITY sheets of the separate monitoring
// spreadsheet, the hourly cache buckets behind the last two, environment isolation, the storm cap, retention, and the
// rule that a monitoring failure never changes what an operation returns.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_MONITOR_ID, DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');

const at = (time) => new Date('2026-01-13T' + time + ':00Z');
const NOW = at('12:10');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN, Sam a ROOMMATE
const SHEETS = Object.keys(FIXTURES);
const SECRET_TEXT = 'my-private-feedback-text-9f3a';
const PASSWORD = 'correct horse battery';

function database({ without = [], password } = {}) {
  const sheets = Object.fromEntries(SHEETS.filter((name) => !without.includes(name)).map((name) => [name, fixtureSheet(name)]));
  if (password) {
    const headers = sheets.ROOMMATES[0];
    sheets.ROOMMATES.forEach((row, i) => {
      if (i > 0 && row[0] === ALEX) row[headers.indexOf('password_hash')] = password;
    });
  }
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}

/** One execution (one project) at `now`; projects that share `cache`, `db` and `monitor` are executions of one deployment. */
function app({ db = database(), monitor = new FakeSpreadsheet(DEV_MONITOR_ID), configure = true, now = NOW, cache, userLock, extra = {}, spreadsheets } = {}) {
  const properties = { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...(configure ? { MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID } : {}), ...extra };
  const project = loadProject({ properties, spreadsheets: spreadsheets || [db, monitor], now, maintenance: false, ...(cache !== undefined ? { cache } : {}), ...(userLock ? { userLock } : {}) });
  project.get('AUTH_SETTINGS').iterations = 10000;
  return { project, db, monitor };
}

const rows = (monitor, name) => {
  const sheet = monitor.getSheetByName(name);
  if (!sheet) return [];
  const [headers, ...data] = sheet.values;
  return data.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};
const everything = (project, monitor) => JSON.stringify(project.events) + project.logs.join('\n') + monitor.snapshot();
const isDate = (value) => Object.prototype.toString.call(value) === '[object Date]'; // the project's Dates are from another realm
const call = (project, name, request) => plain(project.get(name)(request));
const noReference = (result) => (result && result.error ? { ...result, error: Object.fromEntries(Object.entries(result.error).filter(([key]) => key !== 'request_id')) } : result); // each request has its own reference

const asSam = (project) => ({ token: sessionToken(project, SAM) });

/** A monitoring spreadsheet already marked for `environment`, with these rows (arrays) per sheet. */
function monitoringSheet({ environment = 'DEV', data = {}, id = DEV_MONITOR_ID } = {}) {
  const tables = app({ configure: false }).project.get('MONITOR_TABLES');
  const spreadsheet = new FakeSpreadsheet(id, { sheets: Object.fromEntries(Object.keys(tables).map((name) => [name, [[...tables[name]], ...(data[name] || [])]])) });
  spreadsheet.addDeveloperMetadata('chorenest_monitoring_environment', environment);
  return spreadsheet;
}
const rowOf = (project, table, values) => project.get('MONITOR_TABLES')[table].map((column) => (column in values ? values[column] : ''));

// ---------- EVENTS ----------

test('successful reads and polling never open the monitoring spreadsheet', () => {
  const { project, monitor } = app();
  const request = asSam(project);
  for (let i = 0; i < 5; i++) {
    assert.equal(call(project, 'listVacations', request).ok, true);
    assert.equal(call(project, 'getRotationSchedule', request).ok, true);
  }
  assert.ok(!project.opened.includes(DEV_MONITOR_ID));
  assert.equal(monitor.sheets.size, 0);
});

test('a server fault is stored in EVENTS with the request ID of its log record, and an empty spreadsheet is claimed for this environment', () => {
  const { project, monitor } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }) });
  call(project, 'submitFeedback', { ...asSam(project), category: 'bug', page: 'schedule', app_version: '1.1.0', message: SECRET_TEXT });
  const [record] = project.events.filter((event) => event.event === 'api');
  const [row, ...more] = rows(monitor, 'EVENTS');
  assert.equal(more.length, 0);
  assert.deepEqual([row.request_id, row.environment, row.severity, row.event, row.operation, row.outcome, row.error_code, row.service], [record.request_id, 'DEV', 'error', 'api', 'submitFeedback', 'error', 'DATABASE_NOT_SET_UP', 'sheets']);
  assert.ok(isDate(row.logged_at));
  assert.deepEqual([...monitor.sheets.keys()].sort(), ['ACTIVITY', 'EVENTS', 'HOURLY']);
  assert.deepEqual(monitor.getDeveloperMetadata().map((m) => [m.getKey(), m.getValue()]), [['chorenest_monitoring_environment', 'DEV']]);
  assert.doesNotMatch(everything(project, monitor), new RegExp(SECRET_TEXT));
});

test('authentication events are stored: sign-in, failed sign-ins, the lock-out and sign-out, never the username or password', () => {
  const hasher = loadProject({ properties: { ENVIRONMENT: 'DEV' }, maintenance: false });
  hasher.get('AUTH_SETTINGS').iterations = 10000;
  const { project, monitor } = app({ db: database({ password: hasher.get('hashPassword_')(PASSWORD) }) });
  const signed = call(project, 'signIn', { username: 'alex', password: PASSWORD });
  assert.equal(signed.ok, true);
  assert.equal(call(project, 'signOut', { token: signed.session.token }).ok, true);
  const attempts = project.get('AUTH_SETTINGS').lockAfterFailures;
  for (let i = 0; i < attempts; i++) assert.equal(call(project, 'signIn', { username: 'alex', password: 'WrongPassword-' + i }).error.code, 'LOGIN_FAILED');
  const events = rows(monitor, 'EVENTS');
  assert.deepEqual(events.slice(0, 2).map((r) => [r.operation, r.outcome, r.member_id]), [['signIn', 'ok', ALEX], ['signOut', 'ok', ALEX]]);
  assert.equal(events.filter((r) => r.error_code === 'LOGIN_FAILED').length, attempts);
  const locked = events.filter((r) => r.event === 'sign_in_locked');
  assert.deepEqual([locked.length, locked[0].member_id, locked[0].error_code], [1, ALEX, 'ACCOUNT_LOCKED']);
  assert.doesNotMatch(everything(project, monitor), /WrongPassword|correct horse|"alex"|alex@example|v1\./);
});

test('admin actions are stored with who did them, a plain refusal is not', () => {
  const { project, monitor } = app();
  assert.equal(call(project, 'adminEndSessions', { token: sessionToken(project, ALEX), roommate_id: SAM }).ok, true);
  assert.equal(call(project, 'adminListAccounts', { token: sessionToken(project, ALEX) }).ok, true, 'a read is not an action');
  assert.equal(call(project, 'adminChangeRole', { token: sessionToken(project, SAM), roommate_id: SAM, role: 'ADMIN' }).error.code, 'FORBIDDEN');
  assert.equal(call(project, 'adminEndSessions', { token: 'v1.forged.token', roommate_id: SAM }).error.code, 'UNAUTHENTICATED');
  assert.deepEqual(rows(monitor, 'EVENTS').map((r) => [r.operation, r.outcome, r.error_code, r.member_id]), [['adminEndSessions', 'ok', '', ALEX], ['adminChangeRole', 'error', 'FORBIDDEN', SAM]]);
});

test('at most 120 EVENTS rows are written per hour, then one marker row, and writing resumes in the next hour', () => {
  const cache = new Map();
  const monitor = monitoringSheet();
  const broken = () => app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor, cache });
  const first = broken();
  const token = sessionToken(first.project, SAM);
  for (let i = 0; i < 135; i++) first.project.get('listVacations')({ token });
  const events = rows(monitor, 'EVENTS');
  assert.equal(events.length, 121);
  assert.deepEqual([events[120].event, events[120].error_code], ['monitor_cap_reached', 'MONITOR_HOURLY_CAP']);
  assert.equal(first.project.events.filter((e) => e.event === 'api').length, 135, 'every call is still in the native log');
  const later = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor, cache, now: new Date(NOW.getTime() + HOUR) });
  later.project.get('listVacations')({ token: sessionToken(later.project, SAM) });
  assert.equal(rows(monitor, 'EVENTS').length, 122);
});

// ---------- HOURLY and ACTIVITY ----------

/** Calls in hour 12 by one execution, then returns the shared state for the executions that follow. */
function busyHour() {
  const cache = new Map();
  const db = database();
  const monitor = new FakeSpreadsheet(DEV_MONITOR_ID);
  const first = app({ db, monitor, cache, now: at('12:10') });
  const sam = asSam(first.project);
  for (let i = 0; i < 3; i++) call(first.project, 'listVacations', sam);
  call(first.project, 'getRotationSchedule', sam);
  call(first.project, 'getRotationSchedule', { token: 'v1.forged.token' });
  call(first.project, 'listVacations', { token: sessionToken(first.project, ALEX) });
  return { cache, db, monitor, first };
}

test('counting writes nothing to any Sheet: the counts wait in the cache until the hour is over', () => {
  const { cache, monitor, first } = busyHour();
  assert.ok(!first.project.opened.includes(DEV_MONITOR_ID));
  assert.equal(monitor.sheets.size, 0);
  const bucket = JSON.parse(cache.get('monitor-bucket-2026011312'));
  assert.deepEqual(bucket.ops.listVacations.slice(0, 3), [4, 0, 0]);
  assert.deepEqual(bucket.ops.getRotationSchedule.slice(0, 3), [2, 1, 0], 'a refusal is an error but not a fault');
  assert.equal(bucket.m[SAM][0], 4);
  assert.equal(bucket.m[ALEX][0], 1);
});

test('the first call of the next hour writes the finished hour once: HOURLY per operation, ACTIVITY per member', () => {
  const { cache, db, monitor } = busyHour();
  const next = app({ db, monitor, cache, now: at('13:05') });
  assert.equal(call(next.project, 'listVacations', asSam(next.project)).ok, true);
  const hourly = rows(monitor, 'HOURLY');
  assert.deepEqual(hourly.map((r) => [r.hour, r.environment, r.operation, r.calls, r.errors, r.faults, r.success_rate]), [
    [2026011312, 'DEV', 'getRotationSchedule', 2, 1, 0, 0.5],
    [2026011312, 'DEV', 'listVacations', 4, 0, 0, 1],
  ]);
  assert.ok(hourly.every((r) => r.hour_start.getTime() === at('12:00').getTime() && typeof r.avg_ms === 'number' && typeof r.max_ms === 'number' && r.max_ms >= 0));
  const activity = rows(monitor, 'ACTIVITY');
  assert.deepEqual(activity.map((r) => [r.hour, r.member_id, r.calls]).sort(), [[2026011312, ALEX, 1], [2026011312, SAM, 4]].sort());
  assert.ok(activity.every((r) => isDate(r.last_seen) && r.last_seen.getTime() >= at('12:00').getTime() && r.last_seen.getTime() < at('13:00').getTime()));
  assert.equal(cache.has('monitor-bucket-2026011312'), false, 'the finished hour is dropped from the cache');
  assert.equal(JSON.parse(cache.get('monitor-bucket-2026011313')).f, 0, 'and this hour does not flush again');
  assert.equal(rows(monitor, 'EVENTS').length, 0, 'polling and reads add no EVENTS rows');

  const again = app({ db, monitor, cache, now: at('13:30') });
  call(again.project, 'listVacations', asSam(again.project));
  assert.equal(rows(monitor, 'HOURLY').length, 2);
  assert.ok(!again.project.opened.includes(DEV_MONITOR_ID), 'the rest of the hour never opens the Sheet');
});

test('a flush writes all finished hours with one write per sheet, and reads each sheet\'s tail once', () => {
  const { cache, db, monitor } = busyHour();
  const later = app({ db, monitor, cache, now: at('13:05') });
  call(later.project, 'listVacations', asSam(later.project)); // writes hour 12 and creates the sheets
  cache.set('monitor-bucket-2026011312', JSON.stringify({ ops: { listVacations: [3, 0, 0, 30, 20] }, m: { [SAM]: [3, at('12:30').getTime()] }, f: 1, a: 0 }));
  cache.set('monitor-bucket-2026011311', JSON.stringify({ ops: { listVacations: [2, 0, 0, 20, 15], getRotationSchedule: [1, 0, 0, 10, 10] }, m: { [SAM]: [3, at('11:30').getTime()] }, f: 1, a: 0 }));
  cache.set('monitor-bucket-2026011314', JSON.stringify({ ops: {}, m: {}, f: 1, a: 0 }));

  const writes = { appendRow: 0, setValues: 0, reads: 0 };
  for (const name of ['HOURLY', 'ACTIVITY']) {
    const sheet = monitor.getSheetByName(name);
    const range = sheet.getRange.bind(sheet);
    const append = sheet.appendRow.bind(sheet);
    sheet.appendRow = (row) => (writes.appendRow++, append(row));
    sheet.getRange = (...position) => {
      const target = range(...position);
      return { getValues: () => (writes.reads++, target.getValues()), setValues: (data) => (writes.setValues++, target.setValues(data)) };
    };
  }
  const flushing = app({ db, monitor, cache, now: at('14:05') });
  call(flushing.project, 'listVacations', asSam(flushing.project));
  assert.deepEqual(writes, { appendRow: 0, setValues: 2, reads: 4 }, 'one write each for HOURLY and ACTIVITY, and a header check plus one tail read each');
  const written = (name) => rows(monitor, name).map((r) => [r.hour, r.operation || r.member_id]);
  assert.deepEqual(written('HOURLY').slice(2), [[2026011311, 'getRotationSchedule'], [2026011311, 'listVacations'], [2026011313, 'listVacations']], 'hours 11 and 13 are added, oldest first; hour 12 was already written and is skipped');
  assert.deepEqual(['11', '12', '13'].map((h) => cache.has('monitor-bucket-20260113' + h)), [false, false, false]);
});

test('a finished hour is never written twice: another flush holds the lock, or the cache entry comes back', () => {
  const { cache, db, monitor } = busyHour();
  const saved = cache.get('monitor-bucket-2026011312');

  const userLock = { held: true, deny: false, calls: 0 }; // another execution is flushing
  const blocked = app({ db, monitor, cache, userLock, now: at('13:05') });
  call(blocked.project, 'listVacations', asSam(blocked.project));
  assert.equal(monitor.sheets.size, 0, 'nothing was written while the lock was held');
  assert.equal(cache.has('monitor-bucket-2026011312'), true);
  assert.equal(JSON.parse(cache.get('monitor-bucket-2026011313')).a, at('13:05').getTime() + 10 * 60 * 1000, 'the retry waits ten minutes');

  const early = app({ db, monitor, cache, now: at('13:12') });
  call(early.project, 'listVacations', asSam(early.project));
  assert.equal(monitor.sheets.size, 0, 'too early to retry');

  const retry = app({ db, monitor, cache, now: at('13:20') });
  call(retry.project, 'listVacations', asSam(retry.project));
  const before = [rows(monitor, 'HOURLY').length, rows(monitor, 'ACTIVITY').length];
  assert.deepEqual(before, [2, 2]);

  cache.set('monitor-bucket-2026011312', saved); // the entry reappears (a lost removal, a retry)
  cache.set('monitor-bucket-2026011314', JSON.stringify({ ops: {}, m: {}, f: 1, a: 0 }));
  const duplicate = app({ db, monitor, cache, now: at('14:05') });
  call(duplicate.project, 'listVacations', asSam(duplicate.project));
  const hour12 = (name) => rows(monitor, name).filter((r) => r.hour === 2026011312).length;
  assert.deepEqual([hour12('HOURLY'), hour12('ACTIVITY')], before, 'the hour is already written, so it is skipped');
  assert.equal(rows(monitor, 'HOURLY').filter((r) => r.hour === 2026011313).length, 1, 'while the following hour is written normally');
  assert.equal(cache.has('monitor-bucket-2026011312'), false);
});

test('HOURLY and ACTIVITY rows older than 30 days are deleted when a flush writes, and the newest row is kept', () => {
  const cache = new Map();
  const { project } = app({ configure: false });
  const old = (days, table, extra) => rowOf(project, table, { hour_start: new Date(at('12:00').getTime() - days * DAY), hour: 1, ...extra });
  const monitor = monitoringSheet({ data: {
    HOURLY: [old(45, 'HOURLY', { operation: 'OLD45' }), old(31, 'HOURLY', { operation: 'OLD31' }), old(29, 'HOURLY', { operation: 'OLD29' })],
    ACTIVITY: [old(40, 'ACTIVITY', { member_id: 'old-40' }), old(2, 'ACTIVITY', { member_id: 'old-2' })],
    EVENTS: [rowOf(project, 'EVENTS', { logged_at: new Date(at('12:00').getTime() - 50 * DAY), event: 'OLD50' })],
  } });
  const db = database();
  const first = app({ db, monitor, cache, now: at('12:10') });
  call(first.project, 'listVacations', asSam(first.project));
  const next = app({ db, monitor, cache, now: at('13:05') });
  call(next.project, 'listVacations', asSam(next.project));
  assert.deepEqual(rows(monitor, 'HOURLY').map((r) => r.operation), ['OLD29', 'listVacations']);
  assert.deepEqual(rows(monitor, 'ACTIVITY').map((r) => r.member_id), ['old-2', SAM]);
  assert.equal(rows(monitor, 'EVENTS').length, 1, 'the newest row of a sheet is never deleted');
  assert.ok(cache.has('monitor-trimmed'), 'the next trim waits');
});

test('without a usable cache nothing is counted, nothing breaks, and events are still stored', () => {
  const { project, monitor } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), cache: null });
  const result = call(project, 'listVacations', asSam(project));
  assert.equal(result.error.code, 'DATABASE_NOT_SET_UP');
  assert.deepEqual(rows(monitor, 'HOURLY'), []);
  assert.equal(rows(monitor, 'EVENTS').length, 1);
});

test('buckets hold no names, tokens or content: only operation names, member IDs and numbers', () => {
  const { cache, first } = busyHour();
  call(first.project, 'submitFeedback', { ...asSam(first.project), category: 'bug', page: 'schedule', app_version: '1.1.0', message: SECRET_TEXT });
  const text = cache.get('monitor-bucket-2026011312');
  assert.doesNotMatch(text, new RegExp(SECRET_TEXT + '|v1\\.|Sam|Alex|@example'));
  assert.ok(text.length < 2000);
});

// ---------- environment isolation ----------

test('a monitoring spreadsheet that belongs to another environment is refused, and nothing is written to it', () => {
  const foreign = monitoringSheet({ environment: 'PROD' });
  const before = foreign.snapshot();
  const { project } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor: foreign });
  assert.equal(call(project, 'listVacations', asSam(project)).error.code, 'DATABASE_NOT_SET_UP', 'the API answer is unchanged');
  assert.equal(foreign.snapshot(), before);
  assert.equal(project.events.find((e) => e.event === 'monitor_unavailable').error_code, 'MONITOR_ENVIRONMENT_MISMATCH');

  const cache = new Map();
  const quiet = app({ monitor: foreign, cache, now: at('12:10') });
  call(quiet.project, 'listVacations', asSam(quiet.project));
  const next = app({ monitor: foreign, cache, now: at('13:05') });
  call(next.project, 'listVacations', asSam(next.project));
  assert.equal(foreign.snapshot(), before, 'a flush is refused as well');
  assert.equal(next.project.events.find((e) => e.event === 'monitor_unavailable').error_code, 'MONITOR_ENVIRONMENT_MISMATCH');
  assert.equal(cache.has('monitor-bucket-2026011312'), true, 'the counts are kept for a retry');
});

test('the household database is refused as a monitoring spreadsheet, by ID and by its environment marker', () => {
  const sameId = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), extra: { MONITOR_SPREADSHEET_ID: DEV_SPREADSHEET_ID } });
  const before = sameId.db.snapshot();
  call(sameId.project, 'listVacations', asSam(sameId.project));
  assert.equal(sameId.project.events.find((e) => e.event === 'monitor_unavailable').error_code, 'MONITOR_SAME_AS_DATABASE');
  assert.equal(sameId.db.snapshot(), before);

  const otherDatabase = new FakeSpreadsheet(DEV_MONITOR_ID, { marker: 'DEV', sheets: { ROOMMATES: fixtureSheet('ROOMMATES') } });
  const other = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor: otherDatabase });
  const snapshot = otherDatabase.snapshot();
  call(other.project, 'listVacations', asSam(other.project));
  assert.equal(other.project.events.find((e) => e.event === 'monitor_unavailable').error_code, 'MONITOR_IS_DATABASE');
  assert.equal(otherDatabase.snapshot(), snapshot);
});

test('a spreadsheet with foreign monitoring sheets or a changed header is never claimed or written to', () => {
  const unmarked = new FakeSpreadsheet(DEV_MONITOR_ID, { sheets: { HOURLY: [['something', 'else'], ['a', 'b']] } });
  const changed = monitoringSheet();
  changed.getSheetByName('EVENTS').values[0][0] = 'renamed';
  for (const [monitor, expected] of [[unmarked, 'MONITOR_NOT_EMPTY'], [changed, 'MONITOR_SCHEMA_INVALID']]) {
    const before = monitor.snapshot();
    const { project } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor });
    call(project, 'listVacations', asSam(project));
    assert.equal(project.events.find((e) => e.event === 'monitor_unavailable').error_code, expected);
    assert.equal(monitor.snapshot(), before);
  }
});

test('an unrelated populated spreadsheet is never claimed, while a new one with a blank sheet still is', () => {
  const populated = [
    ['a budget', { Budget: [['month', 'amount'], ['2026-01', 100]] }],
    ['a default sheet with data', { Sheet1: [['name'], ['Alex']] }],
    ['one cell only', { Notes: [['hello']] }],
  ];
  for (const [label, sheets] of populated) {
    const monitor = new FakeSpreadsheet(DEV_MONITOR_ID, { sheets });
    const before = monitor.snapshot();
    const { project } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor });
    call(project, 'listVacations', asSam(project));
    assert.equal(project.events.find((e) => e.event === 'monitor_unavailable').error_code, 'MONITOR_NOT_EMPTY', label);
    assert.equal(monitor.snapshot(), before, `${label}: nothing was added, and no marker was set`);
  }
  const fresh = new FakeSpreadsheet(DEV_MONITOR_ID, { sheets: { Sheet1: [] } });
  const { project } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor: fresh });
  call(project, 'listVacations', asSam(project));
  assert.equal(project.events.filter((e) => e.event === 'monitor_unavailable').length, 0);
  assert.deepEqual([...fresh.sheets.keys()].sort(), ['ACTIVITY', 'EVENTS', 'HOURLY', 'Sheet1']);
  assert.deepEqual(fresh.getDeveloperMetadata().map((m) => m.getKey()), ['chorenest_monitoring_environment']);
});

test('without MONITOR_SPREADSHEET_ID nothing is counted, nothing is opened and the log still has everything', () => {
  const { project, monitor } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), configure: false });
  call(project, 'listVacations', asSam(project));
  assert.equal(project.events.filter((e) => e.event === 'api')[0].error_code, 'DATABASE_NOT_SET_UP');
  assert.ok(!project.opened.includes(DEV_MONITOR_ID));
  assert.equal(monitor.sheets.size, 0);
  assert.equal(project.cache.size, 0);
  assert.equal(project.events.filter((e) => e.event === 'monitor_unavailable').length, 0);
});

// ---------- monitoring never interrupts the application ----------

test('a broken monitoring setup never changes what an API returns', () => {
  const failing = () => ({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }) });
  const request = (project) => noReference(call(project, 'submitFeedback', { ...asSam(project), category: 'bug', page: 'schedule', app_version: '1.1.0', message: 'hi' }));
  const reference = request(app({ ...failing(), configure: false }).project);
  assert.equal(reference.ok, false);

  const full = monitoringSheet();
  full.getSheetByName('EVENTS').appendRow = () => {
    throw new Error('quota exceeded');
  };
  const cases = {
    'the monitoring spreadsheet cannot be opened': () => app({ ...failing(), spreadsheets: [failing().db] }),
    'appending a row fails': () => app({ ...failing(), monitor: full }),
    'CacheService is unavailable': () => app({ ...failing(), cache: null }),
    'the configured ID is malformed': () => app({ ...failing(), extra: { MONITOR_SPREADSHEET_ID: 'not an id' } }),
  };
  for (const [name, make] of Object.entries(cases)) assert.deepEqual(request(make().project), reference, name);

  const { project } = app(failing());
  const lock = project.get('LockService');
  lock.getUserLock = () => {
    throw new Error('no user lock');
  };
  assert.deepEqual(request(project), reference, 'a lock that cannot be taken');

  const cache = new Map();
  const quiet = app({ cache, now: at('12:10') });
  call(quiet.project, 'listVacations', asSam(quiet.project));
  const next = app({ cache, monitor: full, now: at('13:05') });
  const hourly = full.getSheetByName('HOURLY');
  const range = hourly.getRange.bind(hourly);
  hourly.getRange = (...position) => ({ ...range(...position), setValues: () => {
    throw new Error('sheet is full');
  } });
  assert.equal(call(next.project, 'listVacations', asSam(next.project)).ok, true, 'a failing flush leaves the poll alone');
  assert.equal(cache.has('monitor-bucket-2026011312'), true);
  assert.equal(next.project.events.filter((e) => e.event === 'monitor_unavailable').length, 1);
});

test('recording never records itself', () => {
  const { project, monitor } = app({ monitor: monitoringSheet() });
  const sheet = monitor.getSheetByName('EVENTS');
  const original = sheet.appendRow.bind(sheet);
  sheet.appendRow = (row) => {
    project.get('monitorEvent_')('nested', { outcome: 'error', error_code: 'NESTED' }); // would loop forever without the guard
    original(row);
  };
  project.get('monitorEvent_')('outer', { outcome: 'error', error_code: 'OUTER' });
  assert.deepEqual(rows(monitor, 'EVENTS').map((r) => r.event), ['outer']);
});

// ---------- the reminder dry run ----------

test('a reminder dry run leaves no monitoring rows or counts, while a real run and a failed one are still recorded', () => {
  const chats = JSON.stringify(Object.fromEntries(FIXTURES.ROOMMATES.map((r, i) => [r.member_code, String(9100000000 + (i + 1) * 100)])));
  const live = { TELEGRAM_BOT_TOKEN: '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop', APP_URL: 'https://chorenest.example.com/app', RENT_TELEGRAM_CHATS: chats };
  const reminder = (properties) => {
    const monitor = new FakeSpreadsheet(DEV_MONITOR_ID);
    const ok = () => ({ getResponseCode: () => 200, getContentText: () => '{"ok":true}' });
    const project = loadProject({
      properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID, ...live, ...properties },
      spreadsheets: [database(), monitor], now: new Date('2026-01-16T08:30:00Z'), maintenance: true, urlFetch: ok,
    });
    project.get('installFridayReminder_')();
    const result = plain(project.get('runFridayReminder')({ triggerUid: project.triggers[0].uid }));
    return { result, monitor, project };
  };
  const dry = reminder({ TELEGRAM_DRY_RUN: '' });
  assert.equal(dry.result.dryRun, true);
  assert.equal(dry.monitor.sheets.size, 0, 'the monitoring spreadsheet is not even opened');
  assert.equal(dry.project.events.filter((e) => e.event === 'api' && e.operation === 'runFridayReminder').length, 1, 'the log line stays');

  const real = reminder({ TELEGRAM_DRY_RUN: 'false' });
  assert.equal(real.result.status, 'sent');
  assert.deepEqual(rows(real.monitor, 'EVENTS').map((r) => [r.operation, r.outcome]), [['runFridayReminder', 'ok']]);

  const failed = reminder({ TELEGRAM_DRY_RUN: 'false', TELEGRAM_BOT_TOKEN: '' });
  assert.equal(failed.result.ok, false);
  const stored = rows(failed.monitor, 'EVENTS');
  assert.ok(stored.length > 0 && stored.every((r) => r.operation === 'runFridayReminder' && r.outcome === 'error'), 'a failure is still recorded');
});

test('a reminder dry run writes nothing to the monitoring spreadsheet on any path, a live run and unreadable configuration still do', () => {
  const chats = JSON.stringify(Object.fromEntries(FIXTURES.ROOMMATES.map((r, i) => [r.member_code, String(9100000000 + (i + 1) * 100)])));
  const base = { TELEGRAM_BOT_TOKEN: '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop', APP_URL: 'https://chorenest.example.com/app', RENT_NOTIFICATIONS_ENABLED: 'true', RENT_TELEGRAM_CHATS: chats };
  const ok = () => ({ getResponseCode: () => 200, getContentText: () => '{"ok":true}' });
  const run = (kind, iso, { without = [], extra = {} } = {}) => {
    const monitor = new FakeSpreadsheet(DEV_MONITOR_ID);
    const project = loadProject({
      properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID, ...base, ...extra },
      spreadsheets: [database({ without }), monitor], now: new Date(iso), maintenance: true, urlFetch: ok,
    });
    const handler = kind === 'cleaning' ? 'runFridayReminder' : 'runRentReminder';
    project.get(kind === 'cleaning' ? 'installFridayReminder_' : 'installRentReminder_')();
    const result = plain(project.get(handler)({ triggerUid: project.triggers[0].uid }));
    return { result, monitor, handler, project, events: rows(monitor, 'EVENTS') };
  };
  // [kind, path, time, options, expected dry-run result check]
  const FRIDAY = '2026-01-16T08:30:00Z';
  const RENT_DAY = '2026-01-15T08:30:00Z';
  const paths = [
    ['cleaning', 'outside the window', '2026-01-16T05:00:00Z', {}, (r) => r.skipped === 'OUTSIDE_WINDOW'],
    ['cleaning', 'not a reminder day', '2026-01-14T08:30:00Z', {}, (r) => r.skipped === 'NOT_OVERDUE_DAY'],
    ['cleaning', 'no eligible recipient', FRIDAY, { extra: { RENT_TELEGRAM_CHATS: '{}' } }, (r) => r.dryRun === true],
    ['cleaning', 'successful dry run', FRIDAY, {}, (r) => r.dryRun === true],
    ['cleaning', 'failed dry run', FRIDAY, { without: ['ROTATION'] }, (r) => r.ok === false && r.error === 'REMINDER_NOT_BUILT'],
    ['rent', 'outside the window', '2026-01-15T05:00:00Z', {}, (r) => r.skipped === 'OUTSIDE_WINDOW'],
    ['rent', 'not a reminder day', '2026-01-14T08:30:00Z', {}, (r) => r.skipped === 'NOT_REMINDER_DAY'],
    ['rent', 'no eligible recipient', RENT_DAY, { extra: { RENT_TELEGRAM_CHATS: '{}' } }, (r) => r.dryRun === true],
    ['rent', 'successful dry run', RENT_DAY, {}, (r) => r.dryRun === true],
    ['rent', 'failed dry run', RENT_DAY, { without: ['RENT_STATUS'] }, (r) => r.ok === false && r.error === 'RENT_REMINDER_NOT_BUILT'],
  ];
  for (const [kind, path, iso, options, expected] of paths) {
    const label = kind + ': ' + path;
    const dry = run(kind, iso, options);
    assert.ok(expected(dry.result), label + ' ' + JSON.stringify(dry.result));
    assert.equal(dry.monitor.sheets.size, 0, label + ': the monitoring spreadsheet is not opened');
    assert.equal(dry.project.events.filter((e) => e.event === 'api' && e.operation === dry.handler).length, 1, label + ': the log line stays');
    // The same path on a live deployment is recorded as before (these reminder operations are always stored).
    const live = run(kind, iso, { ...options, extra: { ...(options.extra || {}), TELEGRAM_DRY_RUN: 'false' } });
    assert.ok(live.events.some((r) => r.operation === live.handler), label + ': a live run is recorded');
  }
  // An unreadable configuration is not known to be a dry run, so the run is recorded as before.
  const project = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID }, spreadsheets: [database(), new FakeSpreadsheet(DEV_MONITOR_ID)], maintenance: true });
  assert.equal(project.get('reminderDryRun_')(), true, 'DEV defaults to a dry run');
  project.get('readTelegramConfig_ = function () { throw new Error("unreadable"); }');
  assert.equal(project.get('reminderDryRun_')(), false);
});
