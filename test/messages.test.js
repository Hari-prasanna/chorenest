'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const [ALEX, SAM, JO] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN
const NOW = new Date('2026-03-10T12:00:00Z');
const PREFIX = '​';
const stamp = (minutes) => new Date(NOW.getTime() - minutes * 60 * 1000);

const rowsFor = (name, records = []) => {
  const headers = fixtureSheet(name)[0];
  return [headers, ...records.map((record) => headers.map((header) => (header in record ? record[header] : '')))];
};
let counter = 0;
const stored = (roommate, text, minutesAgo, extra = {}) => ({
  message_id: `msg-${String(++counter).padStart(4, '0')}`, roommate_id: roommate, message_text: PREFIX + text, created_at: stamp(minutesAgo), deleted_at: '', ...extra,
});

function database(messages = []) {
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: { ...Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)])), MESSAGES: rowsFor('MESSAGES', messages) },
  });
}
const server = (spreadsheet, now = NOW, options = {}) =>
  loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [spreadsheet], now, maintenance: false, ...options });
const tokenOf = (project, who) => asSignedIn(project, { roommate_id: who }).token;
const send = (project, who, text) => plain(project.get('sendMessage')({ token: tokenOf(project, who), text }));
const list = (project, who = SAM, request = {}) => plain(project.get('listMessages')({ token: tokenOf(project, who), ...request }));
const remove = (project, who, messageId) => plain(project.get('deleteMessage')({ token: tokenOf(project, who), message_id: messageId }));
const rows = (spreadsheet) => {
  const [headers, ...body] = spreadsheet.getSheetByName('MESSAGES').values;
  return body.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};
const failed = (result, code) => {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error.code, code, JSON.stringify(result));
};

// Sending

test('sending stores the text with the sender from the session, and the answer and the list show it', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const result = send(project, SAM, '  Who has the vacuum?  ');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.duplicate, false);
  assert.deepEqual(Object.keys(result.message).sort(), ['author', 'can_delete', 'created_at', 'is_yours', 'message_id', 'text']);
  assert.equal(result.message.text, 'Who has the vacuum?', 'trimmed');
  assert.deepEqual(result.message.author, { roommate_id: SAM, name: 'Sam Example', avatar: null, active: true });
  assert.deepEqual([result.message.is_yours, result.message.can_delete, result.message.created_at], [true, true, NOW.toISOString()]);

  const [row, ...extra] = rows(spreadsheet);
  assert.equal(extra.length, 0);
  assert.match(row.message_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([row.roommate_id, row.message_text, row.deleted_at], [SAM, PREFIX + 'Who has the vacuum?', '']);
  assert.equal(row.created_at.getTime(), NOW.getTime());
  assert.deepEqual(project.lock.events, ['lock', 'unlock']);

  const listed = list(project, ALEX);
  assert.deepEqual(listed.messages.map((m) => [m.message_id, m.text, m.is_yours, m.can_delete]), [[result.message.message_id, 'Who has the vacuum?', false, false]]);
});

test('the sender can never be chosen by the request: extra or forged fields are refused, and no session means nothing is written', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const token = tokenOf(project, SAM);
  const before = spreadsheet.snapshot();
  for (const request of [
    { token, text: 'hi', roommate_id: ALEX }, { token, text: 'hi', author: ALEX }, { token, text: 'hi', created_at: '2020-01-01T00:00:00Z' }, { token, text: 'hi', message_id: 'x' },
    { token, text: 'hi', deleted_at: '' }, { token }, { text: 'hi' }, null, undefined, 'hi', [], { token: 7, text: 'hi' },
    { token, text: 7 }, { token, text: null }, { token, text: ['hi'] }, { token, text: { a: 1 } },
  ]) {
    failed(plain(project.get('sendMessage')(request)), 'INVALID_REQUEST');
  }
  assert.equal(spreadsheet.snapshot(), before);
  assert.deepEqual(project.lock.events, [], 'bad requests never reach the lock');
  for (const bad of ['', 'v1.unsigned.token', 'x'.repeat(2000)]) failed(plain(project.get('sendMessage')({ token: bad, text: 'hi' })), bad.length > 1024 ? 'INVALID_REQUEST' : 'UNAUTHENTICATED');
  assert.equal(spreadsheet.snapshot(), before);
});

test('text rules: 1-1000 characters, plain text, cleaned of control, zero-width and direction-override characters', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  for (const empty of ['', '   ', '\n\n', '\t \r\n', '​‍', '‮⁦﻿']) failed(send(project, SAM, empty), 'MESSAGE_EMPTY');
  failed(send(project, SAM, 'a'.repeat(1001)), 'MESSAGE_TOO_LONG');
  failed(send(project, SAM, 'a'.repeat(9000)), 'MESSAGE_TOO_LONG');
  failed(send(project, SAM, '😀'.repeat(1001)), 'MESSAGE_TOO_LONG');
  assert.equal(spreadsheet.snapshot(), before, 'refusals write nothing');

  assert.equal(send(project, SAM, 'a'.repeat(1000)).ok, true, 'exactly 1000 is fine');
  assert.equal(send(project, JO, '😀'.repeat(1000)).ok, true, 'characters, not UTF-16 units, are counted');
  assert.equal(send(project, ALEX, `line one\r\nline two\rline three\ttabbed`).message.text, 'line one\nline two\nline three tabbed');
  assert.equal(send(project, ALEX, 'sneaky‮ txt.exe​\u0000\u0007 text').message.text, 'sneaky txt.exe text', 'overrides, zero-width and control characters are removed');
  assert.equal(send(project, ALEX, `${PREFIX}${PREFIX}already prefixed`).message.text, 'already prefixed', 'the storage prefix can never be typed in');
  assert.equal(send(project, ALEX, 'Grüße 👋 こんにちは').message.text, 'Grüße 👋 こんにちは', 'ordinary Unicode is kept');
});

test('real emoji survive, joiners and variation selectors included; a joiner anywhere else is still removed', () => {
  const spreadsheet = database();
  let minute = 0;
  const sendLater = (who, text) => send(server(spreadsheet, new Date(NOW.getTime() + minute++ * 60 * 1000)), who, text);
  const kept = [
    '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}', // family: three people joined
    '\u{1F469}\u{1F3FD}\u200d\u{1F4BB}', // woman technologist, medium skin tone
    '\u{1F3F3}\ufe0f\u200d\u{1F308}', // rainbow flag: variation selector, then joiner
    '❤\ufe0f\u200d\u{1F525}', // heart on fire
    '\u{1F3C3}\u200d♂\ufe0f', // man running: joiner then a symbol and its selector
    '❤\ufe0f', // heart with its variation selector
    '\u{1F44D}\u{1F3FF}', // thumbs up with a skin tone
    '1\ufe0f\u20e3', // keycap one
    '\u{1F1EE}\u{1F1F3}', // flag of India: two regional indicators
    'ok \u{1F44D} \u{1F9F9}\u{1F9FD}',
  ];
  for (const text of kept) {
    const result = sendLater(SAM, text);
    assert.equal(result.message.text, text, `kept whole: ${Array.from(text).map((c) => c.codePointAt(0).toString(16)).join(' ')}`);
  }
  // The stored text is the prefix plus the same sequence, and listing returns it unchanged.
  const stored = spreadsheet.snapshot();
  assert.ok(stored.includes('\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'));
  const listed = list(server(spreadsheet, new Date(NOW.getTime() + 20 * 60 * 1000)), SAM);
  assert.deepEqual(listed.messages.map((m) => m.text), kept);

  // A joiner that does not join two emoji is not emoji: it is the invisible character it always was.
  assert.equal(sendLater(ALEX, 'a\u200db').message.text, 'ab', 'between letters');
  assert.equal(sendLater(ALEX, '\u{1F600}\u200d').message.text, '\u{1F600}', 'trailing, after an emoji');
  assert.equal(sendLater(ALEX, '\u200d\u{1F600}').message.text, '\u{1F600}', 'leading, before an emoji');
  assert.equal(sendLater(ALEX, '\u{1F600}\u200d\u200d\u{1F600}').message.text, '\u{1F600}\u{1F600}', 'a doubled joiner joins nothing');
  assert.equal(sendLater(ALEX, '\u{1F600}\u200b\u200d\u{1F600}').message.text, '\u{1F600}\u{1F600}', 'a joiner behind another invisible character joins nothing');
  assert.equal(sendLater(ALEX, 'x\u202e\u{1F468}\u200d\u{1F469}\u2066y').message.text, 'x\u{1F468}\u200d\u{1F469}y', 'overrides next to a family are removed, the family stays');
  failed(send(server(spreadsheet, new Date(NOW.getTime() + 30 * 60 * 1000)), ALEX, '\u200d\u200d\u200d'), 'MESSAGE_EMPTY');
  assert.equal(send(server(spreadsheet, new Date(NOW.getTime() + 31 * 60 * 1000)), ALEX, '\u0000\u{1F44D}\u0007').message.text, '\u{1F44D}', 'controls still go');

  // The limits count characters: a family is five of them, and 1001 is still too many.
  failed(send(server(spreadsheet, new Date(NOW.getTime() + 32 * 60 * 1000)), ALEX, '\u{1F468}\u200d\u{1F469}'.repeat(334)), 'MESSAGE_TOO_LONG');
});

test('text that Sheets would read as a formula, number, date or boolean is stored and returned exactly as typed', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  let minute = 0;
  const sendLater = (who, text) => send(server(spreadsheet, new Date(NOW.getTime() + minute++ * 60 * 1000)), who, text); // one a minute: well inside the rate limit
  const texts = ['=HYPERLINK("http://evil.example","click")', '+1', '-5', '@Sam thanks', '=1+1', '007', '1/2', '2026-03-05', 'TRUE', '1e3', '0x1F', "'=SUM(A1)", '"quoted"', ' leading space is trimmed'.trim()];
  for (const text of texts) {
    const result = sendLater(SAM, text);
    assert.equal(result.message.text, text, text);
  }
  for (const row of rows(spreadsheet)) {
    assert.equal(row.message_text.charAt(0), PREFIX, 'every stored cell starts with the prefix');
    assert.doesNotMatch(row.message_text, /^[=+\-@\t\r]/, 'so no cell can start like a formula');
    assert.equal(typeof row.message_text, 'string');
  }
  assert.deepEqual(list(project).messages.map((m) => m.text), texts, 'and the list returns them unchanged, oldest first');
  // The generic guard still refuses raw formula text written without the prefix.
  assert.throws(() => project.get('SheetDb').insert('MESSAGES', { roommate_id: SAM, message_text: '=1+1' }), /must not start with|message_text/);
  assert.throws(() => project.get('SheetDb').insert('MESSAGES', { roommate_id: SAM, message_text: 'no prefix' }), /message_text/);
});

test('markup is returned as plain text in a JSON string, never as HTML, so the page can only show it as text', () => {
  const project = server(database());
  const attack = '<script>alert(1)</script><img src=x onerror=alert(2)> "&\'';
  const raw = project.get('sendMessage')({ token: tokenOf(project, SAM), text: attack });
  assert.equal(raw.message.text, attack, 'verbatim: escaping is the page’s job (escapeHtml)');
  const listed = project.get('listMessages')({ token: tokenOf(project, ALEX) });
  assert.equal(typeof listed.messages[0].text, 'string');
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), plain(listed));
  assert.deepEqual(Object.keys(listed).sort(), ['messages', 'next_cursor', 'ok']);
});

// Duplicates and concurrency

test('the same text from the same roommate within 15 seconds is one message; later, or from someone else, it is new', () => {
  const spreadsheet = database();
  const first = send(server(spreadsheet), SAM, 'Pizza tonight?');
  assert.equal(send(server(spreadsheet), SAM, 'Pizza tonight?').duplicate, true);
  const again = send(server(spreadsheet, new Date(NOW.getTime() + 14 * 1000)), SAM, '  Pizza tonight?  ');
  assert.deepEqual([again.duplicate, again.message.message_id], [true, first.message.message_id], 'a double tap or a retry returns the first message');
  assert.equal(rows(spreadsheet).length, 1);

  assert.equal(send(server(spreadsheet), ALEX, 'Pizza tonight?').duplicate, false, 'another roommate may say the same thing');
  assert.equal(send(server(spreadsheet), SAM, 'Pizza tonight!').duplicate, false, 'different text');
  assert.equal(send(server(spreadsheet, new Date(NOW.getTime() + 15 * 1000)), SAM, 'Pizza tonight?').duplicate, false, 'after 15 seconds it is a new message');
  assert.equal(rows(spreadsheet).length, 4);

  const quick = database();
  const message = send(server(quick), SAM, 'Oops').message.message_id;
  assert.equal(remove(server(quick), SAM, message).ok, true);
  assert.equal(send(server(quick), SAM, 'Oops').duplicate, false, 'after deleting it, the text can be sent again');
});

test('two sends at the same moment: one is stored, the other waits out and is then recognised as the same message', () => {
  const lock = { events: [], held: false, deny: false };
  const spreadsheet = database();
  const first = server(spreadsheet, NOW, { lock });
  const second = server(spreadsheet, NOW, { lock });
  const sheet = spreadsheet.getSheetByName('MESSAGES');
  const appendRow = sheet.appendRow.bind(sheet);
  let during;
  sheet.appendRow = (row) => {
    during = send(second, SAM, 'Double tap');
    appendRow(row);
  };
  assert.equal(send(first, SAM, 'Double tap').ok, true);
  failed(during, 'BUSY');
  assert.equal(send(second, SAM, 'Double tap').duplicate, true);
  assert.equal(rows(spreadsheet).length, 1);
  assert.deepEqual(lock.events, ['lock', 'lock-denied', 'unlock', 'lock', 'unlock']);
});

test('a busy lock or a failed write stores nothing, hides the cause, and releases the lock', () => {
  const busy = database();
  failed(send(server(busy, NOW, { lock: { events: [], held: false, deny: true } }), SAM, 'hello'), 'BUSY');
  assert.equal(rows(busy).length, 0);

  const spreadsheet = database();
  const project = server(spreadsheet);
  const sheet = spreadsheet.getSheetByName('MESSAGES');
  const appendRow = sheet.appendRow.bind(sheet);
  sheet.appendRow = () => {
    throw new Error('Service Spreadsheets failed 1AbC-secret');
  };
  const result = send(project, SAM, 'hello');
  failed(result, 'WRITE_FAILED');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.equal(project.lock.held, false);
  sheet.appendRow = appendRow;
  assert.equal(send(project, SAM, 'hello').ok, true, 'a retry works');
});

// Listing and paging

test('the latest 30 come first (oldest to newest), and a cursor walks back through older ones without gaps or overlap', () => {
  const all = Array.from({ length: 75 }, (_, i) => stored(i % 2 ? SAM : ALEX, `message ${i + 1}`, 75 - i)); // message 75 is the newest
  const spreadsheet = database(all);
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();

  const page1 = list(project);
  assert.equal(page1.messages.length, 30);
  assert.deepEqual([page1.messages[0].text, page1.messages[29].text], ['message 46', 'message 75'], 'oldest first within the page');
  assert.equal(page1.next_cursor, page1.messages[0].message_id);
  const page2 = list(project, SAM, { before: page1.next_cursor });
  assert.deepEqual([page2.messages[0].text, page2.messages[29].text], ['message 16', 'message 45']);
  const page3 = list(project, SAM, { before: page2.next_cursor });
  assert.deepEqual([page3.messages.length, page3.messages[0].text, page3.messages[14].text, page3.next_cursor], [15, 'message 1', 'message 15', null]);
  assert.deepEqual([...page3.messages, ...page2.messages, ...page1.messages].map((m) => m.text), all.map((_, i) => `message ${i + 1}`), 'the pages tile the whole chat');
  assert.equal(spreadsheet.snapshot(), before, 'listing is read-only');
  assert.deepEqual(project.lock.events, [], 'and takes no lock');

  // Exactly 30 messages: one page and no cursor.
  assert.equal(list(server(database(all.slice(0, 30)))).next_cursor, null);
  assert.equal(list(server(database(all.slice(0, 31)))).next_cursor !== null, true);
  assert.deepEqual(list(server(database())), { ok: true, messages: [], next_cursor: null });
});

test('a cursor is a message, so new messages arriving meanwhile never shift an older page; deleted ones are left out but still anchor', () => {
  const all = Array.from({ length: 40 }, (_, i) => stored(SAM, `message ${i + 1}`, 40 - i));
  const spreadsheet = database(all);
  const project = server(spreadsheet);
  const page1 = list(project);
  assert.equal(page1.messages[0].text, 'message 11');

  send(project, ALEX, 'a newer one');
  send(project, JO, 'and another');
  const older = list(project, SAM, { before: page1.next_cursor });
  assert.deepEqual(older.messages.map((m) => m.text), all.slice(0, 10).map((_, i) => `message ${i + 1}`), 'the older page is the same as before');

  remove(project, SAM, page1.messages[3].message_id); // message 14, inside page 1
  remove(project, SAM, page1.next_cursor); // the cursor message itself (message 11)
  assert.equal(list(project, SAM, { before: page1.next_cursor }).messages.length, 10, 'a deleted cursor message still anchors the page');
  const latest = list(project);
  assert.equal(latest.messages.some((m) => m.text === 'message 14' || m.text === 'message 11'), false, 'deleted messages never appear');
  assert.equal(latest.messages.length, 30, 'and the page is filled from older ones');
  assert.equal(latest.messages[latest.messages.length - 1].text, 'and another');
});

test('a bad cursor or request is refused, and rows hand-edited into nonsense are ignored', () => {
  const junk = [
    stored(SAM, 'fine', 5),
    { message_id: 'msg-bad-date', roommate_id: SAM, message_text: PREFIX + 'bad date', created_at: 'yesterday', deleted_at: '' },
    { message_id: 'msg-number', roommate_id: SAM, message_text: 12345, created_at: stamp(4), deleted_at: '' },
    { message_id: 'msg-no-text', roommate_id: SAM, message_text: '', created_at: stamp(3), deleted_at: '' },
    { message_id: '', roommate_id: SAM, message_text: PREFIX + 'no id', created_at: stamp(2), deleted_at: '' },
    { message_id: 'msg-typed-by-hand', roommate_id: JO, message_text: 'typed in the Sheet', created_at: stamp(1), deleted_at: '' },
    { message_id: 'msg-stranger', roommate_id: 'not-a-roommate', message_text: PREFIX + 'from a stranger', created_at: stamp(0), deleted_at: '' },
  ];
  const project = server(database(junk));
  const result = list(project);
  assert.deepEqual(result.messages.map((m) => m.text), ['fine', 'typed in the Sheet', 'from a stranger']);
  assert.equal(result.messages[2].author.name, null, 'an unknown author is shown without a name');
  assert.equal(result.messages[2].author.active, false);

  const token = tokenOf(project, SAM);
  for (const request of [{ token, before: 'no-such-message' }, { token, before: 5 }, { token, before: '' }, { token, before: 'bad id!' }, { token, before: ['x'] }, { token, before: null }, { token, limit: 5 }, { token, roommate_id: ALEX }, null, 'x', []]) {
    failed(plain(project.get('listMessages')(request)), 'INVALID_REQUEST');
  }
  failed(plain(project.get('listMessages')({ token: 'v1.unsigned.token' })), 'UNAUTHENTICATED');
  failed(plain(project.get('listMessages')({})), 'INVALID_REQUEST');
});

// Deleting

test('an author soft-deletes their own message: the row stays with a deleted_at time, and it leaves every list', () => {
  const spreadsheet = database([stored(SAM, 'to keep', 3), stored(SAM, 'to delete', 2), stored(ALEX, 'not mine', 1)]);
  const project = server(spreadsheet);
  const before = rows(spreadsheet);
  const [, target] = before;

  assert.deepEqual(remove(project, SAM, target.message_id), { ok: true });
  const after = rows(spreadsheet);
  assert.equal(after.length, 3, 'rows are never removed');
  assert.equal(after[1].deleted_at.getTime(), NOW.getTime());
  assert.equal(after[1].message_text, target.message_text, 'the text stays in the Sheet');
  assert.deepEqual(after.map(({ deleted_at, ...rest }) => rest), before.map(({ deleted_at, ...rest }) => rest), 'nothing else changed');
  assert.deepEqual([after[0].deleted_at, after[2].deleted_at], ['', ''], 'other messages are untouched');
  assert.deepEqual(list(project, ALEX).messages.map((m) => m.text), ['to keep', 'not mine']);
  assert.deepEqual(project.lock.events, ['lock', 'unlock']);

  assert.deepEqual(remove(project, SAM, target.message_id), { ok: true }, 'a second delete (a double tap) is fine');
  assert.equal(rows(spreadsheet)[1].deleted_at.getTime(), NOW.getTime(), 'and keeps the first time');
});

test('only the author can delete: not another roommate, not an admin; unknown and malformed IDs are refused', () => {
  const spreadsheet = database([stored(SAM, 'mine', 2), stored(ALEX, 'the admin’s', 1)]);
  const project = server(spreadsheet);
  const [sams, alexs] = rows(spreadsheet);
  const before = spreadsheet.snapshot();
  failed(remove(project, JO, sams.message_id), 'MESSAGE_NOT_YOURS');
  failed(remove(project, ALEX, sams.message_id), 'MESSAGE_NOT_YOURS'); // an ADMIN has no extra right here
  failed(remove(project, SAM, alexs.message_id), 'MESSAGE_NOT_YOURS');
  failed(remove(project, SAM, 'msg-9999'), 'MESSAGE_NOT_FOUND');
  assert.equal(spreadsheet.snapshot(), before);

  const token = tokenOf(project, SAM);
  for (const request of [{ token }, { token, message_id: 7 }, { token, message_id: 'bad id!' }, { token, message_id: sams.message_id, roommate_id: SAM }, { message_id: sams.message_id }, null, 'x']) {
    failed(plain(project.get('deleteMessage')(request)), 'INVALID_REQUEST');
  }
  failed(plain(project.get('deleteMessage')({ token: 'v1.unsigned.token', message_id: sams.message_id })), 'UNAUTHENTICATED');
  assert.equal(spreadsheet.snapshot(), before);
});

test('a failed delete changes nothing and releases the lock', () => {
  const spreadsheet = database([stored(SAM, 'mine', 1)]);
  const project = server(spreadsheet);
  const sheet = spreadsheet.getSheetByName('MESSAGES');
  const getRange = sheet.getRange.bind(sheet);
  sheet.getRange = () => {
    throw new Error('Service Spreadsheets failed 1AbC-secret');
  };
  const before = spreadsheet.snapshot();
  const result = remove(project, SAM, rows(spreadsheet)[0].message_id);
  failed(result, 'WRITE_FAILED');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.equal(spreadsheet.snapshot(), before);
  assert.equal(project.lock.held, false);
  sheet.getRange = getRange;
  assert.equal(remove(project, SAM, rows(spreadsheet)[0].message_id).ok, true, 'a retry works');
  failed(remove(server(spreadsheet, NOW, { lock: { events: [], held: false, deny: true } }), SAM, rows(spreadsheet)[0].message_id), 'BUSY');
});

// Access

test('only a signed-in, active roommate can read, send or delete: a roommate who moved out, or must change a password, is refused under the lock', () => {
  const roommates = fixtureSheet('ROOMMATES');
  const headers = roommates[0];
  const samRow = roommates.find((r) => r[0] === SAM);
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: { ...Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)])), MESSAGES: rowsFor('MESSAGES', [stored(SAM, 'hello', 1)]) },
  });
  const project = server(spreadsheet);
  const token = tokenOf(project, SAM);
  const messageId = rows(spreadsheet)[0].message_id;
  samRow[headers.indexOf('active')] = false; // Sam moves out (the Sheet is edited directly)
  spreadsheet.getSheetByName('ROOMMATES').values = roommates;
  const before = spreadsheet.snapshot();
  failed(plain(project.get('sendMessage')({ token, text: 'still here?' })), 'UNAUTHENTICATED');
  failed(plain(project.get('listMessages')({ token })), 'UNAUTHENTICATED');
  failed(plain(project.get('deleteMessage')({ token, message_id: messageId })), 'UNAUTHENTICATED');
  assert.equal(spreadsheet.snapshot(), before, 'nothing was written or deleted');

  const pending = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: { ...Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)])), MESSAGES: rowsFor('MESSAGES') },
  });
  const sheet = pending.getSheetByName('ROOMMATES');
  const index = sheet.values[0].indexOf('must_change_password');
  const samRowPending = sheet.values.find((r) => r[0] === SAM);
  samRowPending[index] = true;
  samRowPending[sheet.values[0].indexOf('password_expires_at')] = new Date(NOW.getTime() + 3600e3); // a temporary password, still valid
  failed(plain(server(pending).get('sendMessage')({ token: tokenOf(server(pending), SAM), text: 'hi' })), 'PASSWORD_CHANGE_REQUIRED');
  samRowPending[sheet.values[0].indexOf('password_expires_at')] = ''; // or one that has expired
  failed(plain(server(pending).get('sendMessage')({ token: tokenOf(server(pending), SAM), text: 'hi' })), 'TEMP_PASSWORD_EXPIRED');
  assert.equal(rows(pending).length, 0);
});

test('the MESSAGES sheet is part of setup and diagnostics, and the schema accepts only well-formed messages', () => {
  const validate = server(database()).get('validateRecord_');
  const good = { roommate_id: SAM, message_text: PREFIX + 'hello' };
  assert.doesNotThrow(() => validate('MESSAGES', good));
  assert.doesNotThrow(() => validate('MESSAGES', { ...good, deleted_at: new Date() }));
  for (const bad of [
    { ...good, message_text: 'no prefix' }, { ...good, message_text: PREFIX }, { ...good, message_text: PREFIX + 'a'.repeat(1001) },
    { ...good, roommate_id: '' }, { ...good, deleted_at: 'yesterday' }, { ...good, message_id: 'x' }, { ...good, created_at: new Date() }, { ...good, unknown: 1 }, { message_text: good.message_text },
  ]) assert.throws(() => validate('MESSAGES', bad), undefined, JSON.stringify(bad).slice(0, 60));
  assert.doesNotThrow(() => validate('MESSAGES', { ...good, message_text: PREFIX + 'a'.repeat(1000) }));

  const schemas = plain(server(database()).get('SCHEMAS'));
  assert.deepEqual(schemas.MESSAGES.columns, ['message_id', 'roommate_id', 'message_text', 'created_at', 'deleted_at']);

  // A Sheet that was set up before House Talk has no MESSAGES sheet: diagnoseDatabase says so, setupDatabase adds it.
  const old = new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: Object.fromEntries(Object.keys(FIXTURES).filter((n) => n !== 'MESSAGES').map((name) => [name, fixtureSheet(name)])) });
  const owner = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [old], now: NOW });
  assert.equal(plain(owner.get('diagnoseDatabase_')()).ok, false);
  failed(plain(owner.get('listMessages')({ token: tokenOf(owner, SAM) })), 'DATABASE_NOT_SET_UP');
  assert.deepEqual(plain(owner.get('setupDatabase_')()).filter((line) => /MESSAGES/.test(line)), ['MESSAGES: created']);
  assert.deepEqual(old.getSheetByName('MESSAGES').values, [['message_id', 'roommate_id', 'message_text', 'created_at', 'deleted_at']]);
  assert.equal(list(owner).ok, true);
});

test('Messages.js reaches the Sheet only through SheetDb and never writes outside MESSAGES', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'backend', 'Messages.js'), 'utf8');
  assert.doesNotMatch(source, /SpreadsheetApp|getRange|appendRow|setValue/, 'no direct Sheet access');
  assert.deepEqual([...new Set([...source.matchAll(/SheetDb\.(insert|update)\('([A-Z_]+)'/g)].map((m) => m[2]))], ['MESSAGES']);
  assert.doesNotMatch(source, /console\.(log|info)\(/, 'message text is never logged');
});

// Rate limit

test('a roommate can store 10 new messages a minute: the 11th is refused and writes nothing, per roommate, across devices, deleted ones counting', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (let i = 1; i <= 10; i++) assert.equal(send(project, SAM, `message ${i}`).ok, true, `message ${i}`);
  const before = spreadsheet.snapshot();
  const eleventh = send(project, SAM, 'message 11');
  failed(eleventh, 'MESSAGE_RATE_LIMITED');
  assert.match(eleventh.error.message, /very quickly/);
  assert.equal(spreadsheet.snapshot(), before, 'a refused message writes nothing');
  assert.equal(project.lock.held, false);

  assert.equal(send(project, ALEX, 'message 1').duplicate, false, 'the limit is per roommate');
  assert.equal(send(server(spreadsheet), SAM, 'message 10').duplicate, true, 'a repeat of the last message is a duplicate, not a rate-limit failure');
  failed(send(server(spreadsheet), SAM, 'from my phone'), 'MESSAGE_RATE_LIMITED'); // another project instance: the count comes from the Sheet

  // Deleting does not hand back the allowance.
  const [first] = rows(spreadsheet);
  assert.equal(remove(project, SAM, first.message_id).ok, true);
  failed(send(project, SAM, 'after deleting one'), 'MESSAGE_RATE_LIMITED');

  // The window moves: 60 seconds after the first ten, the roommate can write again.
  assert.equal(send(server(spreadsheet, new Date(NOW.getTime() + 60 * 1000 - 1)), SAM, 'almost a minute later').ok, false);
  assert.equal(send(server(spreadsheet, new Date(NOW.getTime() + 60 * 1000)), SAM, 'a minute later').ok, true);
});

test('a Sheet without a usable MESSAGES tab answers with a setup problem and logs which sheet and why', () => {
  const missing = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: Object.fromEntries(Object.keys(FIXTURES).filter((name) => name !== 'MESSAGES').map((name) => [name, fixtureSheet(name)])),
  });
  const wrongHeaders = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: { ...Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)])), MESSAGES: [['message_id', 'roommate_id', 'text']] },
  });
  for (const [spreadsheet, code, why] of [[missing, 'DATABASE_NOT_SET_UP', /Missing sheet: MESSAGES/], [wrongHeaders, 'SCHEMA_INVALID', /MESSAGES: unknown column: text/]]) {
    const project = server(spreadsheet);
    const token = tokenOf(project, SAM);
    for (const result of [plain(project.get('listMessages')({ token })), plain(project.get('sendMessage')({ token, text: 'hi' }))]) {
      failed(result, code);
      assert.match(result.error.message, /isn’t set up correctly/);
      assert.doesNotMatch(JSON.stringify(result), /MESSAGES|setupDatabase/, 'the browser never learns sheet names');
    }
    const logged = project.logs.join('\n');
    assert.match(logged, new RegExp('API error ' + code + ':'));
    assert.match(logged, why);
  }
});
