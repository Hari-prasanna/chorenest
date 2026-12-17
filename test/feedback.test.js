'use strict';

// Household feedback (Feedback.js): who may submit, who may list and change the status, what is stored, and what is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN, Sam a ROOMMATE
const NOW = new Date('2026-03-10T12:00:00Z');
const PREFIX = '​';
const FIRST = FIXTURES.FEEDBACK[0].feedback_id; // open, from Sam
const SECOND = FIXTURES.FEEDBACK[1].feedback_id; // resolved, from Alex

function database({ without = [] } = {}) {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).filter((name) => !without.includes(name)).map((name) => [name, fixtureSheet(name)]));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}
const server = (spreadsheet, now = NOW) =>
  loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [spreadsheet], now, maintenance: false });
const tokenOf = (project, who) => asSignedIn(project, { roommate_id: who }).token;
const report = (overrides = {}) => ({ category: 'bug', message: 'The button is stuck', page: 'schedule', app_version: '1.1.0-dev', ...overrides });
const submit = (project, who, request = report()) => plain(project.get('submitFeedback')({ token: tokenOf(project, who), ...request }));
const list = (project, who = ALEX) => plain(project.get('adminListFeedback')({ token: tokenOf(project, who) }));
const setStatus = (project, who, feedbackId, status) => plain(project.get('adminSetFeedbackStatus')({ token: tokenOf(project, who), feedback_id: feedbackId, status }));
const rows = (spreadsheet) => {
  const [headers, ...body] = spreadsheet.getSheetByName('FEEDBACK').values;
  return body.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};
const failed = (result, code) => {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error.code, code, JSON.stringify(result));
};

// Submitting

test('a signed-in roommate submits feedback: stored open, from the session, behind the text prefix, under the lock', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = rows(spreadsheet).length;
  assert.deepEqual(submit(project, SAM, report({ category: 'performance', message: '  Chat feels slow  ', page: 'chat' })), { ok: true, duplicate: false });
  const added = rows(spreadsheet).slice(before);
  assert.equal(added.length, 1);
  const [row] = added;
  assert.match(row.feedback_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([row.roommate_id, row.category, row.message, row.page, row.app_version, row.status, row.resolved_at], [SAM, 'performance', PREFIX + 'Chat feels slow', 'chat', PREFIX + '1.1.0-dev', 'open', '']);
  assert.equal(row.created_at.getTime(), NOW.getTime());
  assert.deepEqual(project.lock.events, ['lock', 'unlock']);
});

test('every category and page is accepted, and a message that looks like a formula is stored as text', () => {
  const spreadsheet = database();
  let step = 0;
  const later = () => server(spreadsheet, new Date(NOW.getTime() + ++step * 11 * 60 * 1000)); // clear of the rate limit
  for (const category of ['bug', 'performance', 'suggestion', 'other']) assert.equal(submit(later(), SAM, report({ category, message: `Note ${category}` })).ok, true, category);
  for (const page of ['schedule', 'plans', 'history', 'chat', 'rent', 'admin']) assert.equal(submit(later(), ALEX, report({ page, message: `On ${page}` })).ok, true, page);
  assert.equal(submit(later(), ALEX, report({ message: '=HYPERLINK("http://example.com")' })).ok, true);
  assert.equal(rows(spreadsheet).at(-1).message, PREFIX + '=HYPERLINK("http://example.com")');
});

test('the author comes from the session: extra, forged or missing fields are refused and nothing is written', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  const token = tokenOf(project, SAM);
  const bad = [
    { ...report(), roommate_id: ALEX },
    { ...report(), status: 'resolved' },
    { ...report(), user_agent: 'Mozilla' },
    { category: 'bug', message: 'x', page: 'schedule' },
    { ...report(), message: 42 },
    { ...report(), category: 'complaint' },
    { ...report(), category: 'Bug' },
    { ...report(), page: 'https://example.com/x?token=abc' },
    { ...report(), page: 'settings' },
    { ...report(), app_version: '1.1 <script>' },
    { ...report(), app_version: '1'.repeat(33) },
    { ...report(), app_version: '' },
  ];
  for (const request of bad) failed(plain(project.get('submitFeedback')({ token, ...request })), 'INVALID_REQUEST');
  for (const request of [null, undefined, 'x', 7, [], [report()], {}]) failed(plain(project.get('submitFeedback')(request)), 'INVALID_REQUEST');
  assert.equal(spreadsheet.snapshot(), before);
});

test('the message is checked: empty, blank, control-only and over-long text are refused', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  for (const message of ['', '   ', '\n\t', '​​']) failed(submit(project, SAM, report({ message })), 'MESSAGE_EMPTY');
  failed(submit(project, SAM, report({ message: 'x'.repeat(1001) })), 'MESSAGE_TOO_LONG');
  failed(submit(project, SAM, report({ message: 'x'.repeat(9000) })), 'MESSAGE_TOO_LONG');
  assert.equal(submit(project, SAM, report({ message: 'x'.repeat(1000) })).ok, true, 'exactly 1000 is fine');
  assert.notEqual(spreadsheet.snapshot(), before);
  assert.equal(rows(spreadsheet).at(-1).message.length, 1001);
});

test('a repeated report within a minute is stored once, a changed one or a later one is a new report', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const count = () => rows(spreadsheet).length;
  const base = count();
  assert.deepEqual(submit(project, SAM), { ok: true, duplicate: false });
  assert.deepEqual(submit(project, SAM), { ok: true, duplicate: true });
  assert.equal(count(), base + 1);
  assert.deepEqual(submit(project, SAM, report({ category: 'other' })), { ok: true, duplicate: false }, 'another category is another report');
  assert.deepEqual(submit(project, ALEX), { ok: true, duplicate: false }, 'someone else sending the same words is not a duplicate');
  const later = server(spreadsheet, new Date(NOW.getTime() + 61 * 1000));
  assert.deepEqual(submit(later, SAM), { ok: true, duplicate: false }, 'after the window it is new');
});

test('at most five new reports per roommate in ten minutes; the sixth is refused and writes nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (let i = 0; i < 5; i++) assert.equal(submit(project, SAM, report({ message: `Report ${i}` })).ok, true);
  const before = spreadsheet.snapshot();
  failed(submit(project, SAM, report({ message: 'Report 6' })), 'FEEDBACK_RATE_LIMITED');
  assert.equal(spreadsheet.snapshot(), before);
  assert.equal(submit(project, ALEX, report({ message: 'Alex is not limited by Sam' })).ok, true);
  const later = server(spreadsheet, new Date(NOW.getTime() + 11 * 60 * 1000));
  assert.equal(submit(later, SAM, report({ message: 'Report 7' })).ok, true, 'the window moves on');
});

test('submitting needs a session, and a busy lock is a fixed answer that writes nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  failed(plain(project.get('submitFeedback')({ token: 'v1.forged.token', ...report() })), 'UNAUTHENTICATED');
  project.lock.deny = true;
  failed(submit(project, SAM), 'BUSY');
  assert.equal(spreadsheet.snapshot(), before);
});

test('feedback stores nothing but the fixed fields: no token, no user agent, no URL', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const token = tokenOf(project, SAM);
  project.get('submitFeedback')({ token, ...report() });
  const stored = rows(spreadsheet).at(-1);
  assert.deepEqual(Object.keys(stored), plain(project.get('SCHEMAS').FEEDBACK.columns));
  const observed = JSON.stringify(stored) + project.logs.join('\n') + JSON.stringify(project.events);
  assert.ok(!observed.includes(token), 'no token in the row, the log or the events');
  assert.ok(!project.logs.join('\n').includes('The button is stuck') && !JSON.stringify(project.events).includes('The button is stuck'), 'the text is not logged');
});

// Sheets may turn a typed version into a number or a date; the report must still show up and still be counted.
const UNREADABLE_VERSIONS = [['a number', 1.2], ['a date', new Date('2026-01-01T00:00:00Z')], ['a stray value', 'v 1 <b>']];
const readableVersions = [['text', '1.2.0'], ['text with the prefix', PREFIX + '1.2.0']];

test('a stored version that Sheets turned into a number or date does not hide the report, and shows as unknown', () => {
  for (const [label, value] of UNREADABLE_VERSIONS) {
    const spreadsheet = database();
    const cell = spreadsheet.getSheetByName('FEEDBACK').values[1];
    cell[spreadsheet.getSheetByName('FEEDBACK').values[0].indexOf('app_version')] = value;
    const result = list(server(spreadsheet));
    assert.deepEqual(result.feedback.map((item) => item.feedback_id), [SECOND, FIRST], label);
    assert.equal(result.feedback.find((item) => item.feedback_id === FIRST).app_version, '', label);
  }
  for (const [label, value] of readableVersions) {
    const spreadsheet = database();
    const sheet = spreadsheet.getSheetByName('FEEDBACK');
    sheet.values[1][sheet.values[0].indexOf('app_version')] = value;
    assert.equal(list(server(spreadsheet)).feedback.find((item) => item.feedback_id === FIRST).app_version, '1.2.0', label);
  }
});

test('a report with an unreadable version still counts for the duplicate check and the rate limit', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (let i = 0; i < 5; i++) assert.equal(submit(project, SAM, report({ message: `Report ${i}` })).ok, true);
  const sheet = spreadsheet.getSheetByName('FEEDBACK');
  const column = sheet.values[0].indexOf('app_version');
  sheet.values.slice(1).forEach((row) => { row[column] = 1.2; }); // every stored version is now a number
  assert.deepEqual(submit(project, SAM, report({ message: 'Report 4' })), { ok: true, duplicate: true });
  failed(submit(project, SAM, report({ message: 'Report 6' })), 'FEEDBACK_RATE_LIMITED');
});

// Listing and status changes

test('only an admin lists feedback, newest first, with the author name and nothing else about them', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  failed(list(project, SAM), 'FORBIDDEN');
  const result = list(project, ALEX);
  assert.equal(result.ok, true);
  assert.deepEqual(result.feedback.map((item) => item.feedback_id), [SECOND, FIRST], 'newest first');
  const [resolved, open] = result.feedback;
  assert.deepEqual(Object.keys(open).sort(), ['app_version', 'author', 'category', 'created_at', 'feedback_id', 'message', 'page', 'resolved_at', 'status']);
  assert.deepEqual(open.author, { roommate_id: SAM, name: 'Sam Example', avatar: null });
  assert.deepEqual([open.status, open.resolved_at, open.message, open.category, open.page], ['open', null, 'The Swaps list is empty after I accept', 'bug', 'plans']);
  assert.deepEqual([resolved.status, resolved.resolved_at], ['resolved', '2026-01-08T08:00:00.000Z']);
  assert.doesNotMatch(JSON.stringify(result), /@example\.com|password|token/);
});

test('an admin resolves and reopens feedback; the time is set and cleared, repeats change nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const resolved = setStatus(project, ALEX, FIRST, 'resolved');
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.deepEqual([resolved.feedback.status, resolved.feedback.resolved_at], ['resolved', NOW.toISOString()]);
  const row = () => rows(spreadsheet).find((r) => r.feedback_id === FIRST);
  assert.deepEqual([row().status, row().resolved_at.getTime()], ['resolved', NOW.getTime()]);
  assert.deepEqual(project.lock.events, ['lock', 'unlock']);

  const again = server(spreadsheet, new Date(NOW.getTime() + 60 * 60 * 1000));
  const before = spreadsheet.snapshot();
  assert.equal(setStatus(again, ALEX, FIRST, 'resolved').feedback.resolved_at, NOW.toISOString(), 'a repeat keeps the first time');
  assert.equal(spreadsheet.snapshot(), before, 'and writes nothing');

  const reopened = setStatus(again, ALEX, FIRST, 'open');
  assert.deepEqual([reopened.feedback.status, reopened.feedback.resolved_at], ['open', null]);
  assert.deepEqual([row().status, row().resolved_at], ['open', '']);
  assert.deepEqual(rows(spreadsheet).find((r) => r.feedback_id === SECOND).status, 'resolved', 'other rows are untouched');
});

test('a roommate cannot change the status, and a bad request or an unknown report changes nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  failed(setStatus(project, SAM, FIRST, 'resolved'), 'FORBIDDEN');
  failed(setStatus(project, ALEX, FIRST, 'closed'), 'INVALID_REQUEST');
  failed(setStatus(project, ALEX, FIRST, 'Resolved'), 'INVALID_REQUEST');
  failed(setStatus(project, ALEX, 'bad id!', 'resolved'), 'INVALID_REQUEST');
  failed(setStatus(project, ALEX, 'no-such-feedback', 'resolved'), 'FEEDBACK_NOT_FOUND');
  failed(plain(project.get('adminSetFeedbackStatus')({ token: tokenOf(project, ALEX), feedback_id: FIRST, status: 'resolved', roommate_id: SAM })), 'INVALID_REQUEST');
  failed(plain(project.get('adminSetFeedbackStatus')({ token: 'v1.forged.token', feedback_id: FIRST, status: 'resolved' })), 'UNAUTHENTICATED');
  assert.equal(spreadsheet.snapshot(), before);
  project.lock.deny = true;
  failed(setStatus(project, ALEX, FIRST, 'resolved'), 'BUSY');
  assert.equal(spreadsheet.snapshot(), before);
});

test('an admin who loses the role before the write is refused under the lock', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const token = tokenOf(project, ALEX);
  const sheet = spreadsheet.getSheetByName('ROOMMATES');
  const column = sheet.values[0].indexOf('role');
  sheet.values.find((row) => row[0] === ALEX)[column] = 'ROOMMATE';
  failed(plain(project.get('adminSetFeedbackStatus')({ token, feedback_id: FIRST, status: 'resolved' })), 'FORBIDDEN');
  assert.equal(rows(spreadsheet).find((r) => r.feedback_id === FIRST).status, 'open');
});

test('hand-edited nonsense rows are ignored by the list, and a missing FEEDBACK sheet is a setup problem', () => {
  const spreadsheet = database();
  spreadsheet.getSheetByName('FEEDBACK').values.push(['junk', SAM, 'rant', 'x', 'nowhere', '1', 'maybe', 'not a date', '']);
  const project = server(spreadsheet);
  assert.deepEqual(list(project).feedback.map((item) => item.feedback_id), [SECOND, FIRST]);

  const old = server(database({ without: ['FEEDBACK'] }));
  failed(submit(old, SAM), 'DATABASE_NOT_SET_UP');
  failed(list(old), 'DATABASE_NOT_SET_UP');
});

test('feedback rows are validated on every insert', () => {
  const project = server(database());
  const SheetDb = project.get('SheetDb');
  const good = { roommate_id: SAM, category: 'bug', message: PREFIX + 'Text', page: 'chat', app_version: PREFIX + '1.1.0-dev', status: 'open' };
  assert.doesNotThrow(() => SheetDb.insert('FEEDBACK', good));
  for (const change of [{ category: 'x' }, { page: 'x' }, { status: 'x' }, { app_version: PREFIX + 'a b' }, { app_version: '1.1.0-dev' }, { app_version: 1.2 }, { app_version: NOW }, { message: 'no prefix' }, { message: PREFIX }, { message: PREFIX + 'x'.repeat(1001) }, { resolved_at: 'yesterday' }, { roommate_id: '' }, { app_version: PREFIX + '=1' }]) {
    assert.throws(() => SheetDb.insert('FEEDBACK', { ...good, ...change }), /FEEDBACK|must not start/, JSON.stringify(change));
  }
});
