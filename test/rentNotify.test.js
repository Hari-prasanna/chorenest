'use strict';

// Private rent notifications (src/backend/RentNotify.js): the monthly reminder and the two payment messages.
// No real trigger, no network: Telegram is a fake that records what would have been sent.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const GROUP = '-1001234567890';
const [ALEX, SAM, JO, KIM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the collecting admin
const [ALEX_CODE, SAM_CODE, JO_CODE, KIM_CODE] = FIXTURES.ROOMMATES.map((r) => r.member_code);
const CHATS = { [ALEX_CODE]: '1001', [SAM_CODE]: '1002', [JO_CODE]: '1003', [KIM_CODE]: '1004' };
const LIVE = {
  TELEGRAM_BOT_TOKEN: TOKEN, APP_URL: 'https://chorenest.example.com/app', TELEGRAM_DRY_RUN: 'false',
  RENT_NOTIFICATIONS_ENABLED: 'true', RENT_TELEGRAM_CHATS: JSON.stringify(CHATS), RENT_COLLECTOR_MEMBER_CODE: ALEX_CODE,
};
const MARCH_10 = new Date('2026-03-10T08:30:00Z'); // 09:30 Berlin, winter time
const PREFIX = String.fromCharCode(0x200b);

const at = (date) => new Date(Date.parse(`${date}T09:30:00Z`) - (date >= '2026-03-29' && date < '2026-10-25' ? 2 : 1) * 3600 * 1000); // 09:30 Berlin
const rowFrom = (headers, record) => headers.map((header) => (header in record ? record[header] : ''));

function database({ statuses = [], payments = [] } = {}) {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  statuses.forEach((s, i) => sheets.RENT_STATUS.push(rowFrom(sheets.RENT_STATUS[0], {
    status_id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${i}`, month: PREFIX + (s.month || '2026-03'), pause_until: '', comment: '',
    created_at: new Date('2026-03-01T00:00:00Z'), updated_at: new Date('2026-03-02T00:00:00Z'), ...s,
  })));
  payments.forEach((p, i) => sheets.RENT_PAYMENTS.push(rowFrom(sheets.RENT_PAYMENTS[0], {
    payment_id: `cccccccc-cccc-4ccc-8ccc-00000000000${i}`, status: 'pending', created_at: new Date('2026-03-02T00:00:00Z'), ...p,
  })));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}

const ok = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true }) });
const answer = (code) => () => ({ getResponseCode: () => code, getContentText: () => JSON.stringify({ ok: code === 200 }) });
const app = (spreadsheet, { now = MARCH_10, properties = LIVE, urlFetch = ok, maintenance = false, lock } = {}) => loadProject({
  properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...properties }, spreadsheets: [spreadsheet], now, maintenance, urlFetch, ...(lock ? { lock } : {}),
});
const sends = (project) => project.fetches.map((f) => JSON.parse(f.options.payload));
const chatsReached = (project) => sends(project).map((m) => m.chat_id).sort();
const remind = (project) => plain(project.get('runScheduledRentReminder_')(project.get('new Date()')));
const state = (project) => (project.properties.RENT_REMINDER_STATE ? JSON.parse(project.properties.RENT_REMINDER_STATE) : null);
const tokenOf = (project, who) => asSignedIn(project, { roommate_id: who }).token;
let submissions = 0;
const pay = (project, who, request = {}) => plain(project.get('submitRentPayment')({ token: tokenOf(project, who), submission_id: 'sub-' + String(++submissions).padStart(16, '0'), month: '2026-03', amount_cents: 45000, ...request }));
const cancel = (project, who, id) => plain(project.get('cancelRentPayment')({ token: tokenOf(project, who), payment_id: id }));
const payments = (spreadsheet) => JSON.stringify(spreadsheet.getSheetByName('RENT_PAYMENTS').values);

// ---------- the monthly reminder: when ----------

test('it sends only on the 10th, 15th, 20th, 25th and 30th, and a missing 30th sends nothing', () => {
  const sendingDays = (month, days) => days.filter((day) => {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const project = app(database(), { now: at(date) });
    const result = remind(project);
    assert.equal(result.skipped, result.skipped ? 'NOT_REMINDER_DAY' : undefined, date);
    return result.skipped !== 'NOT_REMINDER_DAY';
  });
  assert.deepEqual(sendingDays('2026-03', Array.from({ length: 31 }, (_, i) => i + 1)), [10, 15, 20, 25, 30]);
  assert.deepEqual(sendingDays('2026-04', Array.from({ length: 30 }, (_, i) => i + 1)), [10, 15, 20, 25, 30], 'the 30th of a 30-day month');
  assert.deepEqual(sendingDays('2026-02', Array.from({ length: 28 }, (_, i) => i + 1)), [10, 15, 20, 25], 'February has no 30th and nothing replaces it');
  const project = app(database(), { now: at('2026-03-30') });
  assert.deepEqual(remind(project), { ok: true, date: '2026-03-30', dryRun: false, due: 4, sent: 4, failed: 0, unconfirmed: 0 }, 'summer time');
});

test('a run outside 08:30 to 12:00 Berlin does nothing, even on a reminder day', () => {
  for (const [hour, expected] of [['06:00', 'OUTSIDE_WINDOW'], ['07:29', 'OUTSIDE_WINDOW'], ['07:30', undefined], ['10:59', undefined], ['11:00', 'OUTSIDE_WINDOW']]) {
    const project = app(database(), { now: new Date(`2026-03-10T${hour}:00Z`) });
    assert.equal(remind(project).skipped, expected, hour);
    assert.equal(project.fetches.length, expected ? 0 : 4, hour);
  }
});

// ---------- the monthly reminder: who ----------

test('rent notifications are off unless the property says "true", and then nothing is read or sent', () => {
  for (const value of [undefined, '', 'false', 'yes', '1', 'on']) {
    const properties = { ...LIVE };
    if (value === undefined) delete properties.RENT_NOTIFICATIONS_ENABLED;
    else properties.RENT_NOTIFICATIONS_ENABLED = value;
    const project = app(database(), { properties });
    assert.deepEqual(remind(project), { ok: true, date: '2026-03-10', skipped: 'DISABLED' }, String(value));
    assert.deepEqual([project.fetches.length, state(project)], [0, null]);
  }
  assert.equal(remind(app(database(), { properties: { ...LIVE, RENT_NOTIFICATIONS_ENABLED: ' TRUE ' } })).sent, 4, 'case and spaces do not matter');
});

test('"update needed" and a month without a row are reminded; a paused or stopped month is not, and a pause that ended is', () => {
  const statuses = [
    { roommate_id: ALEX, status: 'update_needed' },
    { roommate_id: SAM, status: 'later_arrangement', pause_until: new Date('2026-03-19T23:00:00Z') }, // until Mar 20 (Berlin)
    { roommate_id: JO, status: 'rent_handled' },
    // Kim has no row for March
  ];
  const first = app(database({ statuses }), { now: at('2026-03-15') });
  assert.deepEqual(remind(first).sent, 2);
  assert.deepEqual(chatsReached(first), ['1001', '1004'], 'Sam is paused and Jo is stopped for the month');
  const twentieth = app(database({ statuses }), { now: at('2026-03-20') });
  assert.deepEqual(remind(twentieth).sent, 3);
  assert.deepEqual(chatsReached(twentieth), ['1001', '1002', '1004'], 'the pause date itself is the first day reminders are back; Jo stays stopped');
  const stopped = app(database({ statuses: [{ roommate_id: SAM, status: 'landlord_direct', pause_until: new Date('2026-03-12T23:00:00Z') }] }), { now: at('2026-03-30') });
  assert.equal(remind(stopped).sent, 4, 'a pause that ran out is reminded again');
});

test('each month starts on its own: last month’s status does not carry over', () => {
  const statuses = [{ roommate_id: SAM, status: 'rent_handled', month: '2026-02' }, { roommate_id: SAM, status: 'rent_handled', month: '2026-04' }];
  const project = app(database({ statuses }));
  assert.equal(remind(project).sent, 4);
  assert.ok(chatsReached(project).includes('1002'));
});

test('a reported or acknowledged payment never switches reminders off: only a status does', () => {
  const rows = [
    { roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 999999, status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: new Date('2026-03-05T00:00:00Z') },
    { roommate_id: JO, month: PREFIX + '2026-03', amount_cents: 45000, status: 'pending' },
  ];
  const project = app(database({ payments: rows }));
  assert.equal(remind(project).sent, 4);
  assert.deepEqual(chatsReached(project), ['1001', '1002', '1003', '1004']);
  assert.doesNotMatch(JSON.stringify(sends(project)), /paid|9,?999|full|settled/i, 'the message claims nothing about payment');
});

test('inactive roommates and roommates without a private chat are skipped', () => {
  const properties = { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [ALEX_CODE]: '1001', [SAM_CODE]: '1002', [KIM_CODE]: '1004' }) };
  const spreadsheet = database();
  const kim = spreadsheet.getSheetByName('ROOMMATES').values;
  kim.find((row) => row[0] === KIM)[kim[0].indexOf('active')] = false;
  const project = app(spreadsheet, { properties });
  assert.equal(remind(project).due, 2, 'Jo has no chat and Kim is inactive');
  assert.deepEqual(chatsReached(project), ['1001', '1002']);
});

test('the message greets the person, asks for a status update and offers one button into ChoreNest; no amount or comment', () => {
  const project = app(database({ payments: [{ roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 31337, comment: PREFIX + 'Secret payment note' }] }), { properties: { ...LIVE, TELEGRAM_CHAT_ID: GROUP } });
  remind(project);
  const messages = sends(project);
  const alex = messages.find((m) => m.chat_id === CHATS[ALEX_CODE]);
  assert.equal(alex.text, '<b>Rent reminder</b>\nHi Alex, your rent status for Mar 2026 is still “update needed”.\nUpdate it, or pause reminders, in Rent.');
  for (const message of messages) {
    assert.equal(message.parse_mode, 'HTML');
    assert.equal(message.disable_web_page_preview, true);
    assert.deepEqual(message.reply_markup, { inline_keyboard: [[{ text: 'Open ChoreNest', url: 'https://chorenest.example.com/app' }]] });
    assert.doesNotMatch(message.text, /313|Secret|http/);
  }
  assert.ok(!messages.some((m) => m.chat_id === GROUP), 'never the group');
  assert.equal(new Set(messages.map((m) => m.text)).size, messages.length, 'each person gets their own greeting');
});

test('a name is escaped for Telegram HTML and cut to a safe length', () => {
  const spreadsheet = database();
  const roommates = spreadsheet.getSheetByName('ROOMMATES');
  const name = roommates.values[0].indexOf('name');
  roommates.values[1][name] = '<i>Al&ex</i>';
  roommates.values[2][name] = 'X'.repeat(80);
  const project = app(spreadsheet);
  remind(project);
  const text = (code) => sends(project).find((m) => m.chat_id === CHATS[code]).text;
  assert.match(text(ALEX_CODE), /Hi &lt;i&gt;Al&amp;ex&lt;\/i&gt;, your/);
  assert.match(text(SAM_CODE), new RegExp('Hi X{30}, your'));
});

// ---------- once per recipient and date ----------

test('a second run on the same date sends nothing again, and the next reminder date sends again', () => {
  const spreadsheet = database();
  const project = app(spreadsheet);
  assert.equal(remind(project).sent, 4);
  const again = remind(project);
  assert.deepEqual([again.ok, again.due, again.sent], [true, 4, 0]);
  assert.equal(project.fetches.length, 4);
  assert.deepEqual(Object.values(state(project).entries), ['sent', 'sent', 'sent', 'sent']);
  const later = app(spreadsheet, { now: at('2026-03-15') });
  later.properties.RENT_REMINDER_STATE = project.properties.RENT_REMINDER_STATE;
  assert.equal(remind(later).sent, 4, 'a new date is a new claim');
  assert.equal(state(later).date, '2026-03-15');
  assert.equal(Object.keys(state(later).entries).length, 4, 'only today’s claims are kept');
});

test('a send that certainly failed is tried again; one that may have arrived never is', () => {
  const calls = [];
  const flaky = (url, options) => {
    const chat = JSON.parse(options.payload).chat_id;
    calls.push(chat);
    if (chat === '1002') return answer(400)();
    if (chat === '1003') throw new Error(`timeout calling ${url}`); // the request may have arrived
    return ok();
  };
  const project = app(database(), { urlFetch: flaky });
  assert.deepEqual(remind(project), { ok: false, date: '2026-03-10', dryRun: false, due: 4, sent: 2, failed: 1, unconfirmed: 1 });
  const entries = state(project).entries;
  assert.deepEqual(Object.keys(entries).map((id) => entries[id]).sort(), ['failed', 'sent', 'sent', 'unconfirmed']);
  calls.length = 0;
  const retry = remind(project);
  assert.deepEqual(calls, ['1002'], 'only the certain failure is retried');
  assert.equal(retry.failed, 1);
});

test('a concurrent run that cannot get the lock sends nothing', () => {
  const lock = { events: [], held: false, deny: true };
  const project = app(database(), { lock });
  assert.deepEqual(remind(project), { ok: false, date: '2026-03-10', skipped: 'BUSY' });
  assert.equal(project.fetches.length, 0);
});

// ---------- configuration and privacy ----------

test('a dry run (the DEV default) builds the message and sends, claims and writes nothing', () => {
  for (const properties of [{ ...LIVE, TELEGRAM_DRY_RUN: undefined }, { ...LIVE, TELEGRAM_DRY_RUN: 'true' }]) {
    const project = app(database(), { properties });
    const result = remind(project);
    assert.deepEqual([result.ok, result.dryRun, result.due, project.fetches.length, state(project)], [true, true, 4, 0, null]);
    assert.match(result.text, /^<b>Rent reminder<\/b>\nHi there, your rent status/, 'no real name in a dry run');
  }
});

test('only private chats are used: the group, channels, negative IDs, numbers and shared IDs are dropped, and nothing falls back to the group', () => {
  const chats = { [ALEX_CODE]: GROUP, [SAM_CODE]: '@household', [JO_CODE]: 1003, [KIM_CODE]: '-42' };
  const project = app(database(), { properties: { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify(chats) } });
  assert.deepEqual([remind(project).due, project.fetches.length], [0, 0]);
  const shared = app(database(), { properties: { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [ALEX_CODE]: '1001', [SAM_CODE]: '1002', [JO_CODE]: '1002', [KIM_CODE]: '1004' }) } });
  assert.deepEqual([remind(shared).due, chatsReached(shared)], [2, ['1001', '1004']], 'an ID listed for two people reaches neither');
  for (const raw of [undefined, '', 'not json', '[]', '"1001"', 'null', '{"__proto__": "1001"}']) {
    const properties = { ...LIVE };
    if (raw === undefined) delete properties.RENT_TELEGRAM_CHATS;
    else properties.RENT_TELEGRAM_CHATS = raw;
    const bare = app(database(), { properties });
    assert.deepEqual([remind(bare).due, bare.fetches.length], [0, 0], String(raw));
  }
  const open = app(database());
  remind(open);
  for (const project of [open, shared]) assert.ok(!chatsReached(project).includes(GROUP));
});

test('without a valid bot token nothing is claimed or sent', () => {
  const project = app(database(), { properties: { ...LIVE, TELEGRAM_BOT_TOKEN: 'nope' } });
  assert.deepEqual(remind(project), { ok: false, date: '2026-03-10', error: 'TELEGRAM_NOT_CONFIGURED' });
  assert.deepEqual([project.fetches.length, state(project)], [0, null]);
});

test('a missing RENT_STATUS sheet (before the migration) is reported as a code and sends nothing', () => {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).filter((name) => name !== 'RENT_STATUS').map((name) => [name, fixtureSheet(name)]));
  const project = app(new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets }));
  assert.deepEqual(remind(project), { ok: false, date: '2026-03-10', error: 'RENT_REMINDER_NOT_BUILT' });
  assert.equal(project.fetches.length, 0);
});

test('logs and results hold codes and counts only: no token, chat ID, name, amount or comment', () => {
  const statuses = [{ roommate_id: SAM, status: 'later_arrangement', comment: PREFIX + 'Secret arrangement', pause_until: new Date('2026-03-19T23:00:00Z') }];
  const project = app(database({ statuses, payments: [{ roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 31337, comment: PREFIX + 'Secret payment note' }] }), { urlFetch: answer(500) });
  const result = remind(project);
  const everything = JSON.stringify([result, project.logs, project.events]);
  for (const secret of [TOKEN, '1001', '1002', '1003', '1004', GROUP, 'Alex Example', 'Sam Example', 'Jo Example', 'Kim Example', '31337', '313.37', 'Secret']) {
    assert.ok(!everything.includes(secret), `${secret} must not appear`);
  }
});

// ---------- the trigger ----------

test('installing creates exactly one daily trigger at 9:00 Berlin, replaces an earlier one, and leaves the Friday trigger alone', () => {
  const project = app(database(), { maintenance: true });
  project.get('installFridayReminder_')();
  assert.match(project.get('installRentReminder_')(), /daily between 9:00 and 10:00 Berlin time; it sends only on the 10th, 15th, 20th, 25th and 30th\./);
  project.get('installRentReminder_')();
  const rent = project.triggers.filter((t) => t.handler === 'runRentReminder');
  assert.equal(rent.length, 1, 'installing again does not add a second trigger');
  assert.deepEqual(plain(rent[0].spec), { everyDays: 1, hour: 9, timeZone: 'Europe/Berlin' });
  assert.equal(project.triggers.filter((t) => t.handler === 'runFridayReminder').length, 1);
  assert.deepEqual(project.fetches, [], 'installing sends nothing');
  assert.equal(project.get('removeRentReminder_')(), 'Rent reminder removed.');
  assert.deepEqual(project.triggers.map((t) => t.handler), ['runFridayReminder'], 'removing leaves the Friday trigger');
  assert.equal(project.get('removeRentReminder_')(), 'There was no rent reminder to remove.');
  assert.equal(project.get('removeFridayReminder_')(), 'Friday reminder removed.');
  for (const name of ['installRentReminder_', 'removeRentReminder_', 'previewRentReminder_']) {
    assert.throws(() => app(database(), { maintenance: false }).get(name)(), /Maintenance is closed/, name);
  }
});

test('the entry point refuses fabricated events and another trigger’s event, and runs for its own trigger', () => {
  const project = app(database(), { maintenance: true });
  project.get('installFridayReminder_')();
  project.get('installRentReminder_')();
  for (const event of [undefined, null, {}, { triggerUid: 'guess' }, { triggerUid: project.triggers.find((t) => t.handler === 'runFridayReminder').uid }]) {
    assert.deepEqual(plain(project.get('runRentReminder')(event)), { ok: false, error: 'NOT_A_TRIGGER' });
  }
  assert.equal(project.fetches.length, 0);
  const own = plain(project.get('runRentReminder')({ triggerUid: project.triggers.find((t) => t.handler === 'runRentReminder').uid }));
  assert.equal(own.sent, 4);
  const friday = plain(project.get('runFridayReminder')({ triggerUid: project.triggers.find((t) => t.handler === 'runRentReminder').uid }));
  assert.deepEqual(friday, { ok: false, error: 'NOT_A_TRIGGER' }, 'the other handler does not accept the rent trigger either');
});

test('the preview reports counts and setting names, never a name, chat or message', () => {
  const project = app(database(), { maintenance: true });
  const preview = plain(project.get('previewRentReminder_')());
  assert.deepEqual(preview, { enabled: true, dryRun: false, chats: 4, due: 4, missing: [], wouldSend: true });
  const bare = app(database(), { maintenance: true, properties: { ...LIVE, RENT_NOTIFICATIONS_ENABLED: undefined, RENT_TELEGRAM_CHATS: undefined, TELEGRAM_BOT_TOKEN: undefined } });
  assert.deepEqual(plain(bare.get('previewRentReminder_')()), { enabled: false, dryRun: false, chats: 0, due: 0, missing: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT'], wouldSend: false });
  assert.equal(project.fetches.length + bare.fetches.length, 0);
});

// ---------- payment notifications ----------

test('a new payment report tells the collecting admin privately, once, without amount or comment', () => {
  const lock = { events: [], held: false };
  const project = app(database(), { lock, urlFetch: () => (lock.events.push('telegram'), ok()) });
  const result = pay(project, JO, { amount_cents: 31337, comment: 'Secret note' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(sends(project).map((m) => m.chat_id), ['1001'], 'only the collector’s private chat');
  assert.equal(sends(project)[0].text, '<b>Rent payment reported</b>\nHi Alex, Jo Example reported a payment for Mar 2026.\nYou can see it in Rent, Household.');
  assert.equal(sends(project)[0].parse_mode, 'HTML');
  assert.equal(sends(project)[0].disable_web_page_preview, true);
  assert.deepEqual(sends(project)[0].reply_markup, { inline_keyboard: [[{ text: 'Open ChoreNest', url: 'https://chorenest.example.com/app' }]] });
  assert.doesNotMatch(JSON.stringify(sends(project)), /313|Secret/);
  assert.deepEqual(lock.events.slice(-4), ['lock', 'flush', 'unlock', 'telegram'], 'sent after the write is flushed and the lock released');
  assert.ok(!JSON.stringify([project.logs, project.events]).match(/1001|Jo Example|313|Secret|123456789:AA/));
});

test('a duplicate, refused or invalid report sends nothing, and neither does the collecting admin’s own', () => {
  const spreadsheet = database();
  const project = app(spreadsheet);
  assert.equal(pay(project, JO, { submission_id: 'notice-key-000000001', amount_cents: 100 }).duplicate, false);
  assert.equal(pay(project, JO, { submission_id: 'notice-key-000000001', amount_cents: 100 }).duplicate, true);
  assert.equal(project.fetches.length, 1, 'the repeat is not a new report');
  const later = app(spreadsheet, { now: new Date(MARCH_10.getTime() + 3600 * 1000) });
  assert.equal(pay(later, JO, { submission_id: 'notice-key-000000001', amount_cents: 100 }).duplicate, true, 'a retry long after the first report is still the same payment');
  assert.equal(later.fetches.length, 0, 'and it sends nothing');
  assert.equal(pay(project, JO, { amount_cents: 100 }).duplicate, true, 'the same payment under a new key within the minute');
  assert.equal(project.fetches.length, 1, 'is not a new report either');
  for (const bad of [{ month: '2020-01' }, { amount_cents: 0 }, { amount_cents: 1.5 }, { comment: 'x'.repeat(1001) }, { extra: true }]) assert.equal(pay(project, KIM, bad).ok, false);
  assert.equal(pay(project, ALEX, { amount_cents: 200 }).ok, true, 'the collector may report their own payment');
  assert.equal(project.fetches.length, 1, 'but is not told about it');
});

test('one key is one message: a late retry, a reused key, a cancel and a retry of a cancelled payment send nothing more', () => {
  const spreadsheet = database();
  const project = app(spreadsheet);
  const key = 'one-message-key-00001';
  const sent = pay(project, JO, { submission_id: key, amount_cents: 2500 });
  assert.equal(project.fetches.length, 1);
  const late = app(spreadsheet, { now: new Date(MARCH_10.getTime() + 2 * 3600 * 1000) }); // the unconfirmed request arriving long after
  assert.equal(pay(late, JO, { submission_id: key, amount_cents: 2500 }).duplicate, true);
  assert.equal(pay(late, JO, { submission_id: key, amount_cents: 9900 }).error.code, 'RENT_SUBMISSION_USED', 'the page reused the key for its next draft');
  assert.equal(late.fetches.length, 0);
  assert.equal(cancel(project, JO, sent.payment.payment_id).ok, true);
  assert.equal(pay(project, JO, { submission_id: key, amount_cents: 2500 }).error.code, 'RENT_RECENTLY_CANCELLED');
  assert.equal(project.fetches.length, 1, 'only the report itself was sent');
  assert.equal(project.get('typeof adminAcknowledgeRentPayment'), 'undefined', 'and nobody is told about an acknowledgement any more');
});

test('without a collecting admin a payment is stored and nobody is messaged', () => {
  const project = app(database(), { properties: { ...LIVE, RENT_COLLECTOR_MEMBER_CODE: '' } });
  assert.equal(pay(project, JO).ok, true);
  assert.equal(project.fetches.length, 0);
});

test('a Telegram failure changes nothing that was stored and does not change the answer', () => {
  for (const urlFetch of [answer(400), answer(500), () => { throw new Error('no route'); }]) {
    const quiet = database();
    const quietResult = pay(app(quiet, { properties: { ...LIVE, RENT_NOTIFICATIONS_ENABLED: 'false' } }), JO);
    const spreadsheet = database();
    const project = app(spreadsheet, { urlFetch });
    const result = pay(project, JO);
    assert.equal(project.fetches.length, 1, 'a send was attempted');
    assert.deepEqual([result.ok, result.duplicate, result.payment.status, result.payment.amount_cents], [quietResult.ok, quietResult.duplicate, quietResult.payment.status, quietResult.payment.amount_cents]);
    assert.equal(spreadsheet.getSheetByName('RENT_PAYMENTS').values.length, quiet.getSheetByName('RENT_PAYMENTS').values.length, 'the payment is stored');
  }
});

test('off by default, quiet in a dry run, and nothing without a private chat or a token', () => {
  const cases = [
    { ...LIVE, RENT_NOTIFICATIONS_ENABLED: undefined },
    { ...LIVE, TELEGRAM_DRY_RUN: undefined },
    { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [SAM_CODE]: '1002' }) }, // the collector has no chat
    { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [ALEX_CODE]: GROUP }) }, // the group is never a recipient
    { ...LIVE, TELEGRAM_BOT_TOKEN: 'nope' },
  ];
  for (const properties of cases) {
    const project = app(database(), { properties });
    assert.equal(pay(project, JO).ok, true);
    assert.equal(project.fetches.length, 0, JSON.stringify(Object.keys(properties).filter((k) => properties[k] === undefined)));
  }
});

test('changing a status never sends a message', () => {
  const project = app(database());
  assert.equal(plain(project.get('setRentStatus')({ token: tokenOf(project, SAM), month: '2026-03', status: 'rent_handled' })).ok, true);
  assert.equal(project.fetches.length, 0);
});

test('payments are unchanged by a reminder run', () => {
  const spreadsheet = database();
  const before = payments(spreadsheet);
  remind(app(spreadsheet));
  assert.equal(payments(spreadsheet), before);
});

// ---------- a pause saved while the job waits for its lock ----------

test('a pause saved just before the job takes its lock is honoured, and Telegram is called after the lock is released', () => {
  const spreadsheet = database();
  const saver = app(spreadsheet); // the member's own request: another execution on the same Sheet
  const lock = { events: [], held: false };
  let saved = false;
  // The job reads `deny` when it asks for the lock; at that moment Sam's save lands first, as if it had just won the lock.
  Object.defineProperty(lock, 'deny', {
    get() {
      if (!saved) {
        saved = true;
        const pause = plain(saver.get('setRentStatus')({ token: tokenOf(saver, SAM), month: '2026-03', status: 'later_arrangement', pause_until: '2026-03-20' }));
        assert.equal(pause.ok, true, JSON.stringify(pause));
      }
      return false;
    },
  });
  const project = app(spreadsheet, { lock, urlFetch: () => (lock.events.push('telegram'), ok()) });
  const result = remind(project);
  assert.equal(saved, true, 'the save happened before the job held the lock');
  assert.deepEqual([result.due, result.sent], [3, 3]);
  assert.deepEqual(chatsReached(project), ['1001', '1003', '1004'], 'Sam paused first, so Sam is not reminded');
  assert.equal(state(project).entries[SAM], undefined, 'and was never claimed');
  const events = lock.events.filter((event) => event !== 'flush');
  assert.ok(events.indexOf('telegram') > events.indexOf('unlock'), 'the first send comes after the claim released the lock');
  assert.equal(events.slice(0, events.indexOf('unlock') + 1).includes('telegram'), false);
});

// ---------- confirmed paid, and verified chats ----------

test('a month the member confirmed as paid stops their reminders for that month only, and a partial payment does not', () => {
  const statuses = [{ roommate_id: SAM, status: 'paid' }];
  const march = app(database({ statuses, payments: [{ roommate_id: JO, month: PREFIX + '2026-03', amount_cents: 10000 }] }), { now: at('2026-03-20') });
  assert.equal(remind(march).sent, 3);
  assert.deepEqual(chatsReached(march), ['1001', '1003', '1004'], 'Sam confirmed the month; Jo only reported a partial payment');
  const april = app(database({ statuses }), { now: at('2026-04-10') });
  assert.equal(remind(april).sent, 4, 'a new month asks again');
});

test('a verified chat stored in the Sheet is used before the hand-kept list, and a person with only that chat is reminded', () => {
  const spreadsheet = database();
  const roommates = spreadsheet.getSheetByName('ROOMMATES').values;
  const column = roommates[0].indexOf('telegram_chat_id');
  roommates.find((row) => row[0] === SAM)[column] = 7000002;
  roommates.find((row) => row[0] === KIM)[column] = 7000004;
  const project = app(spreadsheet, { properties: { ...LIVE, RENT_TELEGRAM_CHATS: JSON.stringify({ [ALEX_CODE]: '1001', [SAM_CODE]: '1002' }) } });
  assert.equal(remind(project).sent, 3);
  assert.deepEqual(chatsReached(project), ['1001', '7000002', '7000004'].sort());
  assert.ok(!chatsReached(project).includes('1002'));
});
