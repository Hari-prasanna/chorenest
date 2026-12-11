'use strict';

// Structured logging and request IDs (Monitor.js, Endpoints.js): one record per API call in the native log, request IDs
// that tie the "API error" line to it, quiet successful polling, sanitized error details, and the rule that nothing in
// here can change what an operation returns or throws.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');
const { FakeDrive, jpegBase64 } = require('./support/fakeDrive');

const NOW = new Date('2026-01-13T12:00:00Z');
const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN, Sam a ROOMMATE
const SHEETS = Object.keys(FIXTURES);
const SECRET_TEXT = 'my-private-chat-text-9f3a';

/** The household database; `without` leaves a sheet out, which makes every API that reads it fail as a server fault. */
function database({ without = [] } = {}) {
  const sheets = Object.fromEntries(SHEETS.filter((name) => !without.includes(name)).map((name) => [name, fixtureSheet(name)]));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}

function app({ db = database(), urlFetch, extra = {} } = {}) {
  const properties = { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...extra };
  const project = loadProject({ properties, spreadsheets: [db], now: NOW, maintenance: false, urlFetch });
  project.get('AUTH_SETTINGS').iterations = 10000;
  return project;
}

const noReference = (result) => (result && result.error ? { ...result, error: Object.fromEntries(Object.entries(result.error).filter(([key]) => key !== 'request_id')) } : result); // each request has its own reference
const broken = () => app({ db: database({ without: ['MESSAGES'] }) });
const apiEvents = (project, operation) => project.events.filter((event) => event.event === 'api' && (!operation || event.operation === operation));
const everything = (project) => JSON.stringify(project.events) + project.logs.join('\n');

test('every call writes one structured record with request ID, operation, outcome, duration, member and service timings', () => {
  const project = app();
  const token = sessionToken(project, SAM);
  assert.equal(plain(project.get('getRotationSchedule')({ token })).ok, true);
  const [record, ...rest] = apiEvents(project);
  assert.equal(rest.length, 0);
  assert.equal(record.level, 'info');
  assert.match(record.request_id, /^[0-9a-f]{12}$/);
  assert.deepEqual([record.operation, record.outcome, record.error_code, record.environment, record.member_id], ['getRotationSchedule', 'ok', '', 'DEV', SAM]);
  assert.equal(typeof record.duration_ms, 'number');
  assert.ok(record.services.sheets.calls >= 1 && record.services.sheets.errors === 0, 'Sheets calls are counted');
  assert.ok(!everything(project).includes(token.split('.')[1]), 'no part of the token is logged');
});

test('each request gets its own ID, and the ID ties the API error line to the record', () => {
  const project = broken();
  const token = sessionToken(project, SAM);
  project.get('listMessages')({ token });
  project.get('listMessages')({ token });
  const [first, second] = apiEvents(project);
  assert.notEqual(first.request_id, second.request_id);
  assert.ok(project.logs.some((line) => line.startsWith('API error DATABASE_NOT_SET_UP: request ' + first.request_id + ' ')), project.logs.join('\n'));
});

test('a refusal is logged as a warning with its code; a server fault as an error with a short sanitized description', () => {
  const healthy = app();
  healthy.get('getRotationSchedule')({ token: 'v1.forged.token' });
  const [refusal] = apiEvents(healthy, 'getRotationSchedule');
  assert.deepEqual([refusal.level, refusal.outcome, refusal.error_code, refusal.member_id], ['warn', 'error', 'UNAUTHENTICATED', '']);

  const project = broken();
  project.get('getRotationSchedule')({ token: sessionToken(project, SAM) });
  project.get('sendMessage')({ token: sessionToken(project, SAM), text: 'hi' });
  const [fault] = apiEvents(project, 'sendMessage');
  assert.deepEqual([fault.level, fault.error_code, fault.service], ['error', 'DATABASE_NOT_SET_UP', 'sheets']);
  assert.match(fault.detail, /Missing sheet: MESSAGES/);
  assert.equal(fault.services.sheets.last_error, 'DATABASE_NOT_SET_UP');
});

test('successful polling is not logged, a failed or slow poll is', () => {
  const project = app();
  const token = sessionToken(project, SAM);
  for (let i = 0; i < 5; i++) assert.equal(plain(project.get('listMessages')({ token })).ok, true);
  assert.equal(apiEvents(project).length, 0, 'five successful polls leave no record');
  assert.equal(plain(project.get('getRotationSchedule')({ token })).ok, true);
  assert.equal(apiEvents(project).length, 1, 'other successful calls are still logged');

  project.get('listMessages')({ token: 'v1.forged.token' });
  const failed = apiEvents(project, 'listMessages');
  assert.deepEqual(failed.map((r) => [r.level, r.error_code]), [['warn', 'UNAUTHENTICATED']]);

  const slow = project.get('observe_');
  const clock = project.get('Date');
  let ticks = 0;
  const realNow = clock.now;
  clock.now = () => realNow() + 6000 * (ticks++ % 2); // the second reading is six seconds later
  slow('listMessages', () => ({ ok: true }), {});
  clock.now = realNow;
  assert.equal(apiEvents(project, 'listMessages').length, 2, 'a slow successful poll is logged');
});

test('an unexpected exception is an UNHANDLED_EXCEPTION record, and observe_ rethrows the very same error', () => {
  const project = app();
  const boom = new Error('boom');
  let thrown = null;
  try {
    project.get('observe_')('explode', () => {
      throw boom;
    }, {});
  } catch (error) {
    thrown = error;
  }
  assert.equal(thrown, boom);
  const [record] = apiEvents(project, 'explode');
  assert.deepEqual([record.level, record.error_code, record.detail], ['error', 'UNHANDLED_EXCEPTION', 'boom']);
  assert.equal(project.get('monitorState_').current, null, 'no stale frame is left behind');
  const marker = {};
  assert.equal(project.get('observe_')('same', () => marker, {}), marker, 'a result is returned as it is');
});

test('the Friday reminder entry point is observed', () => {
  const project = app();
  assert.deepEqual(plain(project.get('runFridayReminder')({})), { ok: false, error: 'NOT_A_TRIGGER' });
  const [record] = apiEvents(project, 'runFridayReminder');
  assert.deepEqual([record.level, record.error_code], ['warn', 'NOT_A_TRIGGER']);
});

test('a Drive refusal is counted on the request with its status, and shows no token, ID or file content', () => {
  const drive = new FakeDrive({ now: () => NOW });
  const folder = drive.folder('DEV');
  const answer = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body), getContent: () => [] });
  const log = FIXTURES.CLEANING_LOGS[0];
  const project = app({
    extra: { PHOTO_FOLDER_ID: folder.id },
    urlFetch: (url, options) => (url.includes('/upload/') ? answer(403, { error: { status: 'PERMISSION_DENIED', message: 'secret body ya29.SECRETSECRETSECRETSECRET', errors: [{ reason: 'accessNotConfigured' }] } }) : drive.fetch(url, options)),
  });
  const result = plain(project.get('attachCleaningPhoto')({ token: sessionToken(project, log.roommate_id), log_id: log.log_id, photo: jpegBase64(64) }));
  assert.equal(result.error.code, 'PHOTO_UPLOAD_FAILED');
  const [record] = apiEvents(project, 'attachCleaningPhoto');
  assert.deepEqual([record.level, record.service, record.services.drive.errors, record.services.drive.last_error], ['error', 'drive', 1, 'HTTP_403']);
  assert.equal(record.member_id, log.roommate_id, 'the acting member comes from the session');
  assert.match(project.logs.join('\n'), /Drive answered 403 \(accessNotConfigured, PERMISSION_DENIED\) for POST https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files/);
  assert.doesNotMatch(everything(project), /ya29|SECRETSECRET|secret body|\/9j\//);
  assert.ok(!everything(project).includes(folder.id), 'no Drive ID is logged');
});

test('a Telegram failure is counted and logged as an event with a fixed code; the token never appears', () => {
  const token = '123456789:AAHsecretTokenValueForTestingOnly0123456';
  const project = app({
    urlFetch: (url) => {
      throw new Error('Request failed for ' + url);
    },
  });
  const config = { missing: [], token, chatId: '-1001234567890', appUrl: 'https://example.com/exec' };
  const result = plain(project.get('observe_')('telegramProbe', () => project.get('sendTelegramMessage_')(config, 'hello'), {}));
  assert.deepEqual(result, { ok: false, delivered: 'unknown', error: 'TELEGRAM_UNREACHABLE' });
  const [record] = apiEvents(project, 'telegramProbe');
  assert.deepEqual([record.services.telegram.calls, record.services.telegram.errors, record.services.telegram.last_error], [1, 1, 'TELEGRAM_UNREACHABLE']);
  const event = project.events.find((e) => e.event === 'telegram_send_failed');
  assert.deepEqual([event.level, event.error_code, event.service, event.detail, event.request_id], ['warn', 'TELEGRAM_UNREACHABLE', 'telegram', 'delivered=unknown', record.request_id]);
  assert.doesNotMatch(everything(project), /AAHsecret|123456789|-1001234567890|hello/);
});

test('a locked-out account is logged with its ID but never the username or password', () => {
  const hasher = loadProject({ properties: { ENVIRONMENT: 'DEV' }, maintenance: false });
  hasher.get('AUTH_SETTINGS').iterations = 10000;
  const hash = hasher.get('hashPassword_')('correct horse battery');
  const db = database();
  const roommates = db.getSheetByName('ROOMMATES');
  const headers = roommates.values[0];
  roommates.values.forEach((row, i) => {
    if (i > 0 && row[0] === ALEX) row[headers.indexOf('password_hash')] = hash;
  });
  const project = app({ db });
  const attempts = project.get('AUTH_SETTINGS').lockAfterFailures;
  for (let i = 0; i < attempts; i++) {
    assert.equal(plain(project.get('signIn')({ username: 'alex', password: 'WrongPassword-' + i })).error.code, 'LOGIN_FAILED');
  }
  assert.equal(apiEvents(project, 'signIn').filter((r) => r.error_code === 'LOGIN_FAILED').length, attempts);
  const locked = project.events.filter((event) => event.event === 'sign_in_locked');
  assert.equal(locked.length, 1);
  assert.deepEqual([locked[0].level, locked[0].member_id, locked[0].error_code, locked[0].operation], ['warn', ALEX, 'ACCOUNT_LOCKED', 'signIn']);
  assert.doesNotMatch(everything(project), /WrongPassword|correct horse|"alex"|alex@example/);
});

test('no token, request body or message text is logged, even when the request fails', () => {
  const project = broken();
  const token = sessionToken(project, SAM);
  project.get('sendMessage')({ token, text: SECRET_TEXT });
  project.get('listMessages')({ token, extra: SECRET_TEXT });
  assert.equal(apiEvents(project).length, 2);
  assert.doesNotMatch(everything(project), new RegExp(SECRET_TEXT));
  assert.ok(!everything(project).includes(token.split('.')[1]), 'no part of the token');
});

test('error details are sanitized: no raw error object, stack values, token, ID or address reaches the log', () => {
  const project = app();
  const leaky = new Error('failed for me@example.com with Bearer ya29.abcdefghijklmnopqrstuvwxyz on 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456?x=1');
  const sendMessage = project.get('observe_');
  sendMessage('leaky', () => project.get('apiError_')(leaky, 'INTERNAL_ERROR'), {});
  project.get('logError_')(leaky);
  project.get('logError_')('plain text with token=abc123');
  const text = everything(project);
  assert.doesNotMatch(text, /example\.com|ya29|abc123|1AbCdEf|x=1/);
  assert.match(project.logs.join('\n'), /API error INTERNAL_ERROR \(unexpected\): request [0-9a-f]{12} failed for/);
  const [record] = apiEvents(project, 'leaky');
  assert.deepEqual([record.level, record.error_code], ['error', 'INTERNAL_ERROR']);
  assert.ok(record.stack && !/ya29|example\.com/.test(record.stack), 'a fault keeps a sanitized stack');
});

test('monitorText_ removes e-mail addresses, tokens, IDs, query strings and secrets, and keeps short plain words', () => {
  const text = app().get('monitorText_');
  const dirty = 'mail me@example.com Bearer ya29.abcdefghijklmnopqrstuvwxyz token=abc123 https://api.telegram.org/bot123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/sendMessage?x=1 id 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456 uuid 33333333-3333-4333-8333-333333333333';
  assert.doesNotMatch(text(dirty, 500), /example\.com|ya29|abc123|AAHx|123456789|1AbCdEf|33333333|x=1/);
  const drive = 'Drive answered 403 (accessNotConfigured, PERMISSION_DENIED) for POST https://www.googleapis.com/upload/drive/v3/files';
  assert.equal(text(drive, 500), drive);
  assert.equal(text('xxxxx', 3), 'xx…');
  assert.equal(text(null, 10), '');
});

test('a failing log or monitor never changes what an API returns', () => {
  const request = (project) => noReference(plain(project.get('sendMessage')({ token: sessionToken(project, SAM), text: 'hi' })));
  const reference = request(broken());
  assert.equal(reference.ok, false);
  const project = broken();
  const log = project.get('console');
  for (const method of ['info', 'warn', 'error', 'log']) {
    log[method] = () => {
      throw new Error('log unavailable');
    };
  }
  assert.deepEqual(request(project), reference);

  const noUuid = broken();
  noUuid.get('Utilities').getUuid = () => {
    throw new Error('no uuid');
  };
  assert.deepEqual(request(noUuid), reference, 'even a monitor that cannot start leaves the answer alone');
});
