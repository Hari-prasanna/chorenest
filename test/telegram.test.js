'use strict';

// The private cleaning reminder (src/backend/Telegram.js): recipient, message, configuration, dry run and API failures. No real network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const GROUP = '-1001234567890'; // the old household chat: never used any more
const SAM_CHAT = '9100200300';
const URL = 'https://chorenest.example.com/app';
const WEDNESDAY = new Date('2026-01-13T12:00:00Z'); // Alex's turn (weekend of 10 Jan) is overdue
const FRIDAY = new Date('2026-01-16T12:00:00Z');
const [ALEX, SAM, JO, KIM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const [ALEX_CODE, SAM_CODE, JO_CODE, KIM_CODE] = FIXTURES.ROOMMATES.map((r) => r.member_code);
const SHEETS = Object.keys(FIXTURES);
const CHATS = { [ALEX_CODE]: '9100100100', [SAM_CODE]: SAM_CHAT, [JO_CODE]: '9100300300', [KIM_CODE]: '9100400400' };
const CONFIGURED = { TELEGRAM_BOT_TOKEN: TOKEN, APP_URL: URL, RENT_TELEGRAM_CHATS: JSON.stringify(CHATS) };
const LIVE = { ...CONFIGURED, TELEGRAM_DRY_RUN: 'false' };
const button = { text: 'Open ChoreNest', url: URL };

const rowFor = (sheet, record) => fixtureSheet(sheet)[0].map((h) => (h in record ? record[h] : ''));
const alexDone = rowFor('CLEANING_LOGS', { log_id: 'l1', rotation_id: '33333333-3333-4333-8333-333333333333', roommate_id: ALEX, due_date: new Date('2026-01-11T23:00:00Z'), outcome: 'completed', resolved_at: new Date('2026-01-11T12:00:00Z'), completed_at: new Date('2026-01-11T12:00:00Z'), created_at: new Date('2026-01-11T12:00:00Z') });

/** The fixtures' household with no logs, swaps or vacations, plus whatever rows a test adds. */
function database({ logs = [], swaps = [], vacations = [], marker = 'DEV' } = {}) {
  const sheets = Object.fromEntries(SHEETS.map((name) => [name, fixtureSheet(name)]));
  sheets.CLEANING_LOGS = [sheets.CLEANING_LOGS[0], ...logs];
  sheets.SWAPS = [sheets.SWAPS[0], ...swaps];
  sheets.VACATIONS = [sheets.VACATIONS[0], ...vacations];
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker, sheets });
}

function app(spreadsheet, { now = FRIDAY, properties = {}, environment = 'DEV', urlFetch, maintenance = false } = {}) {
  return loadProject({
    properties: { ENVIRONMENT: environment, SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...properties },
    spreadsheets: [spreadsheet], now, maintenance, urlFetch,
  });
}

const reply = (status, body) => () => ({ getResponseCode: () => status, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const sentOk = reply(200, { ok: true, result: { message_id: 1 } });

// ---------- the message ----------

test('the reminder is private to whoever holds the current turn: a heading, a short greeting and the button to ChoreNest', () => {
  const project = app(database({ logs: [alexDone] }), { properties: CONFIGURED });
  const result = plain(project.get('sendFridayReminder_')());
  assert.equal(result.ok, true);
  assert.equal(result.text, [
    '<b>Your cleaning turn</b>',
    'Hi Sam, it’s your turn to clean: Sat 17 – Sun 18 Jan.',
    'Mark it as cleaned in ChoreNest when you’re done.',
  ].join('\n'));
  assert.deepEqual(result.button, button);
  assert.doesNotMatch(result.text, /Jo Example|Alex|http/, 'it names nobody else and puts no link in the text: the action is the button');
});

test('an overdue turn is called overdue and goes to its holder only', () => {
  const project = app(database(), { now: WEDNESDAY, properties: CONFIGURED });
  const { text } = plain(project.get('sendFridayReminder_')());
  assert.equal(text, [
    '<b>Cleaning turn overdue</b>',
    'Hi Alex, your turn for Sat 10 – Sun 11 Jan is overdue.',
    'Mark it as cleaned in ChoreNest when you’re done.',
  ].join('\n'));
});

test('a swapped turn goes to the partner who cleans and says whose it normally is; weekends over a month end say both months', () => {
  const swap = rowFor('SWAPS', { swap_id: 's1', from_roommate_id: SAM, to_roommate_id: KIM, from_due_date: new Date('2026-01-18T23:00:00Z'), to_due_date: new Date('2026-02-01T23:00:00Z'), status: 'accepted', created_at: new Date('2026-01-12T10:00:00Z') });
  const project = app(database({ logs: [alexDone], swaps: [swap] }), { properties: LIVE, urlFetch: sentOk });
  const result = plain(project.get('sendFridayReminder_')());
  assert.match(result.text, /^<b>Your cleaning turn<\/b>\nHi Kim, it’s your turn to clean: Sat 17 – Sun 18 Jan\.\nYou’re covering Sam Example’s turn\./);
  assert.equal(JSON.parse(project.fetches[0].options.payload).chat_id, CHATS[KIM_CODE], 'Kim is messaged, not Sam');
  const later = plain(app(database({ logs: [alexDone, rowFor('CLEANING_LOGS', { log_id: 'l2', rotation_id: '44444444-4444-4444-8444-444444444444', roommate_id: SAM, due_date: new Date('2026-01-18T23:00:00Z'), outcome: 'completed', resolved_at: new Date('2026-01-17T10:00:00Z'), completed_at: new Date('2026-01-17T10:00:00Z') }), rowFor('CLEANING_LOGS', { log_id: 'l3', rotation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', roommate_id: JO, due_date: new Date('2026-01-25T23:00:00Z'), outcome: 'completed', resolved_at: new Date('2026-01-24T10:00:00Z'), completed_at: new Date('2026-01-24T10:00:00Z') })] }), { now: new Date('2026-01-30T12:00:00Z'), properties: CONFIGURED }).get('sendFridayReminder_')());
  assert.match(later.text, /Hi Kim, it’s your turn to clean: Sat 31 Jan – Sun 1 Feb\./);
});

test('someone who is away is not messaged: the skip the next page load will record is already reflected, and nothing is written', () => {
  const vacation = rowFor('VACATIONS', { vacation_id: 'v1', roommate_id: SAM, start_date: new Date('2026-01-14T23:00:00Z'), return_date: new Date('2026-01-19T23:00:00Z'), created_at: new Date('2026-01-15T09:00:00Z') });
  const spreadsheet = database({ logs: [alexDone], vacations: [vacation] });
  const project = app(spreadsheet, { properties: LIVE, urlFetch: sentOk });
  const before = spreadsheet.snapshot();
  const { text } = plain(project.get('sendFridayReminder_')());
  // The skip hands this very weekend to the next roommate, exactly as the page shows after recording it.
  assert.match(text, /Hi Jo, it’s your turn to clean: Sat 17 – Sun 18 Jan\./);
  assert.doesNotMatch(text, /Sam/);
  assert.equal(JSON.parse(project.fetches[0].options.payload).chat_id, CHATS[JO_CODE], 'Jo is messaged, not the roommate who is away');
  assert.equal(spreadsheet.snapshot(), before, 'the reminder never writes to the Sheet');
  assert.deepEqual(project.lock.events, [], 'and never takes the script lock');
});

test('names are escaped for Telegram HTML and cut to a safe length, so a name cannot add a tag or split an entity', () => {
  const sheets = database({ logs: [alexDone] });
  const roommates = sheets.getSheetByName('ROOMMATES');
  const name = roommates.values[0].indexOf('name');
  roommates.values[2][name] = '<b>Sam_*[x]</b>&amp;'; // Sam, who holds the turn
  const dry = plain(app(sheets, { properties: CONFIGURED }).get('sendFridayReminder_')());
  assert.match(dry.text, /Hi &lt;b&gt;Sam_\*\[x\]&lt;\/b&gt;&amp;amp;,/);
  assert.doesNotMatch(dry.text.replace('<b>Your cleaning turn</b>', ''), /<|&(?!lt;|gt;|amp;)/, 'only the heading is markup, and every ampersand starts an entity');
  roommates.values[2][name] = 'X'.repeat(80) + ' Surname';
  assert.match(plain(app(sheets, { properties: CONFIGURED }).get('sendFridayReminder_')()).text, new RegExp(`Hi X{30}, it’s`), 'cut to 30 characters');
});

test('the button is left out when APP_URL is missing or invalid, and the message still goes out; the URL is this environment’s', () => {
  const sheets = database({ logs: [alexDone] });
  const bad = plain(app(sheets, { properties: { ...LIVE, APP_URL: 'not a url' }, urlFetch: sentOk }).get('sendFridayReminder_')());
  assert.equal(bad.ok, true, 'APP_URL is for the button only');
  const project = app(sheets, { properties: { ...LIVE, APP_URL: '' }, urlFetch: sentOk });
  assert.equal(plain(project.get('sendFridayReminder_')()).ok, true);
  assert.equal('reply_markup' in JSON.parse(project.fetches[0].options.payload), false);
  const dry = plain(app(sheets, { properties: { ...CONFIGURED, APP_URL: '' } }).get('sendFridayReminder_')());
  assert.equal(dry.button, null);
  assert.deepEqual(dry.missing, ['APP_URL']);
  const dev = plain(app(sheets, { properties: { ...CONFIGURED, APP_URL: 'https://dev.example.com/exec' } }).get('sendFridayReminder_')());
  assert.deepEqual(dev.button, { text: 'Open ChoreNest', url: 'https://dev.example.com/exec' }, 'each environment links to its own app');
});

// ---------- recipients: private chats only ----------

test('the reminder goes only to the private chat of the person whose turn it is, never to a group, and never to someone else', () => {
  const project = app(database({ logs: [alexDone] }), { properties: { ...LIVE, TELEGRAM_CHAT_ID: GROUP }, urlFetch: sentOk });
  assert.equal(plain(project.get('sendFridayReminder_')()).ok, true);
  assert.equal(project.fetches.length, 1);
  assert.equal(JSON.parse(project.fetches[0].options.payload).chat_id, SAM_CHAT);
  assert.equal(JSON.stringify(project.fetches).includes(GROUP), false, 'an old household chat setting is ignored');
});

test('without a private chat for the person nothing is sent, and there is no fallback to the group or to another person', () => {
  const only = (code, id) => JSON.stringify({ [code]: id });
  for (const chats of [undefined, '', 'not json', only(ALEX_CODE, CHATS[ALEX_CODE]), only(SAM_CODE, GROUP), only(SAM_CODE, '@household_channel'), JSON.stringify({ [SAM_CODE]: SAM_CHAT, [JO_CODE]: SAM_CHAT })]) {
    const project = app(database({ logs: [alexDone] }), { properties: { ...LIVE, TELEGRAM_CHAT_ID: GROUP, RENT_TELEGRAM_CHATS: chats }, urlFetch: sentOk });
    assert.deepEqual(plain(project.get('sendFridayReminder_')()), { ok: false, dryRun: false, delivered: 'no', error: 'NO_RECIPIENT_CHAT', missing: ['RENT_TELEGRAM_CHATS'] }, String(chats));
    assert.deepEqual(project.fetches, [], String(chats));
  }
});

// ---------- configuration and the dry run ----------

test('DEV is a dry run unless explicitly "false"; PROD sends unless explicitly "true"', () => {
  const project = app(database());
  const dry = project.get('telegramDryRun_');
  for (const value of [undefined, null, '', 'true', 'TRUE', 'yes', '0', 'nonsense', ' false-ish ']) assert.equal(dry('DEV', value), true, `DEV ${value}`);
  for (const value of ['false', 'FALSE', ' false ']) assert.equal(dry('DEV', value), false, `DEV ${value}`);
  for (const value of [undefined, '', 'false', 'nonsense']) assert.equal(dry('PROD', value), false, `PROD ${value}`);
  for (const value of ['true', 'TRUE', ' true ']) assert.equal(dry('PROD', value), true, `PROD ${value}`);
});

test('a DEV dry run builds the real message without any network call, even when everything is configured', () => {
  const project = app(database({ logs: [alexDone] }), { properties: CONFIGURED });
  const result = plain(project.get('sendFridayReminder_')());
  assert.deepEqual({ ok: result.ok, dryRun: result.dryRun, missing: result.missing }, { ok: true, dryRun: true, missing: [] });
  assert.match(result.text, /Hi Sam,/);
  assert.deepEqual(project.fetches, []);
  assert.deepEqual(project.logs, ['Telegram dry run: nothing sent.']);
  const bare = plain(app(database({ logs: [alexDone] })).get('sendFridayReminder_')());
  assert.deepEqual(bare.missing, ['TELEGRAM_BOT_TOKEN', 'APP_URL', 'RENT_TELEGRAM_CHATS'], 'a dry run names what a real send would still need');
});

test('configuration is validated by name only: the household chat is not a setting any more, and malformed values are never echoed', () => {
  const read = (properties) => plain(app(database(), { properties }).get('readTelegramConfig_')());
  assert.deepEqual(read(CONFIGURED).missing, []);
  const cases = [
    [{ ...CONFIGURED, TELEGRAM_BOT_TOKEN: 'not-a-token' }, ['TELEGRAM_BOT_TOKEN']],
    [{ ...CONFIGURED, TELEGRAM_BOT_TOKEN: TOKEN + ' extra' }, ['TELEGRAM_BOT_TOKEN']],
    [{ ...CONFIGURED, TELEGRAM_CHAT_ID: 'my chat' }, []],
    [{ ...CONFIGURED, TELEGRAM_CHAT_ID: GROUP }, []],
    [{ ...CONFIGURED, APP_URL: 'http://insecure.example.com' }, ['APP_URL']],
    [{ ...CONFIGURED, APP_URL: 'https://a b.example.com' }, ['APP_URL']],
    [{}, ['TELEGRAM_BOT_TOKEN', 'APP_URL']],
  ];
  for (const [properties, missing] of cases) {
    const config = read(properties);
    assert.deepEqual(config.missing, missing, JSON.stringify(properties).replace(TOKEN, '<token>'));
    assert.equal('chatId' in config, false);
  }
});

test('a real send needs the bot token and the person’s chat, and sends nothing otherwise', () => {
  const properties = { ...LIVE };
  delete properties.TELEGRAM_BOT_TOKEN;
  const project = app(database({ logs: [alexDone] }), { properties, urlFetch: sentOk });
  assert.deepEqual(plain(project.get('sendFridayReminder_')()), { ok: false, dryRun: false, delivered: 'no', error: 'TELEGRAM_NOT_CONFIGURED', missing: ['TELEGRAM_BOT_TOKEN'] });
  assert.deepEqual(project.fetches, []);
});

// ---------- sending and failures ----------

test('a real send posts HTML to the bot API with the private chat, the message and one URL button, and reports success', () => {
  const project = app(database({ logs: [alexDone] }), { properties: LIVE, urlFetch: sentOk });
  const result = plain(project.get('sendFridayReminder_')());
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, false);
  assert.equal(project.fetches.length, 1);
  const [{ url, options }] = project.fetches;
  assert.equal(url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(options.method, 'post');
  assert.equal(options.muteHttpExceptions, true);
  assert.deepEqual(JSON.parse(options.payload), {
    chat_id: SAM_CHAT, text: result.text, parse_mode: 'HTML', disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: 'Open ChoreNest', url: URL }]] },
  });
  assert.deepEqual(project.logs, ['Telegram reminder sent.']);
});

test('PROD sends by default, and stays quiet only when told to', () => {
  const sent = app(database({ logs: [alexDone], marker: 'PROD' }), { environment: 'PROD', properties: CONFIGURED, urlFetch: sentOk });
  assert.equal(plain(sent.get('sendFridayReminder_')()).dryRun, false);
  assert.equal(sent.fetches.length, 1);
  const quiet = app(database({ logs: [alexDone], marker: 'PROD' }), { environment: 'PROD', properties: { ...CONFIGURED, TELEGRAM_DRY_RUN: 'true' } });
  assert.equal(plain(quiet.get('sendFridayReminder_')()).dryRun, true);
  assert.deepEqual(quiet.fetches, []);
});

test('every Telegram failure becomes a short code, and neither the token nor the chat appears in a result or a log', () => {
  // [code, delivered, answer]: 'no' is certainly not delivered (safe to retry), 'unknown' may have been delivered.
  const failures = [
    ['TELEGRAM_UNREACHABLE', 'unknown', () => { throw new Error(`Exception: DNS error: https://api.telegram.org/bot${TOKEN}/sendMessage`); }],
    ['TELEGRAM_UNREACHABLE', 'unknown', () => { throw new Error(TOKEN); }],
    ['TELEGRAM_RATE_LIMITED', 'no', reply(429, { ok: false, error_code: 429, description: `Too Many Requests ${TOKEN}`, parameters: { retry_after: 5 } })],
    ['TELEGRAM_HTTP_401', 'no', reply(401, { ok: false, error_code: 401, description: `Unauthorized ${TOKEN}` })],
    ['TELEGRAM_HTTP_400', 'no', reply(400, { ok: false, description: `Bad Request: chat not found ${SAM_CHAT}` })],
    ['TELEGRAM_HTTP_500', 'unknown', reply(500, '<html>Internal Server Error</html>')],
    ['TELEGRAM_HTTP_502', 'unknown', reply(502, '')],
    ['TELEGRAM_HTTP_403', 'no', reply(403, '')],
    ['TELEGRAM_REJECTED', 'no', reply(200, { ok: false, description: 'nope' })],
    ['TELEGRAM_UNCONFIRMED', 'unknown', reply(200, 'not json')],
    ['TELEGRAM_UNCONFIRMED', 'unknown', () => ({ getResponseCode: () => { throw new Error(`broken ${TOKEN}`); }, getContentText: () => '' })],
  ];
  for (const [code, delivered, urlFetch] of failures) {
    const project = app(database({ logs: [alexDone] }), { properties: LIVE, urlFetch });
    const result = plain(project.get('sendFridayReminder_')());
    assert.equal(result.ok, false);
    assert.equal(result.error, code);
    assert.equal(result.delivered, delivered, code);
    const everything = JSON.stringify(result) + project.logs.join('\n');
    assert.ok(!everything.includes(TOKEN), `${code}: no token in results or logs`);
    assert.ok(!everything.includes(SAM_CHAT), `${code}: no chat id either`);
    assert.deepEqual(project.logs, ['Telegram reminder failed: ' + code]);
  }
});

test('a Telegram failure cannot affect cleaning: nothing is written, no lock is taken, and the turn can still be marked done', () => {
  const spreadsheet = database({ logs: [alexDone] });
  const project = app(spreadsheet, { properties: LIVE, urlFetch: () => { throw new Error('boom'); } });
  const before = spreadsheet.snapshot();
  assert.equal(plain(project.get('sendFridayReminder_')()).error, 'TELEGRAM_UNREACHABLE');
  assert.equal(spreadsheet.snapshot(), before);
  assert.deepEqual(project.lock.events, []);

  const weekend = app(spreadsheet, { now: new Date('2026-01-17T10:00:00Z'), properties: LIVE, urlFetch: () => { throw new Error('boom'); } });
  const schedule = plain(weekend.get('getRotationSchedule')(asSignedIn(weekend, { roommate_id: SAM })));
  assert.equal(schedule.ok, true);
  const marked = plain(weekend.get('markCleaned')(asSignedIn(weekend, { roommate_id: SAM, rotation_id: schedule.current.rotation_id, due_at: schedule.current.due_at })));
  assert.equal(marked.ok, true, 'cleaning works whatever Telegram does');
});

test('if the reminder cannot be built, nothing is sent and the reason is a fixed code', () => {
  const broken = database({ logs: [alexDone] });
  const rotation = broken.getSheetByName('ROTATION');
  rotation.values[2][rotation.values[0].indexOf('position')] = 1; // two people at position 1
  const project = app(broken, { properties: LIVE, urlFetch: sentOk });
  const result = plain(project.get('sendFridayReminder_')());
  assert.deepEqual(result, { ok: false, dryRun: false, delivered: 'no', error: 'REMINDER_NOT_BUILT' });
  assert.deepEqual(project.fetches, []);
  assert.deepEqual(project.logs, ['REMINDER_NOT_BUILT']);
});

// ---------- the owner's preview ----------

test('the editor preview shows the message and the button, never sends, names no chat, and only runs for the owner in the maintenance window', () => {
  const project = app(database({ logs: [alexDone] }), { properties: LIVE, urlFetch: sentOk, maintenance: true });
  const preview = plain(project.get('previewFridayReminder_')());
  assert.match(preview.text, /Hi Sam,/);
  assert.deepEqual([preview.button, preview.hasChat, preview.wouldSend, preview.missing], [button, true, true, []]);
  assert.equal(JSON.stringify(preview).includes(SAM_CHAT), false, 'no chat ID is shown');
  assert.deepEqual(project.fetches, [], 'a preview is never sent');
  const dry = plain(app(database({ logs: [alexDone] }), { maintenance: true }).get('previewFridayReminder_')());
  assert.equal(dry.wouldSend, false);
  assert.deepEqual(dry.missing, ['TELEGRAM_BOT_TOKEN', 'APP_URL', 'RENT_TELEGRAM_CHATS']);
  const noChat = plain(app(database({ logs: [alexDone] }), { properties: { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [JO_CODE]: CHATS[JO_CODE] }) }, maintenance: true }).get('previewFridayReminder_')());
  assert.deepEqual([noChat.hasChat, noChat.wouldSend, noChat.missing], [false, false, ['RENT_TELEGRAM_CHATS']]);
  assert.throws(() => app(database(), { maintenance: false }).get('previewFridayReminder_')(), /Maintenance is closed/);
});

test('nothing in Telegram.js is browser-callable, it logs only fixed words and codes, and it has no household-chat setting', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'backend', 'Telegram.js'), 'utf8');
  const functions = [...source.matchAll(/^function ([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
  assert.ok(functions.length >= 8);
  assert.deepEqual(functions.filter((name) => !name.endsWith('_')), []);
  for (const [, argument] of source.matchAll(/console\.\w+\(([^;]*)\);/g)) assert.doesNotMatch(argument, /token|config|response|body|error\.message|chatId/i, argument);
  assert.doesNotMatch(source, /Logger\.|TELEGRAM_CHAT_ID|TELEGRAM_CHAT_PATTERN/);
});
