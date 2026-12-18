'use strict';

// The admin monitoring summary and health checks (MonitorReport.js): what is measured, what is missing, what is only
// approximate, what is configuration and what is live service health; partial flush recovery, retention and environment
// isolation; admin-only access and no sensitive data. Authorization for every caller is also in authorization.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_MONITOR_ID, DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');
const { FakeDrive } = require('./support/fakeDrive');

const at = (time, day = '13') => new Date('2026-01-' + day + 'T' + time + ':00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN, Sam a ROOMMATE
const SHEETS = Object.keys(FIXTURES);
const TELEGRAM_TOKEN = '123456789:AAHsecretTokenValueForTestingOnly0123456';
const SECRET_TEXT = 'my-private-feedback-text-9f3a';

const database = ({ without = [] } = {}) =>
  new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: Object.fromEntries(SHEETS.filter((n) => !without.includes(n)).map((n) => [n, fixtureSheet(n)])) });

function app({ db = database(), monitor = new FakeSpreadsheet(DEV_MONITOR_ID), configure = true, now = at('12:10'), cache, userLock, extra = {}, urlFetch } = {}) {
  const properties = { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...(configure ? { MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID } : {}), ...extra };
  const project = loadProject({ properties, spreadsheets: [db, monitor], now, maintenance: false, urlFetch, ...(cache !== undefined ? { cache } : {}), ...(userLock ? { userLock } : {}) });
  project.get('AUTH_SETTINGS').iterations = 10000;
  return { project, db, monitor };
}
const call = (project, name, request) => plain(project.get(name)(request));
const admin = (project) => ({ token: sessionToken(project, ALEX) });
const sam = (project) => ({ token: sessionToken(project, SAM) });
const summary = (project, extra = {}) => call(project, 'adminMonitoringSummary', { ...admin(project), ...extra });
const rows = (monitor, name) => {
  const sheet = monitor.getSheetByName(name);
  if (!sheet) return [];
  const [headers, ...data] = sheet.values;
  return data.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};

/** One deployment (shared cache, database and monitoring spreadsheet) in which calls were made during hour 12. */
function afterBusyHour() {
  const state = { cache: new Map(), db: database(), monitor: new FakeSpreadsheet(DEV_MONITOR_ID) };
  const first = app({ ...state, now: at('12:10') });
  for (let i = 0; i < 3; i++) call(first.project, 'listVacations', sam(first.project));
  call(first.project, 'getRotationSchedule', sam(first.project));
  call(first.project, 'getRotationSchedule', { token: 'v1.forged.token' });
  call(first.project, 'listVacations', { token: sessionToken(first.project, ALEX) });
  return state;
}
const figures = (result) => Object.fromEntries(result.operations.map((o) => [o.operation, [o.calls, o.errors, o.faults]]));

// ---------- the summary ----------

test('without MONITOR_SPREADSHEET_ID the summary says so and has no figures', () => {
  const { project } = app({ configure: false });
  const result = summary(project);
  assert.deepEqual([result.ok, result.monitoring.state, result.operations, result.members, result.events], [true, 'not_configured', [], [], []]);
  assert.equal(result.totals.calls, 0);
  assert.equal(result.totals.success_rate, null, 'no data is null, never a rate of 0 or 1');
});

test('the summary combines written hours and the hours still counted in the cache, and says what is approximate', () => {
  const state = afterBusyHour();
  const next = app({ ...state, now: at('13:05') });
  call(next.project, 'listVacations', sam(next.project)); // flushes hour 12
  const later = app({ ...state, now: at('13:30') });
  const result = summary(later.project);
  assert.equal(result.ok, true);
  assert.equal(result.monitoring.state, 'ready');
  // Hour 12 is written (4 listVacations, 2 getRotationSchedule); hour 13 is still in the cache (1 listVacations). This call is not counted yet.
  assert.deepEqual(figures(result).listVacations, [5, 0, 0]);
  assert.deepEqual(figures(result).getRotationSchedule, [2, 1, 0], 'a refusal is an error but not a fault');
  assert.equal(result.totals.calls, 7);
  assert.equal(result.quality.metrics, 'approximate');
  assert.equal(result.quality.events, 'exact');
  assert.equal(result.quality.current_hour_partial, true);
  assert.equal(result.quality.tracking_since, '2026-01-13T12:00:00.000Z');
  assert.deepEqual([result.quality.hours_expected, result.quality.hours_with_data, result.quality.hours_without_data], [2, 2, 0]);
  assert.deepEqual(result.members.map((m) => [m.name, m.roommate_id]).sort(), [['Alex Example', ALEX], ['Sam Example', SAM]].sort());
  assert.ok(result.operations.every((o) => typeof o.avg_ms === 'number' && typeof o.max_ms === 'number' && o.success_rate >= 0 && o.success_rate <= 1));
});

test('the totals add up: calls, errors and the success rate come from the operations', () => {
  const state = afterBusyHour();
  const next = app({ ...state, now: at('13:05') });
  const result = summary(next.project);
  const sum = (key) => result.operations.reduce((total, operation) => total + operation[key], 0);
  assert.deepEqual([result.totals.calls, result.totals.errors, result.totals.faults], [sum('calls'), sum('errors'), sum('faults')]);
  assert.equal(result.totals.success_rate, Math.round(((result.totals.calls - result.totals.errors) / result.totals.calls) * 1000) / 1000);
});

test('recent events are exact, newest first, with names, and can be filtered by operation', () => {
  const { project, monitor } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }) });
  const token = sessionToken(project, SAM);
  project.get('listVacations')({ token });
  project.get('submitFeedback')({ token, category: 'bug', page: 'schedule', app_version: '1.1.0', message: SECRET_TEXT });
  project.get('adminHealthCheck')({ token }); // a roommate is refused: a security event with the member
  assert.equal(rows(monitor, 'EVENTS').length, 3);
  const later = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), monitor, cache: project.cache, now: at('12:40') });
  const all = summary(later.project);
  assert.deepEqual(all.events.map((e) => e.operation), ['adminHealthCheck', 'submitFeedback', 'listVacations']);
  assert.deepEqual([all.events[0].severity, all.events[0].error_code, all.events[0].member_id, all.events[0].member_name], ['warn', 'FORBIDDEN', SAM, 'Sam Example']);
  assert.deepEqual([all.events[1].severity, all.events[1].error_code, all.events[1].service], ['error', 'DATABASE_NOT_SET_UP', 'sheets']);
  assert.match(all.events[1].request_id, /^[0-9a-f]{12}$/);
  const filtered = summary(later.project, { operation: 'listVacations' });
  assert.deepEqual(filtered.events.map((e) => e.operation), ['listVacations']);
  assert.ok(Object.keys(figures(filtered)).every((name) => name === 'listVacations'));
  assert.deepEqual(filtered.operations_available, ['adminHealthCheck', 'adminMonitoringSummary', 'listVacations', 'submitFeedback'], 'the filter still offers every operation');
  assert.doesNotMatch(JSON.stringify(all), new RegExp(SECRET_TEXT));
});

test('range, date and operation filters are validated, and the window never reaches back beyond the retention', () => {
  const { project } = app();
  for (const bad of [{ range: '1y' }, { range: 7 }, { from: '2026-13-40' }, { from: '2026-1-5' }, { to: 'tomorrow' }, { from: '2026-01-13', to: '2026-01-01' }, { operation: 'drop table' }, { operation: 'x'.repeat(41) }, { operation: 5 }]) {
    const result = summary(project, bad);
    assert.equal(result.error && result.error.code, 'INVALID_REQUEST', JSON.stringify(bad));
  }
  assert.equal(call(project, 'adminMonitoringSummary', { ...admin(project), extra: 1 }).error.code, 'INVALID_REQUEST', 'unknown fields are refused');
  const ranges = Object.fromEntries(['24h', '7d', '30d'].map((range) => [range, summary(project, { range }).window]));
  assert.equal(new Date(ranges['24h'].to) - new Date(ranges['24h'].from), 24 * HOUR);
  assert.equal(new Date(ranges['7d'].to) - new Date(ranges['7d'].from), 7 * DAY);
  assert.equal(new Date(ranges['30d'].to) - new Date(ranges['30d'].from), 30 * DAY);
  const wide = summary(project, { from: '2000-01-01' }).window;
  assert.equal(new Date(wide.to) - new Date(wide.from), 30 * DAY, 'an older start is clamped to the 30 days that are kept');
  const day = summary(project, { from: '2026-01-12', to: '2026-01-12' }).window;
  assert.deepEqual([day.from, day.to], ['2026-01-12T00:00:00.000Z', '2026-01-13T00:00:00.000Z']);
});

test('a date filter narrows the summary to those days', () => {
  const state = afterBusyHour();
  const next = app({ ...state, now: at('13:05') });
  call(next.project, 'listVacations', sam(next.project));
  const later = app({ ...state, now: at('14:30') });
  assert.equal(summary(later.project, { from: '2026-01-13', to: '2026-01-13' }).totals.calls > 0, true);
  const other = summary(later.project, { from: '2026-01-10', to: '2026-01-11' });
  assert.deepEqual([other.totals.calls, other.operations, other.members], [0, [], []]);
});

test('rows past the 30 days that were not trimmed yet are left out of every window', () => {
  const state = { cache: new Map(), db: database(), monitor: null };
  const tables = app({ configure: false }).project.get('MONITOR_TABLES');
  const row = (table, values) => tables[table].map((column) => (column in values ? values[column] : ''));
  const old = new Date(at('12:00').getTime() - 40 * DAY);
  const recent = new Date(at('12:00').getTime() - 2 * DAY);
  const monitor = new FakeSpreadsheet(DEV_MONITOR_ID, { sheets: {
    EVENTS: [[...tables.EVENTS], row('EVENTS', { logged_at: old, event: 'api', operation: 'OLDOP' })],
    HOURLY: [[...tables.HOURLY],
      row('HOURLY', { hour_start: old, hour: 2025120212, operation: 'OLDOP', calls: 99, errors: 99, faults: 0, avg_ms: 5, max_ms: 5 }),
      row('HOURLY', { hour_start: recent, hour: 2026011112, operation: 'RECENT', calls: 3, errors: 0, faults: 0, avg_ms: 10, max_ms: 20 })],
    ACTIVITY: [[...tables.ACTIVITY], row('ACTIVITY', { hour_start: old, hour: 2025120212, member_id: SAM, calls: 99 })],
  } });
  monitor.addDeveloperMetadata('chorenest_monitoring_environment', 'DEV');
  const { project } = app({ ...state, monitor, now: at('13:00') });
  const result = summary(project, { range: '30d' });
  assert.deepEqual(figures(result), { RECENT: [3, 0, 0] });
  assert.deepEqual([result.members, result.events], [[], []]);
  assert.equal(result.quality.tracking_since, new Date(old).toISOString(), 'tracking began before the window: this is not counted as missing');
});

test('hours without any data are reported as missing, and hours before monitoring began are not', () => {
  const state = afterBusyHour(); // hour 12 only
  const next = app({ ...state, now: at('13:05') });
  call(next.project, 'listVacations', sam(next.project)); // flush hour 12; counts hour 13
  const later = app({ ...state, now: at('16:20') }); // hours 14 and 15 had no calls; hour 16 is this call
  const result = summary(later.project, { range: '7d' });
  assert.equal(result.quality.tracking_since, '2026-01-13T12:00:00.000Z');
  assert.deepEqual([result.quality.hours_expected, result.quality.hours_with_data, result.quality.hours_without_data], [5, 2, 3], 'hours 12-16: data in 12 and 13 only');
});

// ---------- flush recovery ----------

test('a flush that failed half way is finished later with only the missing rows, and the summary never double counts', () => {
  const state = afterBusyHour(); // hour 12: 4 listVacations, 2 getRotationSchedule
  const flushing = app({ ...state, now: at('13:05') });
  flushing.project.get('monitorOpen_')(DEV_MONITOR_ID); // claim the spreadsheet, so its sheets exist
  const sheet = state.monitor.getSheetByName('ACTIVITY');
  const range = sheet.getRange.bind(sheet);
  let failed = false;
  sheet.getRange = (...position) => { // the ACTIVITY write of the flush fails once, after the HOURLY rows were written
    const target = range(...position);
    return { ...target, setValues: (data) => { if (!failed) { failed = true; throw new Error('quota exceeded'); } target.setValues(data); } };
  };
  call(flushing.project, 'listVacations', sam(flushing.project));
  const hour12 = (name = 'HOURLY') => rows(state.monitor, name).filter((r) => Number(r.hour) === 2026011312);
  assert.equal(hour12().length, 2, 'the HOURLY rows were written');
  assert.equal(hour12('ACTIVITY').length, 0, 'the ACTIVITY rows were not');
  assert.ok(state.cache.has('monitor-bucket-2026011312'), 'the bucket is kept for the retry');
  assert.equal(flushing.project.events.filter((e) => e.event === 'monitor_unavailable').length, 1);

  const midway = summary(app({ ...state, now: at('13:08') }).project);
  assert.deepEqual(figures(midway).getRotationSchedule, [2, 1, 0], 'written and cached rows are merged once, not added twice');
  assert.deepEqual(figures(midway).listVacations, [5, 0, 0], 'hour 12 (4) plus hour 13 so far (1)');

  const retry = app({ ...state, now: at('13:20') });
  call(retry.project, 'listVacations', sam(retry.project));
  assert.deepEqual(hour12().map((r) => r.operation).sort(), ['getRotationSchedule', 'listVacations'], 'one row per operation: nothing lost, nothing twice');
  assert.equal(hour12('ACTIVITY').length, 2);
  assert.equal(state.cache.has('monitor-bucket-2026011312'), false);
  const done = summary(app({ ...state, now: at('13:25') }).project);
  assert.deepEqual(figures(done).getRotationSchedule, [2, 1, 0]);
  assert.deepEqual(figures(done).listVacations, [6, 0, 0], 'hour 12 (4) plus hour 13 (2)');
});

test('finished hours that are only in the cache still count in the summary, and are marked as not written yet', () => {
  const state = afterBusyHour();
  const blocked = app({ ...state, now: at('13:05'), userLock: { held: true, deny: false, calls: 0 } }); // another flush holds the lock
  const result = summary(blocked.project);
  assert.equal(result.quality.unwritten_hours, 1);
  assert.deepEqual(figures(result).listVacations, [4, 0, 0]);
  assert.equal(state.monitor.getSheetByName('HOURLY').values.length, 1, 'nothing was written');
});

// ---------- environment isolation ----------

test('another environment’s or the household Sheet is reported as unavailable, with no figures and nothing written', () => {
  const foreign = new FakeSpreadsheet(DEV_MONITOR_ID);
  foreign.addDeveloperMetadata('chorenest_monitoring_environment', 'PROD');
  foreign.insertSheet('EVENTS');
  const before = foreign.snapshot();
  const { project } = app({ monitor: foreign });
  const result = summary(project);
  assert.deepEqual([result.ok, result.monitoring.state, result.monitoring.code, result.operations, result.events], [true, 'unavailable', 'MONITOR_ENVIRONMENT_MISMATCH', [], []]);
  const health = call(project, 'adminHealthCheck', admin(project));
  const check = health.checks.find((c) => c.id === 'monitor_sheet');
  assert.deepEqual([check.kind, check.status, check.code], ['monitoring', 'fail', 'MONITOR_ENVIRONMENT_MISMATCH']);
  assert.equal(foreign.snapshot(), before);

  const same = app({ extra: { MONITOR_SPREADSHEET_ID: DEV_SPREADSHEET_ID } });
  const dbBefore = same.db.snapshot();
  assert.equal(summary(same.project).monitoring.code, 'MONITOR_SAME_AS_DATABASE');
  assert.equal(same.db.snapshot(), dbBefore);
});

// ---------- health checks ----------

function healthy() {
  const drive = new FakeDrive({ now: () => at('12:10') });
  const folder = drive.folder('DEV');
  const sent = [];
  const urlFetch = (url, options) => {
    if (url.startsWith('https://api.telegram.org/bot' + TELEGRAM_TOKEN + '/getMe')) {
      sent.push(url);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { username: 'secret_bot_name' } }) };
    }
    return drive.fetch(url, options);
  };
  const extra = { PHOTO_FOLDER_ID: folder.id, TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, APP_URL: 'https://example.com/exec', TELEGRAM_DRY_RUN: 'true' };
  const state = app({ extra, urlFetch });
  state.project.triggers.push({ uid: '1', handler: 'runFridayReminder', spec: {} });
  return { ...state, sent, drive, folder };
}
const byId = (health) => Object.fromEntries(health.checks.map((c) => [c.id, c]));

test('health checks separate configuration, live services and the monitoring pipeline, and send and write nothing', () => {
  const { project, db, monitor, sent, drive } = healthy();
  const before = [db.snapshot(), monitor.snapshot()];
  const health = call(project, 'adminHealthCheck', admin(project));
  assert.equal(health.ok, true);
  const checks = byId(health);
  const kinds = (kind) => health.checks.filter((c) => c.kind === kind).map((c) => c.id);
  assert.deepEqual(kinds('configuration'), ['environment', 'secrets', 'database_id', 'photo_folder_id', 'telegram_config', 'reminder_trigger', 'maintenance_window', 'monitor_id']);
  assert.deepEqual(kinds('service'), ['sheets', 'drive', 'telegram', 'cache']);
  assert.deepEqual(kinds('monitoring'), ['monitor_sheet', 'monitor_data', 'monitor_flush']);
  assert.ok(health.checks.every((c) => ['ok', 'warn', 'fail', 'skipped'].includes(c.status) && typeof c.ms === 'number' && typeof c.detail === 'string'));
  assert.deepEqual(Object.values(checks).filter((c) => c.kind !== 'monitoring').map((c) => c.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  assert.match(checks.telegram_config.detail, /Dry run/);
  assert.equal(checks.monitor_data.status, 'warn', 'no hourly data is written yet');
  assert.equal(health.summary.service, 'ok');
  assert.deepEqual([db.snapshot(), monitor.snapshot().length > 0], [before[0], true]);
  assert.equal(sent.length, 1, 'only the read-only getMe call goes to Telegram');
  assert.ok(project.fetches.every((f) => !/sendMessage/.test(f.url)), 'no message is sent');
  assert.ok(drive.calls.every((c) => c.method === 'get' || /GET/i.test(String(c.method || 'get'))), 'Drive is only read');
});

test('the Telegram health check also catches a wrong bot name and a webhook, and reads only', () => {
  const run = (name, hook) => {
    const urls = [];
    const urlFetch = (url) => {
      urls.push(url);
      const body = url.includes('/getWebhookInfo') ? { ok: true, result: { url: hook } } : { ok: true, result: { username: 'secret_bot_name' } };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
    };
    const { project } = app({ extra: { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, APP_URL: 'https://example.com/exec', TELEGRAM_BOT_USERNAME: name }, urlFetch });
    const health = call(project, 'adminHealthCheck', admin(project));
    assert.ok(urls.length > 0 && urls.every((u) => /\/(getMe|getWebhookInfo)$/.test(u)), 'nothing but read-only calls');
    assert.ok(!JSON.stringify(health).includes('hook.example'), 'the webhook address is never shown');
    const found = byId(health).telegram;
    return [found.status, found.code || ''];
  };
  assert.deepEqual(run('secret_bot_name', ''), ['ok', '']);
  assert.deepEqual(run('@Secret_Bot_Name', ''), ['ok', '']);
  assert.deepEqual(run('other_bot', ''), ['fail', 'TELEGRAM_BOT_MISMATCH']);
  assert.deepEqual(run('secret_bot_name', 'https://hook.example/x'), ['fail', 'TELEGRAM_WEBHOOK_SET']);
});

test('a configuration problem and a failing service are different things', () => {
  // Photos off, no Telegram, no trigger, a maintenance window left open: configuration warnings; Sheets still fine.
  const { project } = app({ extra: { MAINTENANCE_UNTIL: '2026-01-13T12:30:00.000Z' } });
  const health = call(project, 'adminHealthCheck', admin(project));
  const checks = byId(health);
  assert.deepEqual([checks.photo_folder_id.status, checks.telegram_config.status, checks.reminder_trigger.status, checks.maintenance_window.status], ['warn', 'warn', 'warn', 'warn']);
  assert.deepEqual([checks.drive.status, checks.telegram.status], ['skipped', 'skipped']);
  assert.equal(checks.sheets.status, 'ok');
  assert.deepEqual([health.summary.configuration, health.summary.service, health.overall], ['warn', 'ok', 'warn']);

  // A configured but broken service: the configuration check passes, the live check fails with a fixed code.
  const broken = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }), extra: { PHOTO_FOLDER_ID: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345' }, urlFetch: () => ({ getResponseCode: () => 404, getContentText: () => '{}', getContent: () => [] }) });
  const result = call(broken.project, 'adminHealthCheck', admin(broken.project));
  const found = byId(result);
  assert.deepEqual([found.photo_folder_id.status, found.sheets.status, found.sheets.code, found.drive.status, found.drive.code], ['ok', 'fail', 'DATABASE_NOT_SET_UP', 'fail', 'PHOTO_NOT_CONFIGURED']);
  assert.deepEqual([result.summary.service, result.overall], ['fail', 'fail']);
});

test('a refused Telegram token and an unreachable Telegram are fixed codes; the token never appears', () => {
  const extra = { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, APP_URL: 'https://example.com/exec' };
  const refused = app({ extra, urlFetch: () => ({ getResponseCode: () => 401, getContentText: () => '{}' }) });
  const unreachable = app({ extra, urlFetch: (url) => { throw new Error('Request failed for ' + url); } });
  assert.deepEqual([byId(call(refused.project, 'adminHealthCheck', admin(refused.project))).telegram.code], ['TELEGRAM_HTTP_401']);
  const down = call(unreachable.project, 'adminHealthCheck', admin(unreachable.project));
  assert.deepEqual([byId(down).telegram.status, byId(down).telegram.code], ['fail', 'TELEGRAM_UNREACHABLE']);
  assert.doesNotMatch(JSON.stringify(down) + unreachable.project.logs.join(''), /AAHsecret|123456789/);
});

test('the pipeline checks see a failed flush being retried, and finished hours that wait', () => {
  const state = afterBusyHour();
  const blocked = app({ ...state, now: at('13:05'), userLock: { held: true, deny: false, calls: 0 } });
  call(blocked.project, 'listVacations', sam(blocked.project)); // the flush is refused: it will retry
  const health = call(blocked.project, 'adminHealthCheck', admin(blocked.project));
  const checks = byId(health);
  assert.equal(checks.monitor_flush.status, 'warn');
  assert.match(checks.monitor_flush.detail, /retried|not written/);
  const done = app({ ...state, now: at('13:30') });
  call(done.project, 'listVacations', sam(done.project));
  const after = byId(call(done.project, 'adminHealthCheck', admin(done.project)));
  assert.equal(after.monitor_flush.status, 'ok');
  assert.equal(after.monitor_data.status, 'ok');
  assert.match(after.monitor_data.detail, /2026-01-13/);
});

// ---------- access and sensitive data ----------

test('only an admin can read either report, and neither writes anything', () => {
  const { project, db, monitor } = app();
  const dbBefore = db.snapshot();
  for (const name of ['adminMonitoringSummary', 'adminHealthCheck']) {
    assert.equal(call(project, name, sam(project)).error.code, 'FORBIDDEN', name);
    assert.equal(call(project, name, { token: 'v1.forged.token' }).error.code, 'UNAUTHENTICATED', name);
    assert.equal(call(project, name, {}).error.code, 'INVALID_REQUEST', name);
  }
  const monitorBefore = monitor.snapshot(); // the refusals above were recorded as security events
  assert.equal(call(project, 'adminHealthCheck', admin(project)).ok, true);
  assert.equal(summary(project).ok, true);
  assert.deepEqual([db.snapshot(), monitor.snapshot()], [dbBefore, monitorBefore], 'reading the reports writes nothing');
});

test('neither report contains a token, secret, Sheet or folder ID, message text or an e-mail address', () => {
  const state = healthy();
  const { project, monitor } = state;
  call(project, 'submitFeedback', { ...sam(project), category: 'bug', page: 'schedule', app_version: '1.1.0', message: SECRET_TEXT });
  call(project, 'listVacations', { token: sessionToken(project, SAM), extra: SECRET_TEXT });
  const token = sessionToken(project, ALEX);
  const text = JSON.stringify(call(project, 'adminHealthCheck', { token })) + JSON.stringify(summary(project, { range: '30d' })) + JSON.stringify(call(project, 'adminMonitoringSummary', { token, operation: 'submitFeedback' }));
  const secrets = [SECRET_TEXT, TELEGRAM_TOKEN, '123456789', 'AAHsecret', 'secret_bot_name', token.split('.')[1], DEV_SPREADSHEET_ID, DEV_MONITOR_ID, state.folder.id, 'test-session-secret', 'test-password-pepper', '-1001234567890', 'example.com', '@example'];
  for (const secret of secrets) assert.ok(!text.includes(secret), 'leaked: ' + secret);
  assert.ok(monitor.snapshot().length > 0);
});

test('only a server fault carries a request reference, and it is the one in the log', () => {
  const { project } = app({ db: database({ without: ['VACATIONS', 'FEEDBACK'] }) });
  const fault = call(project, 'listVacations', sam(project));
  const [record] = project.events.filter((e) => e.event === 'api');
  assert.equal(fault.error.request_id, record.request_id);
  const healthyProject = app().project;
  const refusal = call(healthyProject, 'getRotationSchedule', { token: 'v1.forged.token' });
  assert.equal(refusal.error.code, 'UNAUTHENTICATED');
  assert.ok(!('request_id' in refusal.error), 'a refusal has no reference');
});
