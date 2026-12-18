'use strict';

// Telegram onboarding (src/backend/TelegramLink.js): pairing with a deep link, the verified private chat, admin linking,
// and the session rules that depend on it. No network: Telegram is a fake that answers getUpdates and getChat.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, PROD_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const [ALEX, SAM, JO] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const SAM_CODE = FIXTURES.ROOMMATES[1].member_code;
const NOW = new Date('2026-03-10T12:00:00Z');
const CONFIGURED = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'chorenest_dev_bot' };
const SHEETS = Object.keys(FIXTURES);

function database(environment = 'DEV') {
  const sheets = Object.fromEntries(SHEETS.map((name) => [name, fixtureSheet(name)]));
  return new FakeSpreadsheet(environment === 'PROD' ? PROD_SPREADSHEET_ID : DEV_SPREADSHEET_ID, { marker: environment, sheets });
}

/** A fake Telegram. `updates` is what getUpdates returns; `chats` maps a chat ID to what getChat answers. */
function telegram({ updates = [], chats = {} } = {}) {
  const state = { updates, chats, calls: [], sent: [], down: false, sendStatus: 200 };
  state.fetch = (url, options) => {
    state.calls.push(url);
    if (state.down) throw new Error('Timeout ' + url);
    const json = (status, body) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(body) });
    if (url.includes('/sendMessage')) {
      if (state.sendStatus !== 200) return json(state.sendStatus, { ok: false });
      state.sent.push(JSON.parse(options.payload));
      return json(200, { ok: true, result: {} });
    }
    if (url.includes('/getUpdates')) return json(200, { ok: true, result: state.updates });
    const chat = /chat_id=(\d+)/.exec(url);
    if (url.includes('/getChat') && chat && state.chats[chat[1]]) return json(200, { ok: true, result: state.chats[chat[1]] });
    return json(400, { ok: false, description: 'Bad Request: chat not found' });
  };
  return state;
}

function deployment({ environment = 'DEV', properties = CONFIGURED, fake = telegram(), db = database(environment) } = {}) {
  const at = (now = NOW) => {
    const project = loadProject({ properties: { ENVIRONMENT: environment, SPREADSHEET_ID: db.id, ...properties }, spreadsheets: [db], now, maintenance: false, urlFetch: fake.fetch });
    project.get('AUTH_SETTINGS').iterations = 10000;
    return project;
  };
  return { db, fake, at };
}

const call = (project, name, request) => plain(project.get(name)(request));
const rows = (db, sheet) => {
  const [headers, ...values] = db.getSheetByName(sheet).values;
  return values.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
};
const roommate = (db, id) => rows(db, 'ROOMMATES').find((r) => r.roommate_id === id);
const pairingOf = (db, id) => rows(db, 'TELEGRAM_PAIRINGS').find((r) => r.roommate_id === id);
const failed = (result, code) => assert.equal(result.ok === false && result.error.code, code, JSON.stringify(result));
const minutes = (n) => new Date(NOW.getTime() + n * 60 * 1000);
const start = (project, id = SAM) => call(project, 'startTelegramPairing', { token: sessionToken(project, id) });
const check = (project, id = SAM) => call(project, 'checkTelegramPairing', { token: sessionToken(project, id) });
const confirm = (project, code, id = SAM) => call(project, 'confirmTelegramPairing', { token: sessionToken(project, id), code });
/** The code in the newest message the bot sent. */
const sentCode = (d) => /<code>(\d{6})<\/code>/.exec(d.fake.sent[d.fake.sent.length - 1].text)[1];
/** Starts a pairing, presses Start from `chat`, and returns the code the bot sent there. */
function pairUntilCode(d, id = SAM, chat = 5550001, at = 1) {
  d.fake.updates = [startMessage(tokenOf(start(d.at(minutes(at - 1)), id).link), chat)];
  assert.equal(check(d.at(minutes(at)), id).status, 'code');
  return sentCode(d);
}
const tokenOf = (link) => new URL(link).searchParams.get('start');
const startMessage = (token, chat = 5550001, extra = {}) => ({
  update_id: 1,
  message: { message_id: 1, text: '/start ' + token, chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false }, ...extra },
});

// ---------- starting ----------

test('a pairing link carries a random token that is stored only as a keyed hash and lasts 15 minutes', () => {
  const d = deployment();
  const first = start(d.at());
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.match(first.link, /^https:\/\/t\.me\/chorenest_dev_bot\?start=[abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ2346789]{16}$/);
  assert.equal(first.expires_at, minutes(15).toISOString());
  assert.match(pairingOf(d.db, SAM).token_hash, /^t1\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(d.db.snapshot()).includes(tokenOf(first.link)), 'the token itself is never stored');
  const second = start(d.at());
  assert.notEqual(tokenOf(second.link), tokenOf(first.link));
  assert.equal(rows(d.db, 'TELEGRAM_PAIRINGS').filter((r) => r.roommate_id === SAM).length, 1, 'one row per roommate, rewritten');
  assert.deepEqual(d.fake.calls, [], 'starting never calls Telegram');
});

test('without a bot token and bot name nothing can be paired, and nobody is asked to connect', () => {
  const d = deployment({ properties: { TELEGRAM_BOT_TOKEN: TOKEN } });
  failed(start(d.at()), 'TELEGRAM_NOT_CONFIGURED');
  failed(check(d.at()), 'TELEGRAM_NOT_CONFIGURED');
  const schedule = call(d.at(), 'getRotationSchedule', { token: sessionToken(d.at(), SAM) });
  assert.deepEqual([schedule.viewer.telegram_required, schedule.viewer.telegram_connected], [false, false]);
  const ready = call(deployment().at(), 'getRotationSchedule', { token: sessionToken(deployment().at(), SAM) });
  assert.deepEqual([ready.viewer.telegram_required, ready.viewer.telegram_connected], [true, false]);
});

// ---------- checking ----------

test('pressing Start sends a code to that chat; only entering it in the app links the chat, once', () => {
  const d = deployment();
  const link = start(d.at()).link;
  assert.deepEqual(check(d.at(minutes(1))), { ok: true, status: 'waiting' }, 'nothing pressed yet');
  d.fake.updates = [startMessage(tokenOf(link))];
  assert.deepEqual(check(d.at(minutes(2))), { ok: true, status: 'code' });
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '', 'pressing Start alone connects nothing');
  assert.equal(pairingOf(d.db, SAM).token_hash, '', 'the link works once');
  assert.equal(d.fake.sent.length, 1);
  assert.equal(d.fake.sent[0].chat_id, 5550001, 'the code goes only to the chat that pressed Start');
  assert.deepEqual(check(d.at(minutes(3))), { ok: true, status: 'code' });
  assert.equal(d.fake.sent.length, 1, 'checking again sends no second code');
  const code = sentCode(d);
  assert.ok(!JSON.stringify(d.db.snapshot()).includes(code), 'the code itself is never stored');
  assert.match(pairingOf(d.db, SAM).code_hash, /^t2\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(confirm(d.at(minutes(4)), code), { ok: true, status: 'connected' });
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550001);
  assert.deepEqual([pairingOf(d.db, SAM).code_hash, pairingOf(d.db, SAM).chat_id], ['', ''], 'the code works once');
  failed(confirm(d.at(minutes(5)), code), 'TELEGRAM_CODE_EXPIRED');
  assert.deepEqual(check(d.at(minutes(6))), { ok: true, status: 'connected' });
  assert.equal(call(d.at(minutes(6)), 'getRotationSchedule', { token: sessionToken(d.at(), SAM) }).viewer.telegram_connected, true);
  for (const url of d.fake.calls) {
    assert.ok(url.includes('/getUpdates') || url.includes('/sendMessage'), url);
    assert.ok(!/offset=/.test(url), 'updates are never confirmed, so no other environment can be starved');
  }
});

test('the code goes out while TELEGRAM_DRY_RUN is on, a pasted command with trailing whitespace still matches, and the log holds counts only', () => {
  const d = deployment({ properties: { ...CONFIGURED, TELEGRAM_DRY_RUN: 'true' } });
  const token = tokenOf(start(d.at()).link);
  const stranger = { update_id: 2, message: { message_id: 2, text: 'hello', chat: { id: 5550002, type: 'private' }, from: { id: 5550002, is_bot: false } } };
  d.fake.updates = [startMessage('wrongwrongwrong1'), stranger];
  const first = d.at(minutes(1));
  assert.equal(check(first).status, 'waiting');
  assert.ok(first.logs.includes('Telegram pairing check: 2 pending updates, 1 start commands, no match.'), first.logs.join('|'));
  d.fake.updates.push(startMessage(token + ' \n'));
  const second = d.at(minutes(2));
  assert.equal(check(second).status, 'code');
  assert.equal(d.fake.sent.length, 1, 'dry run covers reminders only; the code the roommate asked for is sent');
  const logged = first.logs.concat(second.logs).join('|');
  assert.ok(logged.includes('Telegram pairing check: 3 pending updates, 2 start commands, match.') && logged.includes('Telegram pairing code sent.'), logged);
  for (const secret of [token, TOKEN, '5550001', sentCode(d)]) assert.ok(!logged.includes(secret), 'no token, chat or code in the log');
});

test('a token binds to its roommate, its environment and its time: no one else can use it', () => {
  const d = deployment();
  const link = start(d.at(), SAM).link;
  d.fake.updates = [startMessage(tokenOf(link))];
  assert.deepEqual(check(d.at(minutes(1)), JO), { ok: true, status: 'none' }, 'Jo has no pairing, so Sam’s token does nothing for Jo');
  assert.equal(roommate(d.db, JO).telegram_chat_id, '');
  // A token issued in PROD, with the same roommate and message, never matches DEV: the hash covers the environment.
  const prod = deployment({ environment: 'PROD' });
  const prodLink = start(prod.at(), SAM).link;
  d.fake.updates = [startMessage(tokenOf(prodLink))];
  assert.deepEqual(check(d.at(minutes(1)), SAM), { ok: true, status: 'waiting' });
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '');
  // After 15 minutes the pairing is over, even for the right token.
  d.fake.updates = [startMessage(tokenOf(link))];
  assert.deepEqual(check(d.at(minutes(16)), SAM), { ok: true, status: 'expired' });
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '');
});

test('only a private chat started by its own user counts: not a group, a channel, a bot, another text or a guess', () => {
  const d = deployment();
  const token = tokenOf(start(d.at()).link);
  const bad = [
    startMessage(token, 5550001, { chat: { id: -1001234567890, type: 'supergroup' }, from: { id: 5550001 } }),
    startMessage(token, 5550001, { chat: { id: 5550001, type: 'channel' } }),
    startMessage(token, 5550001, { from: { id: 5559999, is_bot: false } }), // forwarded or spoofed: chat and sender differ
    startMessage(token, 5550001, { from: { id: 5550001, is_bot: true } }),
    startMessage(token, 5550001, { text: 'hello ' + token }),
    startMessage('AAAAAAAAAAAAAAAA'),
    startMessage(token.slice(0, 15)),
    { update_id: 9, edited_message: { text: '/start ' + token } },
    { update_id: 10 },
  ];
  d.fake.updates = bad;
  assert.deepEqual(check(d.at(minutes(1))), { ok: true, status: 'waiting' });
  assert.deepEqual(d.fake.sent, [], 'no code for any of them');
  d.fake.updates = [...bad, startMessage(token, 5550002)];
  assert.equal(check(d.at(minutes(2))).status, 'code');
  assert.equal(d.fake.sent[0].chat_id, 5550002);
  assert.equal(confirm(d.at(minutes(3)), sentCode(d)).status, 'connected');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550002);
});

test('a chat that belongs to someone else is refused, at Start and again at the code, and the link stays unused', () => {
  const d = deployment();
  assert.equal(confirm(d.at(minutes(2)), pairUntilCode(d, SAM, 5550001, 1)).status, 'connected');
  const jo = start(d.at(minutes(2)), JO).link;
  d.fake.updates = [startMessage(tokenOf(jo), 5550001)];
  failed(check(d.at(minutes(3)), JO), 'TELEGRAM_CHAT_IN_USE');
  assert.equal(roommate(d.db, JO).telegram_chat_id, '');
  assert.match(pairingOf(d.db, JO).token_hash, /^t1\./);
  assert.equal(d.fake.sent.length, 1, 'no code went to a chat another roommate owns');

  // The chat was free when its code was sent but is taken by the time the code is entered.
  const late = deployment();
  const code = pairUntilCode(late, SAM, 5550005, 1);
  late.db.getSheetByName('ROOMMATES').values.forEach((row, i, all) => { if (row[0] === JO) row[all[0].indexOf('telegram_chat_id')] = 5550005; });
  failed(confirm(late.at(minutes(2)), code), 'TELEGRAM_CHAT_IN_USE');
  assert.equal(roommate(late.db, SAM).telegram_chat_id, '');
  failed(confirm(late.at(minutes(3)), code), 'TELEGRAM_CODE_EXPIRED');
});

test('reconnecting replaces the chat only after a new verified pairing, and a legacy chat counts as connected', () => {
  const d = deployment();
  confirm(d.at(minutes(2)), pairUntilCode(d, SAM, 5550001, 1));
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550001);
  const again = start(d.at(minutes(3))).link;
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550001, 'asking for a new link changes nothing yet');
  d.fake.updates = [startMessage(tokenOf(again), 5550003)];
  assert.equal(check(d.at(minutes(4))).status, 'code');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550001, 'nor does pressing Start');
  assert.equal(confirm(d.at(minutes(5)), sentCode(d)).status, 'connected');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550003);

  const legacy = deployment({ properties: { ...CONFIGURED, RENT_TELEGRAM_CHATS: JSON.stringify({ [SAM_CODE]: '9100000000' }) } });
  const viewer = call(legacy.at(), 'getRotationSchedule', { token: sessionToken(legacy.at(), SAM) }).viewer;
  assert.equal(viewer.telegram_connected, true, 'a chat in the old list is not onboarded again');
  assert.equal(call(legacy.at(), 'getRotationSchedule', { token: sessionToken(legacy.at(), JO) }).viewer.telegram_connected, false);
});

// ---------- the confirmation code ----------

test('the code allows five tries, lasts ten minutes and belongs to one roommate, one chat and one environment', () => {
  const d = deployment();
  const code = pairUntilCode(d);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i++) failed(confirm(d.at(minutes(2)), wrong), 'TELEGRAM_CODE_INVALID');
  assert.equal(pairingOf(d.db, SAM).attempts, 4);
  failed(confirm(d.at(minutes(2)), 'abc'), 'TELEGRAM_CODE_EXPIRED', 'a fifth miss ends it, whatever it looks like');
  assert.equal(pairingOf(d.db, SAM).code_hash, '');
  failed(confirm(d.at(minutes(3)), code), 'TELEGRAM_CODE_EXPIRED');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '', 'the right code after five misses links nothing');

  const slow = deployment();
  const slowCode = pairUntilCode(slow);
  failed(confirm(slow.at(minutes(12)), slowCode), 'TELEGRAM_CODE_EXPIRED');
  assert.equal(roommate(slow.db, SAM).telegram_chat_id, '');

  // Another roommate cannot use it, and the same inputs hash differently in another environment.
  const shared = deployment();
  const samCode = pairUntilCode(shared, SAM, 5550001, 1);
  pairUntilCode(shared, JO, 5550002, 2);
  failed(confirm(shared.at(minutes(3)), samCode, JO), 'TELEGRAM_CODE_INVALID');
  assert.equal(roommate(shared.db, JO).telegram_chat_id, '');
  const args = [SAM, 5550001, 1773150000, samCode];
  const dev = d.at().get('telegramCodeHash_')(...args);
  assert.notEqual(deployment({ environment: 'PROD' }).at().get('telegramCodeHash_')(...args), dev);
  assert.notEqual(d.at().get('telegramCodeHash_')(SAM, 5550002, 1773150000, samCode), dev);
});

test('a code that cannot be saved is used up first, so the roommate starts again with a new link', () => {
  const d = deployment();
  const code = pairUntilCode(d);
  const sheet = d.db.getSheetByName('ROOMMATES');
  const original = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => ({ ...original(...args), setValues: () => { throw new Error('Service error: Spreadsheets'); } });
  failed(confirm(d.at(minutes(2)), code), 'TELEGRAM_CODE_EXPIRED');
  sheet.getRange = original;
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '');
  assert.equal(pairingOf(d.db, SAM).code_hash, '', 'used up before the save was tried');
  failed(confirm(d.at(minutes(3)), code), 'TELEGRAM_CODE_EXPIRED');
  assert.equal(confirm(d.at(minutes(5)), pairUntilCode(d, SAM, 5550001, 4)).status, 'connected');
});

test('if Telegram does not take the code, nothing waits for it and a new link is needed', () => {
  const d = deployment();
  const link = start(d.at()).link;
  d.fake.updates = [startMessage(tokenOf(link))];
  d.fake.sendStatus = 500;
  failed(check(d.at(minutes(1))), 'TELEGRAM_UNAVAILABLE');
  assert.deepEqual([pairingOf(d.db, SAM).token_hash, pairingOf(d.db, SAM).code_hash], ['', '']);
  assert.deepEqual(check(d.at(minutes(2))), { ok: true, status: 'none' });
});

test('Telegram being unreachable or a webhook being set fails closed with a fixed code and no token', () => {
  const d = deployment();
  start(d.at());
  d.fake.down = true;
  const result = check(d.at(minutes(1)));
  failed(result, 'TELEGRAM_UNAVAILABLE');
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  d.fake.down = false;
  const conflict = deployment({ db: d.db, fake: { calls: [], fetch: () => ({ getResponseCode: () => 409, getContentText: () => '{"ok":false}' }) } });
  failed(check(conflict.at(minutes(1))), 'TELEGRAM_UNAVAILABLE');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '');
});

// ---------- sessions: the check is a background call ----------

test('checking is a background call: it never renews the inactivity clock, but starting a pairing is use and does', () => {
  const d = deployment();
  const later = new Date(NOW.getTime() + 5 * 24 * 3600e3);
  const token = sessionToken(d.at(), SAM);
  assert.equal(call(d.at(later), 'checkTelegramPairing', { token }).ok, true);
  assert.equal(roommate(d.db, SAM).last_active_at, '', 'a background check writes nothing');
  assert.equal(call(d.at(later), 'startTelegramPairing', { token }).ok, true);
  assert.equal(roommate(d.db, SAM).last_active_at.toISOString(), later.toISOString());
});

// ---------- admin linking ----------

test('an admin can link a private chat ID that Telegram confirms, and nothing else', () => {
  const d = deployment({ fake: telegram({ chats: { 5550007: { id: 5550007, type: 'private' }, 5550008: { id: -5550008, type: 'group' }, 5550009: { id: 5550009, type: 'channel' } } }) });
  const link = (id, chat, project = d.at()) => call(project, 'adminLinkTelegramChat', { token: sessionToken(project, id), roommate_id: SAM, chat_id: chat });
  failed(link(SAM, '5550007'), 'FORBIDDEN');
  failed(link(ALEX, '-100123'), 'TELEGRAM_CHAT_INVALID');
  failed(link(ALEX, 'abc'), 'TELEGRAM_CHAT_INVALID');
  failed(link(ALEX, '5550009'), 'TELEGRAM_CHAT_INVALID');
  failed(link(ALEX, '4440000'), 'TELEGRAM_CHAT_INVALID');
  assert.equal(roommate(d.db, SAM).telegram_chat_id, '');
  const done = link(ALEX, '5550007');
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.account.chat_connected, true);
  assert.equal(roommate(d.db, SAM).telegram_chat_id, 5550007);
  const joTaken = call(d.at(), 'adminLinkTelegramChat', { token: sessionToken(d.at(), ALEX), roommate_id: JO, chat_id: '5550007' });
  failed(joTaken, 'TELEGRAM_CHAT_IN_USE');
  assert.equal(roommate(d.db, JO).telegram_chat_id, '');
});

test('the linked chat is where private reminders go, and the bot token never appears in a result or a log', () => {
  const d = deployment();
  const code = pairUntilCode(d);
  const result = confirm(d.at(minutes(2)), code);
  const project = d.at(minutes(3));
  assert.equal(project.get('rentChatOf_')({ chats: new Map() }, plain(project.get('SheetDb').list('ROOMMATES')).find((r) => r.roommate_id === SAM)), '5550001');
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  assert.ok(!project.logs.join('\n').includes(TOKEN));
  assert.ok(!project.logs.join('\n').includes(code));
});
