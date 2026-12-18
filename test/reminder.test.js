'use strict';

// The scheduled cleaning reminders (src/backend/Reminder.js): the daily trigger, Berlin Fridays, vacations, overdue turns
// (every second day after the deadline), the private recipient, once-per-period delivery, concurrency and failures.
// No real trigger, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const GROUP = '-1001234567890'; // the old household chat: never used any more
const CHATS = Object.fromEntries(FIXTURES.ROOMMATES.map((r, i) => [r.member_code, String(9100000000 + (i + 1) * 100)]));
const LIVE = { TELEGRAM_BOT_TOKEN: TOKEN, APP_URL: 'https://chorenest.example.com/app', TELEGRAM_DRY_RUN: 'false', RENT_TELEGRAM_CHATS: JSON.stringify(CHATS) };
const FRIDAY = new Date('2026-01-16T08:30:00Z'); // Friday 09:30 Berlin (winter time)
const NEXT_FRIDAY = new Date('2026-01-23T08:30:00Z');
const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const [ALEX_CODE, SAM_CODE, JO_CODE] = FIXTURES.ROOMMATES.map((r) => r.member_code);
const sentTo = (project) => project.fetches.map((f) => JSON.parse(f.options.payload).chat_id);
const SHEETS = Object.keys(FIXTURES);
const rowFor = (sheet, record) => fixtureSheet(sheet)[0].map((h) => (h in record ? record[h] : ''));
const alexDone = rowFor('CLEANING_LOGS', { log_id: 'l1', rotation_id: '33333333-3333-4333-8333-333333333333', roommate_id: ALEX, due_date: new Date('2026-01-11T23:00:00Z'), outcome: 'completed', resolved_at: new Date('2026-01-11T12:00:00Z'), completed_at: new Date('2026-01-11T12:00:00Z') });

function database({ logs = [alexDone], vacations = [], swaps = [] } = {}) {
  const sheets = Object.fromEntries(SHEETS.map((name) => [name, fixtureSheet(name)]));
  sheets.CLEANING_LOGS = [sheets.CLEANING_LOGS[0], ...logs];
  sheets.SWAPS = [sheets.SWAPS[0], ...swaps];
  sheets.VACATIONS = [sheets.VACATIONS[0], ...vacations];
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}

const ok = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true }) });
function app(spreadsheet, { now = FRIDAY, properties = LIVE, urlFetch = ok, maintenance = false, lock } = {}) {
  return loadProject({
    properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...properties },
    spreadsheets: [spreadsheet], now, maintenance, urlFetch, ...(lock ? { lock } : {}),
  });
}
const run = (project) => plain(project.get('runScheduledReminder_')(project.get('new Date()')));
const state = (project) => (project.properties.REMINDER_STATE ? JSON.parse(project.properties.REMINDER_STATE) : null);

// ---------- the trigger ----------

test('installing creates exactly one daily trigger at 9:00 Berlin, replacing any earlier one; removing deletes it', () => {
  const project = app(database(), { maintenance: true });
  assert.match(project.get('installFridayReminder_')(), /daily between 9:00 and 10:00 Berlin time/);
  project.get('installFridayReminder_')();
  assert.equal(project.triggers.length, 1, 'installing again does not add a second trigger');
  assert.deepEqual(plain(project.triggers[0].spec), { everyDays: 1, hour: 9, timeZone: 'Europe/Berlin' });
  assert.equal(project.triggers[0].handler, 'runFridayReminder');
  assert.deepEqual(project.fetches, [], 'installing sends nothing');
  assert.equal(state(project), null);
  assert.equal(project.get('removeFridayReminder_')(), 'Friday reminder removed.');
  assert.equal(project.triggers.length, 0);
  assert.equal(project.get('removeFridayReminder_')(), 'There was no Friday reminder to remove.');

  for (const options of [{ maintenance: false }, { activeUser: 'roommate@example.com' }]) {
    const closed = loadProject({ properties: { ENVIRONMENT: 'DEV' }, maintenance: true, ...options, ...(options.maintenance === false ? { maintenance: false } : {}) });
    assert.throws(() => closed.get('installFridayReminder_')());
    assert.equal(closed.triggers.length, 0);
  }
});

test('the trigger handler refuses anything but this project’s own reminder trigger, so a browser call does nothing', () => {
  const project = app(database(), { maintenance: true });
  project.get('installFridayReminder_')();
  const handler = project.get('runFridayReminder');
  for (const event of [undefined, null, {}, 'x', { triggerUid: '' }, { triggerUid: 'guessed-123' }, { triggerUid: 42 }]) {
    assert.deepEqual(plain(handler(event)), { ok: false, error: 'NOT_A_TRIGGER' });
  }
  assert.deepEqual(project.fetches, []);
  assert.equal(state(project), null);
  const result = plain(handler({ triggerUid: project.triggers[0].uid, authMode: 'FULL' }));
  assert.equal(result.status, 'sent');
  assert.equal(project.fetches.length, 1);
});

// ---------- Berlin Fridays and DST ----------

test('the run only acts on a Berlin Friday, and the reminder week is that Friday’s Berlin date across both clock changes', () => {
  const project = app(database());
  const week = project.get('reminderWeek_');
  const friday = project.get('isBerlinFriday_');
  const cases = [
    ['2026-01-15T23:30:00Z', true, '2026-01-16'], // Thursday 23:30 UTC is already Friday 00:30 in Berlin (winter)
    ['2026-01-16T22:59:59Z', true, '2026-01-16'],
    ['2026-01-16T23:00:00Z', false, '2026-01-17'], // Saturday 00:00 Berlin
    ['2026-03-27T08:00:00Z', true, '2026-03-27'], // the Friday before the spring change (CET)
    ['2026-04-03T07:00:00Z', true, '2026-04-03'], // the Friday after it (CEST): 09:00 Berlin
    ['2026-07-03T22:30:00Z', false, '2026-07-04'], // 00:30 Saturday in summer
    ['2026-10-23T07:30:00Z', true, '2026-10-23'], // the Friday before the autumn change (CEST)
    ['2026-10-30T08:30:00Z', true, '2026-10-30'], // the Friday after it (CET)
    ['2026-01-14T08:30:00Z', false, '2026-01-14'], // Wednesday
  ];
  for (const [iso, isFriday, key] of cases) {
    assert.equal(friday(new Date(iso)), isFriday, iso);
    assert.equal(week(new Date(iso)), key, iso);
  }
  const thursday = app(database(), { now: new Date('2026-01-15T08:30:00Z') });
  assert.deepEqual(run(thursday), { ok: true, week: '2026-01-15', skipped: 'NOT_OVERDUE_DAY' });
  assert.deepEqual(thursday.fetches, [], 'a day that is neither a Friday nor an overdue day sends nothing');
});

test('the run acts only on a Berlin Friday morning (08:30-12:00), in winter and summer time, and sends nothing outside it', () => {
  const window = app(database()).get('isReminderWindow_');
  const cases = [
    ['2026-01-16T07:29:59Z', false], ['2026-01-16T07:30:00Z', true], // 08:29:59 / 08:30:00 Berlin (CET)
    ['2026-01-16T10:59:59Z', true], ['2026-01-16T11:00:00Z', false], // 11:59:59 / 12:00:00 Berlin
    ['2026-07-03T06:29:59Z', false], ['2026-07-03T06:30:00Z', true], // 08:29:59 / 08:30:00 Berlin (CEST)
    ['2026-07-03T09:59:59Z', true], ['2026-07-03T10:00:00Z', false],
    ['2026-01-16T00:00:00Z', false], ['2026-01-16T20:00:00Z', false],
  ];
  for (const [iso, inside] of cases) assert.equal(window(new Date(iso)), inside, iso);
  for (const iso of ['2026-01-16T06:00:00Z', '2026-01-16T14:00:00Z', '2026-01-16T22:30:00Z']) {
    const project = app(database(), { now: new Date(iso) });
    assert.deepEqual(run(project), { ok: true, week: '2026-01-16', skipped: 'OUTSIDE_WINDOW' }, iso);
    assert.deepEqual(project.fetches, [], iso);
    assert.equal(state(project), null, 'a refused run does not claim the week');
  }
  // A valid trigger event does not bypass the time check.
  const early = app(database(), { now: new Date('2026-01-16T06:00:00Z'), maintenance: true });
  early.get('installFridayReminder_')();
  assert.equal(plain(early.get('runFridayReminder')({ triggerUid: early.triggers[0].uid })).skipped, 'OUTSIDE_WINDOW');
  assert.deepEqual(early.fetches, []);
});

// ---------- the message: vacations and overdue turns ----------

test('a vacation skip is recorded under the lock before the message is built, so the message names who really cleans', () => {
  const vacation = rowFor('VACATIONS', { vacation_id: 'v1', roommate_id: SAM, start_date: new Date('2026-01-14T23:00:00Z'), return_date: new Date('2026-01-19T23:00:00Z'), created_at: new Date('2026-01-15T09:00:00Z') });
  const spreadsheet = database({ vacations: [vacation] });
  const project = app(spreadsheet);
  const result = run(project);
  assert.equal(result.status, 'sent');
  const text = JSON.parse(project.fetches[0].options.payload).text;
  assert.match(text, /Hi Jo, it’s your turn to clean: Sat 17 – Sun 18 Jan\./);
  assert.deepEqual(sentTo(project), [CHATS[JO_CODE]], 'and it goes to Jo’s private chat');
  // The page, after the same reconciliation, agrees.
  const page = plain(project.get('getRotationSchedule')({ token: project.get('issueSessionToken_')(project.get('SheetDb').list('ROOMMATES').find((r) => r.roommate_id === SAM), project.get('new Date()')) }));
  assert.equal(page.current.assignee.name, 'Jo Example');
  assert.doesNotMatch(text, /Sam/);
  const [, ...logs] = spreadsheet.getSheetByName('CLEANING_LOGS').values;
  const headers = spreadsheet.getSheetByName('CLEANING_LOGS').values[0];
  assert.deepEqual(logs.map((row) => row[headers.indexOf('outcome')]), ['completed', 'vacation_skipped'], 'the skip is in the Sheet, once');
  assert.ok(project.lock.events.filter((e) => e === 'lock').length >= 3, 'reconciling, claiming and finishing each take the lock');
});

test('an overdue turn on a Friday is reported as overdue, and still only once that week', () => {
  const project = app(database({ logs: [] })); // Alex's weekend of 10–11 Jan was never marked
  assert.equal(run(project).status, 'sent');
  assert.match(JSON.parse(project.fetches[0].options.payload).text, /Hi Alex, your turn for Sat 10 – Sun 11 Jan is overdue\./);
  assert.equal(run(project).skipped, 'ALREADY_SENT');
  assert.equal(project.fetches.length, 1);
});

// ---------- overdue reminders: every second day after the deadline, never on a Friday ----------

// Alex's weekend of 10-11 Jan was never marked, so the turn was due Monday 12 Jan 00:00 Berlin and stays his until done.
const overdueState = (project) => (project.properties.OVERDUE_REMINDER_STATE ? JSON.parse(project.properties.OVERDUE_REMINDER_STATE) : null);
const day = (iso) => new Date(iso + 'T08:30:00Z'); // 09:30 Berlin in winter

test('an overdue turn is reminded on its second day, then every second day, and not on the days between', () => {
  const spreadsheet = database({ logs: [] });
  const sent = [];
  for (const iso of ['2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-17', '2026-01-18', '2026-01-19', '2026-01-20']) {
    const project = app(spreadsheet, { now: day(iso) });
    const result = run(project);
    if (result.status === 'sent') sent.push([iso, JSON.parse(project.fetches[0].options.payload).text]);
    else assert.equal(result.skipped, 'NOT_OVERDUE_DAY', iso);
  }
  assert.deepEqual(sent.map(([iso]) => iso), ['2026-01-14', '2026-01-18', '2026-01-20'], 'days 2, 6 and 8 after the deadline; day 4 is the Friday');
  for (const [, text] of sent) {
    assert.match(text, /<b>Cleaning turn overdue<\/b>/);
    assert.match(text, /Hi Alex, your turn for Sat 10 – Sun 11 Jan is overdue\./);
  }
});

test('the same overdue day is sent once, a Friday is covered by the Friday reminder alone, and the two never overlap', () => {
  const spreadsheet = database({ logs: [] });
  const wednesday = app(spreadsheet, { now: day('2026-01-14') });
  assert.equal(run(wednesday).status, 'sent');
  assert.deepEqual(sentTo(wednesday), [CHATS[ALEX_CODE]], 'to the private chat of the person whose turn it is');
  assert.deepEqual(run(wednesday), { ok: true, week: '2026-01-14', skipped: 'ALREADY_SENT' });
  assert.equal(wednesday.fetches.length, 1);
  assert.equal(overdueState(wednesday).status, 'sent');
  assert.equal(state(wednesday), null, 'the Friday state is untouched');

  const friday = app(spreadsheet, { now: FRIDAY, properties: { ...LIVE, OVERDUE_REMINDER_STATE: wednesday.properties.OVERDUE_REMINDER_STATE } });
  assert.equal(run(friday).status, 'sent');
  assert.equal(friday.fetches.length, 1, 'day 4 is a Friday: one message, not two');
  assert.equal(state(friday).week, '2026-01-16');
  assert.equal(overdueState(friday).week, overdueState(wednesday).week, 'and the overdue state is left as it was');
  assert.equal(run(friday).skipped, 'ALREADY_SENT');
});

test('an overdue reminder stops once the turn is done, and is not sent for a turn that is not overdue', () => {
  const done = database({ logs: [alexDone] }); // Alex cleaned the 10-11 Jan weekend
  const wednesday = app(done, { now: day('2026-01-14') });
  assert.deepEqual(run(wednesday), { ok: true, week: '2026-01-14', skipped: 'NOT_OVERDUE_DAY' });
  assert.deepEqual(wednesday.fetches, []);
  // Done after the run decided but before the send: the message is checked again and nothing goes out.
  const finished = app(done, { now: day('2026-01-14') });
  assert.deepEqual(plain(finished.get('sendFridayReminder_')({ overdueOnly: true })), { ok: false, dryRun: false, delivered: 'no', error: 'NOT_OVERDUE' });
  assert.deepEqual(finished.fetches, []);
});

test('a certain failure releases the overdue day, an uncertain one is never retried, a dry run sends and claims nothing', () => {
  const spreadsheet = database({ logs: [] });
  const rejected = app(spreadsheet, { now: day('2026-01-14'), urlFetch: () => ({ getResponseCode: () => 403, getContentText: () => '{}' }) });
  assert.equal(run(rejected).status, 'failed');
  const retry = app(spreadsheet, { now: day('2026-01-14'), properties: { ...LIVE, OVERDUE_REMINDER_STATE: rejected.properties.OVERDUE_REMINDER_STATE } });
  assert.equal(run(retry).status, 'sent', 'released, so a rerun sends');

  const unsure = app(spreadsheet, { now: day('2026-01-14'), urlFetch: () => { throw new Error('Timeout'); } });
  assert.equal(run(unsure).status, 'unconfirmed');
  assert.equal(run(unsure).skipped, 'UNCONFIRMED');
  assert.equal(unsure.fetches.length, 1);

  const dry = app(spreadsheet, { now: day('2026-01-14'), properties: { ...LIVE, TELEGRAM_DRY_RUN: '' } });
  const result = run(dry);
  assert.equal(result.dryRun, true);
  assert.match(result.text, /overdue/);
  assert.deepEqual(dry.fetches, []);
  assert.equal(overdueState(dry), null);
});

// ---------- once per week ----------

test('a week is sent once: a second run skips, and the next Friday is a new week', () => {
  const spreadsheet = database();
  const first = app(spreadsheet);
  assert.deepEqual(run(first), { ok: true, week: '2026-01-16', dryRun: false, status: 'sent' });
  assert.deepEqual({ week: state(first).week, status: state(first).status }, { week: '2026-01-16', status: 'sent' });
  assert.deepEqual(run(first), { ok: true, week: '2026-01-16', skipped: 'ALREADY_SENT' });
  assert.equal(first.fetches.length, 1);

  const later = app(spreadsheet, { now: NEXT_FRIDAY, properties: { ...LIVE, REMINDER_STATE: first.properties.REMINDER_STATE } });
  assert.equal(run(later).status, 'sent');
  assert.equal(later.fetches.length, 1);
  assert.equal(state(later).week, '2026-01-23');
});

test('two executions at once send one message: the second sees the claim taken while the first is sending', () => {
  let second = null;
  const project = app(database(), {
    urlFetch: () => {
      if (!second) second = run(project); // a concurrent execution starts while this one waits for Telegram
      return ok();
    },
  });
  const first = run(project);
  assert.equal(first.status, 'sent');
  assert.deepEqual(second, { ok: true, week: '2026-01-16', skipped: 'IN_PROGRESS' });
  assert.equal(project.fetches.length, 1);
  assert.equal(project.lock.held, false, 'the lock is never held while waiting for Telegram');
});

test('a busy lock sends nothing and claims nothing', () => {
  const project = app(database(), { lock: { events: [], held: false, deny: true } });
  assert.deepEqual(run(project), { ok: false, week: '2026-01-16', skipped: 'BUSY' });
  assert.deepEqual(project.fetches, []);
  assert.equal(state(project), null);
});

// ---------- the private recipient ----------

test('the week’s message goes to the private chat of whoever holds the current turn, and to no one else', () => {
  const project = app(database(), { properties: { ...LIVE, TELEGRAM_CHAT_ID: GROUP } });
  assert.equal(run(project).status, 'sent');
  assert.deepEqual(sentTo(project), [CHATS[SAM_CODE]], 'Sam holds the 17–18 Jan turn');
  assert.equal(JSON.stringify(project.fetches).includes(GROUP), false);
});

test('a person without a private chat is not messaged and the week is released; once the chat is added, a rerun sends', () => {
  const without = { ...CHATS };
  delete without[SAM_CODE];
  const project = app(database(), { properties: { ...LIVE, TELEGRAM_CHAT_ID: GROUP, RENT_TELEGRAM_CHATS: JSON.stringify(without) } });
  assert.deepEqual(run(project), { ok: false, week: '2026-01-16', dryRun: false, status: 'failed', error: 'NO_RECIPIENT_CHAT' });
  assert.deepEqual(project.fetches, [], 'no fallback to the group or to another person');
  assert.equal(state(project).status, 'failed');
  project.properties.RENT_TELEGRAM_CHATS = JSON.stringify(CHATS);
  assert.equal(run(project).status, 'sent');
  assert.deepEqual(sentTo(project), [CHATS[SAM_CODE]]);
  assert.equal(run(project).skipped, 'ALREADY_SENT', 'and still only once that week');
});

test('a DEV dry run says when the recipient has no chat, and never sends', () => {
  const project = app(database(), { properties: { ...LIVE, TELEGRAM_DRY_RUN: '', RENT_TELEGRAM_CHATS: JSON.stringify({ [ALEX_CODE]: CHATS[ALEX_CODE] }) } });
  const result = run(project);
  assert.deepEqual([result.ok, result.dryRun, result.missing], [true, true, ['TELEGRAM_CHAT']]);
  assert.deepEqual(project.fetches, []);
});

// ---------- failures ----------

test('a failure that may have delivered the message is never retried; the owner decides', () => {
  const ambiguous = [() => { throw new Error('Timeout'); }, () => ({ getResponseCode: () => 502, getContentText: () => '' }), () => ({ getResponseCode: () => 200, getContentText: () => 'garbled' })];
  for (const urlFetch of ambiguous) {
    const project = app(database(), { urlFetch });
    const result = run(project);
    assert.equal(result.status, 'unconfirmed');
    assert.equal(result.ok, false);
    assert.equal(state(project).status, 'unconfirmed');
    assert.deepEqual(run(project), { ok: true, week: '2026-01-16', skipped: 'UNCONFIRMED' });
    assert.equal(project.fetches.length, 1, 'no second attempt that week');
  }
});

test('a failure that certainly did not deliver releases the week, so running again can send it', () => {
  let attempt = 0;
  const project = app(database(), {
    urlFetch: () => (++attempt === 1
      ? { getResponseCode: () => 400, getContentText: () => JSON.stringify({ ok: false, description: 'chat not found' }) }
      : ok()),
  });
  assert.equal(run(project).status, 'failed');
  assert.equal(state(project).status, 'failed');
  assert.equal(run(project).status, 'sent', 'the retry sends');
  assert.equal(project.fetches.length, 2);

  const unconfigured = app(database(), { properties: { ...LIVE, TELEGRAM_BOT_TOKEN: '' } });
  assert.equal(run(unconfigured).status, 'failed');
  assert.deepEqual(unconfigured.fetches, []);
});

test('if the outcome cannot be saved, the claim stays "sending", which blocks a retry rather than risk a second message', () => {
  const project = app(database(), {
    urlFetch: () => {
      project.lock.deny = true; // another long save holds the lock when this run wants to record the result
      return ok();
    },
  });
  assert.equal(run(project).status, 'sent');
  assert.equal(state(project).status, 'sending');
  assert.ok(project.logs.includes('REMINDER_STATE_NOT_SAVED'));
  project.lock.deny = false;
  assert.equal(run(project).skipped, 'IN_PROGRESS');
  assert.equal(project.fetches.length, 1);
});

test('an unreadable saved state counts as no claim', () => {
  const project = app(database(), { properties: { ...LIVE, REMINDER_STATE: '{not json' } });
  assert.equal(run(project).status, 'sent');
});

// ---------- dry runs ----------

test('a DEV dry run builds the message but never touches the weekly claim, so the real run still sends', () => {
  const spreadsheet = database();
  const dry = app(spreadsheet, { properties: { ...LIVE, TELEGRAM_DRY_RUN: '' } });
  const result = run(dry);
  assert.equal(result.dryRun, true);
  assert.match(result.text, /Hi Sam,/);
  assert.deepEqual(dry.fetches, []);
  assert.equal(state(dry), null, 'nothing claimed');
  assert.equal(run(dry).dryRun, true, 'and it can be repeated');

  const claimed = JSON.stringify({ week: '2026-01-16', status: 'unconfirmed', at: FRIDAY.toISOString() });
  const blockedDry = app(spreadsheet, { properties: { ...LIVE, TELEGRAM_DRY_RUN: 'true', REMINDER_STATE: claimed } });
  assert.equal(run(blockedDry).dryRun, true, 'a dry run is not stopped by the real claim either');
  assert.equal(blockedDry.properties.REMINDER_STATE, claimed, 'and leaves it exactly as it was');

  const live = app(spreadsheet, { properties: LIVE });
  assert.equal(run(live).status, 'sent');
});

test('the token never reaches a log, a result or the saved state', () => {
  const project = app(database(), { urlFetch: () => { throw new Error(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`); } });
  const result = run(project);
  const everything = JSON.stringify(result) + project.logs.join('\n') + project.properties.REMINDER_STATE;
  assert.ok(!everything.includes(TOKEN));
});

// ---------- one reminder per turn and day, whoever holds the turn; checked again before the send ----------

// Alex's unmarked 10-11 Jan turn, swapped so that Sam holds it.
const swapAlexToSam = rowFor('SWAPS', { swap_id: 's1', from_roommate_id: ALEX, to_roommate_id: SAM, from_due_date: new Date('2026-01-11T23:00:00Z'), to_due_date: new Date('2026-01-18T23:00:00Z'), status: 'accepted', created_at: new Date('2026-01-12T10:00:00Z') });

test('a turn is claimed by its due day and rotation owner, so a swap after the send buys no second message', () => {
  const first = app(database({ logs: [] }), { now: day('2026-01-14') });
  assert.equal(run(first).status, 'sent');
  assert.deepEqual(sentTo(first), [CHATS[ALEX_CODE]]);

  const swapped = database({ logs: [], swaps: [swapAlexToSam] });
  const alone = app(swapped, { now: day('2026-01-14') });
  assert.equal(run(alone).status, 'sent');
  assert.deepEqual(sentTo(alone), [CHATS[SAM_CODE]], 'with no earlier message, the swap partner is the one reminded');

  const second = app(swapped, { now: day('2026-01-14'), properties: { ...LIVE, OVERDUE_REMINDER_STATE: first.properties.OVERDUE_REMINDER_STATE } });
  assert.deepEqual(run(second), { ok: true, week: '2026-01-14', skipped: 'ALREADY_SENT' });
  assert.deepEqual(second.fetches, [], 'the same turn and day, now held by someone else, is not sent again');
});

test('a Friday claim names the turn: another turn the same Friday may send, a claim without a turn still blocks the whole week', () => {
  const first = app(database({ logs: [] }));
  assert.equal(run(first).status, 'sent');
  assert.match(state(first).turn, /^\d+\|/);
  const other = app(database({ logs: [] }), { properties: { ...LIVE, REMINDER_STATE: JSON.stringify({ week: '2026-01-16', turn: '1|someone-else', status: 'sent', at: FRIDAY.toISOString() }) } });
  assert.equal(run(other).status, 'sent', 'a different turn is a different reminder');
  assert.equal(state(other).turn, state(first).turn);
  const old = app(database({ logs: [] }), { properties: { ...LIVE, REMINDER_STATE: JSON.stringify({ week: '2026-01-16', status: 'sent', at: FRIDAY.toISOString() }) } });
  assert.equal(run(old).skipped, 'ALREADY_SENT');
});

test('the send checks the claimed turn and recipient again, and a changed one sends nothing', () => {
  const spreadsheet = database({ logs: [] });
  const project = app(spreadsheet, { now: day('2026-01-14') });
  const built = plain(project.get('buildFridayReminder_')(project.get('SheetDb').listMany(project.get('ROTATION_SHEETS')), project.get('new Date()'), ''));
  const send = (options) => plain(project.get('sendFridayReminder_')(options));
  for (const options of [{ turn: built.key, recipientId: SAM }, { turn: '1|another', recipientId: ALEX }]) {
    assert.deepEqual(send({ overdueOnly: true, ...options }), { ok: false, dryRun: false, delivered: 'no', error: 'TURN_CHANGED' });
  }
  assert.deepEqual(project.fetches, []);
  assert.equal(send({ overdueOnly: true, turn: built.key, recipientId: ALEX }).delivered, 'yes');
  assert.deepEqual(sentTo(project), [CHATS[ALEX_CODE]]);
});

test('a dry run plans vacation skips in memory: no skip row, no lock, no claim and no message', () => {
  const vacation = rowFor('VACATIONS', { vacation_id: 'v1', roommate_id: SAM, start_date: new Date('2026-01-14T23:00:00Z'), return_date: new Date('2026-01-19T23:00:00Z'), created_at: new Date('2026-01-15T09:00:00Z') });
  const spreadsheet = database({ vacations: [vacation] });
  const before = spreadsheet.snapshot();
  const dry = app(spreadsheet, { properties: { ...LIVE, TELEGRAM_DRY_RUN: '' } });
  const result = run(dry);
  assert.equal(result.dryRun, true);
  assert.match(result.text, /Hi Jo, it’s your turn to clean: Sat 17 – Sun 18 Jan\./, 'the preview still names who would clean');
  assert.equal(spreadsheet.snapshot(), before, 'the Sheet is untouched');
  assert.deepEqual(dry.lock.events, [], 'and nothing locked');
  assert.deepEqual(dry.fetches, []);
  assert.equal(state(dry), null);
  assert.equal(overdueState(dry), null);
});
