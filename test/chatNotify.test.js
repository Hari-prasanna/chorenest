'use strict';

// Telegram notifications for new House Talk messages (src/backend/ChatNotify.js): opt-in, after storage and outside
// the lock, never for duplicates, safe formatting, DEV/PROD and dry run, and no effect on message delivery.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_MONITOR_ID, DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const NOW = new Date('2026-03-10T12:00:00Z');
const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const CHAT = '-1001234567890';
const URL = 'https://chorenest.example.com/app';
const LIVE = { CHAT_NOTIFICATIONS_ENABLED: 'true', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT, APP_URL: URL, TELEGRAM_DRY_RUN: 'false' };
const ok = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { message_id: 1 } }) });

const database = () => new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)])) });

/** A DEV project; `onFetch(url, options, lock)` answers Telegram and sees whether the script lock is held. */
function server({ properties = LIVE, onFetch = ok, monitor, db = database() } = {}) {
  const lock = { events: [], held: false, deny: false };
  const project = loadProject({
    properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...(monitor ? { MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID } : {}), ...properties },
    spreadsheets: monitor ? [db, monitor] : [db], now: NOW, maintenance: false, lock,
    urlFetch: (url, options) => onFetch(url, options, lock),
  });
  return { project, db, lock };
}
const send = (project, who, text) => plain(project.get('sendMessage')({ token: asSignedIn(project, { roommate_id: who }).token, text }));
const FIXTURE_MESSAGES = fixtureSheet('MESSAGES').length - 1; // the fixture household already has some messages
const stored = (db) => db.getSheetByName('MESSAGES').values.slice(1);
const added = (db) => stored(db).length - FIXTURE_MESSAGES;
const telegramCalls = (project) => project.fetches.filter((f) => /sendMessage/.test(f.url));
const payloadOf = (call) => JSON.parse(call.options.payload);
const everything = (project) => JSON.stringify([project.events, project.logs]);

test('it is off unless CHAT_NOTIFICATIONS_ENABLED is exactly "true"', () => {
  for (const value of [undefined, '', 'false', 'yes', '1']) {
    const { project, db } = server({ properties: { ...LIVE, CHAT_NOTIFICATIONS_ENABLED: value } });
    assert.equal(send(project, SAM, 'hello').ok, true);
    assert.equal(project.fetches.length, 0, String(value));
    assert.equal(added(db), 1);
  }
  const on = server({ properties: { ...LIVE, CHAT_NOTIFICATIONS_ENABLED: ' TRUE ' } });
  send(on.project, SAM, 'hello');
  assert.equal(telegramCalls(on.project).length, 1, 'case and spaces are tolerated');
});

test('a new message is announced with the sender, a preview and the app link, as plain text', () => {
  const { project } = server();
  const result = send(project, SAM, 'Who has the vacuum?');
  assert.equal(result.ok, true);
  const [call] = telegramCalls(project);
  assert.equal(call.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.deepEqual(payloadOf(call), { chat_id: CHAT, text: `💬 Sam Example: Who has the vacuum?\nOpen House Talk: ${URL}`, disable_web_page_preview: true });
  assert.ok(!('parse_mode' in payloadOf(call)), 'Telegram is never asked to read Markdown or HTML');
  assert.match(everything(project), /chat_notification sent/);
});

test('it is sent after the message is stored and the script lock is released', () => {
  const seen = [];
  const { project, db, lock } = server({
    onFetch: (url, options, current) => {
      seen.push({ locked: current.held, rows: added(db), events: current.events.slice() });
      return ok();
    },
  });
  send(project, SAM, 'order matters');
  assert.deepEqual(seen.map((s) => [s.locked, s.rows]), [[false, 1]], 'stored, and no lock is held during the Telegram call');
  assert.deepEqual(seen[0].events, ['lock', 'unlock']);
  assert.deepEqual(lock.events, ['lock', 'unlock']);
});

test('a duplicate, a refused or an invalid message, and a delete send nothing', () => {
  const { project, db } = server();
  const first = send(project, SAM, 'same words');
  const again = send(project, SAM, 'same words');
  assert.deepEqual([first.duplicate, again.duplicate], [false, true]);
  assert.equal(telegramCalls(project).length, 1, 'the double tap is announced once');

  assert.equal(send(project, SAM, '   ').error.code, 'MESSAGE_EMPTY');
  assert.equal(send(project, SAM, 'x'.repeat(1001)).error.code, 'MESSAGE_TOO_LONG');
  assert.equal(plain(project.get('sendMessage')({ token: 'v1.forged.token', text: 'hi' })).error.code, 'UNAUTHENTICATED');
  assert.equal(telegramCalls(project).length, 1);

  const id = stored(db)[FIXTURE_MESSAGES][0]; // the first message Sam sent
  assert.equal(plain(project.get('deleteMessage')({ token: asSignedIn(project, { roommate_id: SAM }).token, message_id: id })).ok, true);
  assert.equal(telegramCalls(project).length, 1, 'deleting announces nothing');

  for (let i = 0; i < 12; i++) send(project, ALEX, 'message ' + i); // the 11th and 12th hit the rate limit
  assert.equal(telegramCalls(project).length, 1 + 10, 'a rate-limited message is not announced');
});

test('a Telegram failure never changes what the sender gets or what is stored, and is recorded with a fixed code', () => {
  const reference = server({ properties: { ...LIVE, CHAT_NOTIFICATIONS_ENABLED: 'false' } });
  const expected = send(reference.project, SAM, 'still delivered');

  const cases = {
    TELEGRAM_UNREACHABLE: () => { throw new Error('Request failed for https://api.telegram.org/bot' + TOKEN + '/sendMessage'); },
    TELEGRAM_HTTP_500: () => ({ getResponseCode: () => 500, getContentText: () => 'oops ' + TOKEN }),
    TELEGRAM_REJECTED: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: false, description: 'chat not found' }) }),
    TELEGRAM_HTTP_403: () => ({ getResponseCode: () => 403, getContentText: () => '{}' }),
    TELEGRAM_RATE_LIMITED: () => ({ getResponseCode: () => 429, getContentText: () => '{}' }),
  };
  for (const [code, onFetch] of Object.entries(cases)) {
    const { project, db } = server({ onFetch });
    const result = send(project, SAM, 'still delivered');
    assert.deepEqual({ ...result, message: { ...result.message, message_id: 'x', created_at: 'x' } }, { ...expected, message: { ...expected.message, message_id: 'x', created_at: 'x' } }, code);
    assert.equal(added(db), 1, code);
    const failure = project.events.find((e) => e.event === 'chat_notification_failed');
    assert.ok(failure, code);
    assert.deepEqual([failure.error_code, failure.service, failure.outcome], [code, 'telegram', 'error'], code);
    assert.equal(telegramCalls(project).length, 1, 'no retry');
    const text = everything(project);
    for (const secret of [TOKEN, '123456789', CHAT, 'still delivered']) assert.ok(!text.includes(secret), `${code}: leaked ${secret}`);
  }
});

test('missing Telegram settings skip the notification and say which setting', () => {
  const { project, db } = server({ properties: { CHAT_NOTIFICATIONS_ENABLED: 'true', TELEGRAM_DRY_RUN: 'false' } });
  assert.equal(send(project, SAM, 'hello').ok, true);
  assert.equal(added(db), 1);
  assert.equal(project.fetches.length, 0);
  const skipped = project.events.find((e) => e.event === 'chat_notification_skipped');
  assert.deepEqual([skipped.error_code, skipped.detail], ['TELEGRAM_NOT_CONFIGURED', 'Missing or malformed: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, APP_URL']);
});

test('DEV is a dry run unless TELEGRAM_DRY_RUN is "false"; PROD sends unless it is "true"', () => {
  for (const [environment, dryRun, sends] of [['DEV', undefined, false], ['DEV', 'true', false], ['DEV', 'false', true], ['PROD', undefined, true], ['PROD', 'false', true], ['PROD', 'true', false]]) {
    const properties = { ...LIVE, ENVIRONMENT: environment };
    if (dryRun === undefined) delete properties.TELEGRAM_DRY_RUN;
    else properties.TELEGRAM_DRY_RUN = dryRun;
    const { project } = server({ properties });
    const outcome = project.get('notifyChatMessage_')({ message_id: 'm', text: 'hi', author: { name: 'Sam' } });
    assert.equal(outcome, sends ? 'sent' : 'dry_run', `${environment} ${dryRun}`);
    assert.equal(telegramCalls(project).length, sends ? 1 : 0, `${environment} ${dryRun}`);
  }
  const { project } = server({ properties: { ...LIVE, TELEGRAM_DRY_RUN: undefined } });
  send(project, SAM, 'dry');
  assert.equal(project.fetches.length, 0);
  assert.match(everything(project), /chat_notification dry_run/);
});

test('failures reach the monitoring Sheet; successes and dry runs do not fill it', () => {
  const monitor = new FakeSpreadsheet(DEV_MONITOR_ID);
  const failing = server({ monitor, onFetch: () => { throw new Error('down'); } });
  send(failing.project, SAM, 'one');
  const events = () => monitor.getSheetByName('EVENTS').values.slice(1).map((row) => row[4]);
  assert.deepEqual(events().sort(), ['chat_notification_failed', 'telegram_send_failed']);

  const quiet = new FakeSpreadsheet(DEV_MONITOR_ID);
  const healthy = server({ monitor: quiet });
  send(healthy.project, SAM, 'two');
  const sheet = quiet.getSheetByName('EVENTS');
  assert.equal(sheet ? sheet.values.length : 1, 1, 'a delivered notification is not an event row');
});

test('formatting: one short plain line, no markup is interpreted, no @mention can ping', () => {
  const { project } = server();
  const build = project.get('buildChatNotification_');
  assert.equal(build('Sam', '*bold* _it_ `code` [link](https://x.example) <b>hi</b> &amp; \\', URL), `💬 Sam: *bold* _it_ \`code\` [link](https://x.example) <b>hi</b> &amp; \\\nOpen House Talk: ${URL}`, 'characters are sent as they are, as plain text');
  assert.equal(build('Sam', 'line one\n\nline   two\r\nthree\tfour', URL), `💬 Sam: line one line two three four\nOpen House Talk: ${URL}`);
  assert.equal(build('Sam', 'ping @everyone and @admin_x', URL).split('\n')[0], '💬 Sam: ping @\u200beveryone and @\u200badmin_x');
  assert.equal(build('@boss', 'hi', URL).split('\n')[0], '💬 @\u200bboss: hi');
  assert.equal(build('Sam', 'a\u0000b\u202ec\u200bd', URL).split('\n')[0], '💬 Sam: a b c d');
  const long = build('N'.repeat(100), 'word '.repeat(100), URL).split('\n')[0];
  assert.equal(Array.from(long).length, 2 + 40 + 2 + 140, 'name and preview are cut to 40 and 140 characters');
  assert.match(long, /^💬 N{39}…: (word )+word…$/);
  assert.equal(build('😀'.repeat(50), '🎉'.repeat(300), URL).includes('\ufffd'), false, 'emoji are never cut in half');
  assert.equal(build('', 'hi', URL).split('\n')[0], '💬 A roommate: hi');
  assert.equal(build('Sam', '\u200b', URL).split('\n')[0], '💬 Sam sent a message');
});
