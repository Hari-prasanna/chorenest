'use strict';

// Rent payments (RentApi.js): who may report, see and cancel, what is stored, and what is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const [ALEX, SAM, JO, KIM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN, the others are ROOMMATEs
const COLLECTOR_CODE = FIXTURES.ROOMMATES[0].member_code;
const NOW = new Date('2026-03-10T12:00:00Z');
const PREFIX = String.fromCharCode(0x200b);
const [PAID, PENDING] = FIXTURES.RENT_PAYMENTS.map((p) => p.payment_id); // both Sam's, January 2026: acknowledged, then pending

function database({ without = [], edit = () => {} } = {}) {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).filter((name) => !without.includes(name)).map((name) => [name, fixtureSheet(name)]));
  edit(sheets);
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}
const server = (spreadsheet, { now = NOW, collector = COLLECTOR_CODE } = {}) => {
  const properties = { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID };
  if (collector) properties.RENT_COLLECTOR_MEMBER_CODE = collector;
  return loadProject({ properties, spreadsheets: [spreadsheet], now, maintenance: false });
};
const tokenOf = (project, who) => asSignedIn(project, { roommate_id: who }).token;
let submissions = 0;
const newKey = () => 'sub-' + String(++submissions).padStart(16, '0'); // each call without a key is a new payment, as a page makes one key per payment
const pay = (project, who, request = {}) => plain(project.get('submitRentPayment')({ token: tokenOf(project, who), submission_id: newKey(), month: '2026-03', amount_cents: 45000, ...request }));
const list = (project, who, request = {}) => plain(project.get('listRentPayments')({ token: tokenOf(project, who), ...request }));
const cancel = (project, who, paymentId) => plain(project.get('cancelRentPayment')({ token: tokenOf(project, who), payment_id: paymentId }));
const legacyAcknowledge = (project, paymentId) => project.get('SheetDb').update('RENT_PAYMENTS', paymentId, { status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: new Date(NOW) }); // as the retired approval step left it
const JUST_AFTER_PENDING = new Date('2026-01-03T12:00:00Z'); // two hours after the fixture's pending payment was sent
const rows = (spreadsheet) => {
  const [headers, ...body] = spreadsheet.getSheetByName('RENT_PAYMENTS').values;
  return body.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};
const failed = (result, code) => {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error.code, code, JSON.stringify(result));
};
const makeAdmin = (who) => (sheets) => {
  const headers = sheets.ROOMMATES[0];
  sheets.ROOMMATES.find((row) => row[0] === who)[headers.indexOf('role')] = 'ADMIN';
};

// Submitting

test('a roommate reports a payment: stored as pending, answered as reported, from the session, as whole cents, behind the text prefix', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = rows(spreadsheet).length;
  const result = pay(project, JO, { month: '2026-03', amount_cents: 45050, comment: '  March, half  ' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.duplicate, false);
  assert.deepEqual(
    [result.payment.month, result.payment.amount_cents, result.payment.comment, result.payment.status, result.payment.is_yours, result.payment.can_cancel],
    ['2026-03', 45050, 'March, half', 'reported', true, true]
  );
  assert.equal('can_acknowledge' in result.payment, false, 'nothing waits for approval');
  assert.deepEqual(result.payment.payer, { roommate_id: JO, name: 'Jo Example', avatar: null });
  const stored = rows(spreadsheet);
  assert.equal(stored.length, before + 1);
  const row = stored[stored.length - 1];
  assert.deepEqual(
    [row.roommate_id, row.month, row.amount_cents, row.comment, row.status, row.acknowledged_by, row.acknowledged_at, row.cancelled_at],
    [JO, PREFIX + '2026-03', 45050, PREFIX + 'March, half', 'pending', '', '', '']
  );
  assert.equal(typeof row.amount_cents, 'number');
  assert.ok(row.payment_id && row.created_at);
});

test('a comment is optional, a blank one is not stored, and text that looks like a formula is stored as text', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  assert.equal(pay(project, JO, { amount_cents: 100 }).payment.comment, '');
  assert.equal(pay(project, JO, { amount_cents: 101, comment: '   ' }).payment.comment, '');
  const formula = pay(project, JO, { amount_cents: 102, comment: '=HYPERLINK("http://example.com")' });
  assert.equal(formula.payment.comment, '=HYPERLINK("http://example.com")', 'shown exactly as typed');
  const stored = rows(spreadsheet);
  assert.deepEqual(stored.slice(-3).map((row) => row.comment), ['', '', PREFIX + '=HYPERLINK("http://example.com")']);
  failed(pay(project, JO, { amount_cents: 103, comment: 'x'.repeat(1001) }), 'MESSAGE_TOO_LONG');
  failed(pay(project, JO, { amount_cents: 103, comment: 42 }), 'INVALID_REQUEST');
});

test('several partial payments for one month are allowed and each stays its own record', () => {
  const project = server(database());
  for (const cents of [20000, 20000 + 1, 4999]) assert.equal(pay(project, JO, { month: '2026-03', amount_cents: cents }).ok, true);
  const mine = list(project, JO, { month: '2026-03' });
  assert.deepEqual(mine.payments.map((p) => p.amount_cents), [4999, 20001, 20000], 'newest first');
  assert.equal(new Set(mine.payments.map((p) => p.payment_id)).size, 3);
});

test('a retry with the same submission key is stored once, however late; another key is a separate partial payment', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const key = 'retry-key-0000000001';
  const first = pay(project, JO, { submission_id: key, amount_cents: 30000, comment: 'rent' });
  assert.equal(first.duplicate, false);
  assert.match(first.payment.payment_id, /^rp1-[A-Za-z0-9_-]{32}$/);
  assert.equal(first.payment.payment_id.includes(key), false, 'the key is not readable from the stored ID');
  const again = pay(project, JO, { submission_id: key, amount_cents: 30000, comment: 'rent' });
  assert.equal(again.duplicate, true);
  assert.equal(again.payment.payment_id, first.payment.payment_id);
  const before = rows(spreadsheet).length;
  for (const later of [61 * 1000, 60 * 60 * 1000, 40 * 24 * 3600 * 1000]) {
    const retry = pay(server(spreadsheet, { now: new Date(NOW.getTime() + later) }), JO, { submission_id: key, amount_cents: 30000, comment: 'rent' });
    assert.deepEqual([retry.ok, retry.duplicate, retry.payment.payment_id], [true, true, first.payment.payment_id], `a retry ${later} ms later`);
  }
  assert.equal(rows(spreadsheet).length, before, 'no retry stored anything');
  const separate = pay(server(spreadsheet, { now: new Date(NOW.getTime() + 61 * 1000) }), JO, { amount_cents: 30000, comment: 'rent' });
  assert.deepEqual([separate.duplicate, separate.payment.payment_id === first.payment.payment_id], [false, false], 'after a minute, the same amount under a new key is a second partial payment');
  assert.equal(rows(spreadsheet).length, before + 1);
});

test('the 60-second rule still holds across keys: the same payment from another tab is stored once', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const first = pay(project, JO, { amount_cents: 30000, comment: 'rent' });
  const again = pay(project, JO, { amount_cents: 30000, comment: 'rent' }); // a new key
  assert.deepEqual([again.duplicate, again.payment.payment_id], [true, first.payment.payment_id]);
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 1);
  assert.equal(pay(project, JO, { amount_cents: 30000, comment: 'other note' }).duplicate, false, 'a different comment is a different payment');
  assert.equal(pay(project, JO, { amount_cents: 30001, comment: 'rent' }).duplicate, false, 'and so is a different amount');
  assert.equal(pay(project, SAM, { amount_cents: 30000, comment: 'rent' }).duplicate, false, 'the rule is per payer');
  const later = pay(server(spreadsheet, { now: new Date(NOW.getTime() + 61 * 1000) }), JO, { amount_cents: 30000, comment: 'rent' });
  assert.equal(later.duplicate, false, 'after the window it is a separate partial payment');
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 5);
});

test('a submission key reaches only its own payer’s payment, and the same key with other details is refused as used', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const key = 'shared-key-000000001';
  const mine = pay(project, JO, { submission_id: key, amount_cents: 700 });
  const theirs = pay(project, SAM, { submission_id: key, amount_cents: 700 });
  assert.deepEqual([theirs.ok, theirs.duplicate], [true, false], 'another payer with the same key gets their own payment');
  assert.notEqual(theirs.payment.payment_id, mine.payment.payment_id);
  assert.equal(list(project, SAM).payments.some((p) => p.payment_id === mine.payment.payment_id), false);
  const before = JSON.stringify(rows(spreadsheet));
  for (const changed of [{ amount_cents: 701 }, { month: '2026-04' }, { comment: 'other' }]) {
    failed(pay(project, JO, { submission_id: key, amount_cents: 700, ...changed }), 'RENT_SUBMISSION_USED');
  }
  assert.equal(JSON.stringify(rows(spreadsheet)), before, 'nothing was stored or changed');
});

test('a retry of a payment that was cancelled is refused, not brought back; a new key sends it again', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const key = 'cancelled-key-00000001';
  const first = pay(project, JO, { submission_id: key, amount_cents: 3000, comment: 'rent' });
  assert.equal(cancel(project, JO, first.payment.payment_id).ok, true);
  const before = rows(spreadsheet).length;
  const retry = pay(project, JO, { submission_id: key, amount_cents: 3000, comment: 'rent' });
  failed(retry, 'RENT_RECENTLY_CANCELLED');
  assert.equal(retry.payment, undefined, 'no payment is presented as sent');
  assert.equal(rows(spreadsheet).length, before);
  failed(pay(project, JO, { amount_cents: 3000, comment: 'rent' }), 'RENT_RECENTLY_CANCELLED'); // a new key, within the minute
  assert.equal(rows(spreadsheet).length, before, 'the 60-second rule covers cancelled payments too');
  const later = server(spreadsheet, { now: new Date(NOW.getTime() + 61 * 1000) });
  failed(pay(later, JO, { submission_id: key, amount_cents: 3000, comment: 'rent' }), 'RENT_RECENTLY_CANCELLED'); // the old key, however late
  const fresh = pay(later, JO, { amount_cents: 3000, comment: 'rent' });
  assert.deepEqual([fresh.ok, fresh.duplicate], [true, false], 'after the window a new key is a new payment');
  assert.equal(rows(spreadsheet).length, before + 1);
  const pending = pay(later, JO, { amount_cents: 3000, comment: 'rent' });
  assert.deepEqual([pending.duplicate, pending.payment.payment_id], [true, fresh.payment.payment_id], 'a reported twin is still answered as the existing payment');
});

test('listing settles an unconfirmed submission key: found for the payer’s own stored payment only', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const key = 'settle-key-0000000001';
  assert.deepEqual(list(project, JO, { submission_id: key }).submission, { found: false }, 'never stored');
  const stored = pay(project, JO, { submission_id: key, amount_cents: 4200 });
  assert.deepEqual(list(project, JO, { submission_id: key }).submission, { found: true, payment_id: stored.payment.payment_id });
  assert.deepEqual(list(project, JO, { submission_id: key, month: '2026-01' }).submission, { found: true, payment_id: stored.payment.payment_id }, 'a month filter does not hide it');
  assert.deepEqual(list(project, SAM, { submission_id: key }).submission, { found: false }, 'another member with the same key learns nothing');
  assert.deepEqual(list(project, ALEX, { submission_id: key }).submission, { found: false }, 'not even the collecting admin');
  assert.equal(cancel(project, JO, stored.payment.payment_id).ok, true);
  assert.deepEqual(list(project, JO, { submission_id: key }).submission, { found: true, payment_id: stored.payment.payment_id }, 'cancelled since, but it was stored');
  assert.equal(list(project, JO).submission, undefined, 'only asked for, never volunteered');
  for (const bad of ['short', 'x'.repeat(65), 'has a space 0123456789', 42]) failed(list(project, JO, { submission_id: bad }), 'INVALID_REQUEST');
});

test('a retry is answered under the lock without a write; a legacy acknowledged payment is answered as it is', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const key = 'locked-key-0000000001';
  const first = pay(project, JO, { submission_id: key, amount_cents: 810 });
  const retried = eventsOf(project, () => pay(project, JO, { submission_id: key, amount_cents: 810 }));
  assert.deepEqual(retried.events, ['lock', 'unlock'], 'checked inside the lock, with nothing written or flushed');
  assert.equal(retried.result.duplicate, true);
  legacyAcknowledge(project, first.payment.payment_id);
  const afterReceipt = pay(project, JO, { submission_id: key, amount_cents: 810 });
  assert.deepEqual([afterReceipt.duplicate, afterReceipt.payment.status], [true, 'acknowledged']);
});

test('the submission key is required and must be 16 to 64 letters, digits, dashes or underscores', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const send = (extra) => plain(project.get('submitRentPayment')({ token: tokenOf(project, JO), month: '2026-03', amount_cents: 100, ...extra }));
  failed(send({}), 'INVALID_REQUEST');
  for (const bad of ['short', 'x'.repeat(65), 'has a space 0123456789', 'semi;colon;0123456789', '', 12345678901234567, null, ['sub-0000000000000001']]) failed(send({ submission_id: bad }), 'INVALID_REQUEST');
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length);
  assert.equal(send({ submission_id: 'a'.repeat(16) }).ok, true);
  assert.equal(send({ submission_id: 'B'.repeat(64) }).ok, true);
});

test('amounts must be whole cents from 1 to 1,000,000: nothing else is stored', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const bad of [0, -1, -45000, 0.5, 450.25, 1000001, NaN, Infinity, '45000', null, true, [450], {}]) {
    failed(pay(project, JO, { amount_cents: bad }), 'RENT_AMOUNT_INVALID');
  }
  failed(plain(project.get('submitRentPayment')({ token: tokenOf(project, JO), month: '2026-03' })), 'INVALID_REQUEST');
  assert.equal(pay(project, JO, { amount_cents: 1 }).ok, true);
  assert.equal(pay(project, JO, { amount_cents: 1000000 }).ok, true);
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 2);
});

test('the month must be YYYY-MM and within 24 months back and 12 ahead of the current Berlin month', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const bad of ['2026-13', '2026-00', '26-03', '2026-3', '2026/03', '2026-03-01', '', ' 2026-03', '=2026-03']) {
    failed(pay(project, JO, { month: bad }), 'RENT_MONTH_INVALID');
  }
  failed(pay(project, JO, { month: 202603 }), 'INVALID_REQUEST');
  failed(pay(project, JO, { month: '2024-02' }), 'RENT_MONTH_INVALID');
  failed(pay(project, JO, { month: '2027-04' }), 'RENT_MONTH_INVALID');
  assert.equal(pay(project, JO, { month: '2024-03', amount_cents: 11 }).ok, true);
  assert.equal(pay(project, JO, { month: '2027-03', amount_cents: 12 }).ok, true);
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 2);
  // 23:30 UTC on 31 March is already April in Berlin, which moves the window by one month.
  const edge = server(spreadsheet, { now: new Date('2026-03-31T23:30:00Z') });
  failed(pay(edge, JO, { month: '2024-03', amount_cents: 13 }), 'RENT_MONTH_INVALID');
  assert.equal(pay(edge, JO, { month: '2027-04', amount_cents: 14 }).ok, true);
});

test('the identity comes from the session: a request that names a roommate is refused, and so are unknown fields', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const extra of [{ roommate_id: SAM }, { roommate: SAM }, { status: 'acknowledged' }, { acknowledged_by: ALEX }, { payer: SAM }]) {
    failed(pay(project, JO, extra), 'INVALID_REQUEST');
  }
  failed(plain(project.get('submitRentPayment')({ month: '2026-03', amount_cents: 100 })), 'INVALID_REQUEST'); // no token at all
  failed(plain(project.get('submitRentPayment')({ token: 'v1.forged.token', submission_id: newKey(), month: '2026-03', amount_cents: 100 })), 'UNAUTHENTICATED');
  failed(plain(project.get('submitRentPayment')(null)), 'INVALID_REQUEST');
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length);
});

test('more than 10 new payments in ten minutes are refused, and that holds for the roommate only', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (let i = 0; i < 10; i++) assert.equal(pay(project, JO, { amount_cents: 1000 + i }).ok, true, `payment ${i + 1}`);
  failed(pay(project, JO, { amount_cents: 2000 }), 'RENT_RATE_LIMITED');
  assert.equal(pay(project, KIM, { amount_cents: 2000 }).ok, true, 'another roommate is not affected');
  const later = server(spreadsheet, { now: new Date(NOW.getTime() + 11 * 60 * 1000) });
  assert.equal(pay(later, JO, { month: '2026-03', amount_cents: 2001 }).ok, true);
});

test('a payment is stored without a collecting admin: nobody needs to approve it', () => {
  const spreadsheet = database();
  for (const [collector, cents] of [['', 100], ['XXX-999', 101], [FIXTURES.ROOMMATES[1].member_code, 102]]) { // none, unknown, and a ROOMMATE's code
    const result = pay(server(spreadsheet, { collector }), JO, { amount_cents: cents });
    assert.deepEqual([result.ok, result.duplicate, result.payment.status], [true, false, 'reported'], JSON.stringify(result));
  }
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 3);
  assert.deepEqual(list(server(spreadsheet, { collector: '' }), JO).payments.map((p) => p.amount_cents), [102, 101, 100]);
});

// Who sees what

test('a roommate sees only their own payments; the collecting admin sees everyone\'s, read only', () => {
  const project = server(database());
  pay(project, JO, { amount_cents: 7000 });
  const sam = list(project, SAM);
  assert.equal(sam.ok, true);
  assert.equal(sam.is_collector, false);
  assert.deepEqual(sam.payments.map((p) => p.payment_id).sort(), [PAID, PENDING].sort());
  assert.ok(sam.payments.every((p) => p.is_yours && p.payer.roommate_id === SAM && !('can_acknowledge' in p)));
  assert.deepEqual(list(project, KIM).payments, [], 'a roommate with no payments sees nothing, not other people\'s');
  assert.deepEqual(list(project, JO).payments.map((p) => p.amount_cents), [7000]);

  const collector = list(project, ALEX);
  assert.equal(collector.is_collector, true);
  assert.equal(collector.payments.length, 3);
  assert.deepEqual(collector.payments.map((p) => [p.payer.name, p.status, p.can_cancel]).sort(), [
    ['Jo Example', 'reported', false],
    ['Sam Example', 'acknowledged', false],
    ['Sam Example', 'reported', false],
  ], 'a legacy pending payment counts as reported, and nobody else\'s payment can be cancelled');
  assert.equal(list(project, JO).payments[0].can_cancel, true, 'only its payer may cancel it');
});

test('listing never carries more than the payment: no email, no hashes, no other roommate fields', () => {
  const project = server(database());
  const text = JSON.stringify(list(project, ALEX));
  assert.doesNotMatch(text, /@example|password|hash|telegram|session|member_code|"email"/);
});

test('an admin who is not the collecting admin, or a collector who lost the role, sees only their own payments', () => {
  const other = server(database({ edit: makeAdmin(JO) }));
  pay(other, SAM, { amount_cents: 500 });
  const jo = list(other, JO);
  assert.equal(jo.is_collector, false);
  assert.deepEqual(jo.payments, [], 'an ADMIN who is not the collector sees nobody\'s payments');
  const demoted = server(database({ edit: (sheets) => { sheets.ROOMMATES.find((row) => row[0] === ALEX)[sheets.ROOMMATES[0].indexOf('role')] = 'ROOMMATE'; } }));
  assert.equal(list(demoted, ALEX).is_collector, false);
  assert.deepEqual(list(demoted, ALEX).payments, []);
});

test('the month filter returns that month only, and a malformed month is refused', () => {
  const project = server(database());
  pay(project, SAM, { month: '2026-02', amount_cents: 10 });
  pay(project, SAM, { month: '2026-03', amount_cents: 20 });
  assert.deepEqual(list(project, SAM, { month: '2026-01' }).payments.map((p) => p.month), ['2026-01', '2026-01']);
  assert.deepEqual(list(project, SAM, { month: '2026-02' }).payments.map((p) => p.amount_cents), [10]);
  assert.deepEqual(list(project, ALEX, { month: '2026-03' }).payments.map((p) => p.amount_cents), [20]);
  assert.deepEqual(list(project, SAM, { month: '2025-12' }).payments, []);
  assert.equal(list(project, SAM).payments.length, 4, 'no filter lists every month');
  failed(list(project, SAM, { month: '2026-1' }), 'RENT_MONTH_INVALID');
  failed(list(project, SAM, { month: 2026 }), 'INVALID_REQUEST');
  failed(list(project, SAM, { roommate_id: JO }), 'INVALID_REQUEST');
});

// Cancelling

test('the payer cancels a reported payment: it is kept, marked cancelled, and cancelling again changes nothing, even days later', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const id = pay(project, JO, { amount_cents: 600 }).payment.payment_id;
  const result = cancel(project, JO, id);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual([result.payment.status, result.payment.can_cancel, result.payment.cancelled_at], ['cancelled', false, NOW.toISOString()]);
  const row = rows(spreadsheet).find((r) => r.payment_id === id);
  assert.equal(row.status, 'cancelled');
  assert.equal(rows(spreadsheet).length, FIXTURES.RENT_PAYMENTS.length + 1, 'nothing is deleted');
  const stamp = row.cancelled_at.getTime();
  for (const later of [3600 * 1000, 3 * 24 * 3600 * 1000]) {
    const again = cancel(server(spreadsheet, { now: new Date(NOW.getTime() + later) }), JO, id);
    assert.deepEqual([again.ok, again.payment.status], [true, 'cancelled']);
  }
  assert.equal(rows(spreadsheet).find((r) => r.payment_id === id).cancelled_at.getTime(), stamp);
});

test('a payment can be cancelled for 24 hours after it was sent, judged under the lock by the server clock', () => {
  const spreadsheet = database();
  const sent = pay(server(spreadsheet), JO, { amount_cents: 650 }).payment;
  const at = (ms) => server(spreadsheet, { now: new Date(NOW.getTime() + ms) });
  const almost = at(24 * 3600 * 1000 - 1000);
  assert.equal(list(almost, JO).payments[0].can_cancel, true, 'a second before the deadline');
  const late = at(24 * 3600 * 1000);
  assert.equal(list(late, JO).payments[0].can_cancel, false, 'at the deadline the page no longer offers it');
  const before = JSON.stringify(rows(spreadsheet));
  const refused = eventsOf(late, () => cancel(late, JO, sent.payment_id));
  failed(refused.result, 'RENT_CANCEL_EXPIRED');
  assert.deepEqual(refused.events, ['lock', 'unlock'], 'checked inside the lock, nothing written');
  assert.equal(JSON.stringify(rows(spreadsheet)), before, 'the payment stays reported');
  assert.equal(cancel(almost, JO, sent.payment_id).ok, true, 'a page left open still works until the deadline');
});

test('a legacy pending payment is a reported payment past its cancel window', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const legacy = list(project, SAM).payments.find((p) => p.payment_id === PENDING);
  assert.deepEqual([legacy.status, legacy.can_cancel, legacy.amount_cents], ['reported', false, 45000]);
  failed(cancel(project, SAM, PENDING), 'RENT_CANCEL_EXPIRED');
  assert.equal(rows(spreadsheet).find((r) => r.payment_id === PENDING).status, 'pending', 'stored as before');
  assert.equal(cancel(server(spreadsheet, { now: JUST_AFTER_PENDING }), SAM, PENDING).ok, true, 'within its own first day it could be');
});

test('only the payer can cancel: another roommate and even the collecting admin get "no such payment"', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const who of [JO, ALEX]) failed(cancel(project, who, PENDING), 'RENT_NOT_FOUND');
  failed(cancel(project, SAM, '99999999-9999-4999-8999-000000000000'), 'RENT_NOT_FOUND');
  failed(plain(project.get('cancelRentPayment')({ token: tokenOf(project, SAM), payment_id: PENDING, status: 'cancelled', extra: 1 })), 'INVALID_REQUEST');
  failed(plain(project.get('cancelRentPayment')({ token: tokenOf(project, SAM), payment_id: 'not an id!' })), 'INVALID_REQUEST');
  assert.equal(rows(spreadsheet).find((r) => r.payment_id === PENDING).status, 'pending');
});

test('an acknowledged payment cannot be cancelled, and its record does not change', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === PAID));
  failed(cancel(project, SAM, PAID), 'RENT_ALREADY_ACKNOWLEDGED');
  assert.equal(JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === PAID)), before);
});

// The retired approval step

test('nobody can acknowledge any more; acknowledged payments from before stay visible, counted and final', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  assert.equal(project.get('typeof adminAcknowledgeRentPayment'), 'undefined', 'no public endpoint');
  assert.equal(project.get('typeof adminAcknowledgeRentPayment_'), 'undefined');
  assert.equal(project.get('MONITOR_IMPORTANT_OPERATIONS').includes('adminAcknowledgeRentPayment'), false);
  const seen = list(project, SAM).payments.find((p) => p.payment_id === PAID);
  assert.deepEqual([seen.status, seen.acknowledged_at, seen.can_cancel], ['acknowledged', FIXTURES.RENT_PAYMENTS[0].acknowledged_at, false]);
  assert.equal(list(project, ALEX).payments.find((p) => p.payment_id === PAID).status, 'acknowledged');
});

// Storage guards

test('an acknowledged row cannot be changed by any code path, and the schema refuses malformed rows', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const db = project.get('SheetDb');
  const before = JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === PAID));
  assert.throws(() => db.update('RENT_PAYMENTS', PAID, { status: 'cancelled' }), /acknowledged payment cannot be changed/);
  assert.throws(() => db.update('RENT_PAYMENTS', PAID, { amount_cents: 1 }), /acknowledged payment cannot be changed/);
  assert.equal(JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === PAID)), before);
  assert.doesNotThrow(() => db.update('RENT_PAYMENTS', PENDING, { comment: PREFIX + 'a pending payment may still be corrected by the app' }));

  const good = { roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 100, status: 'pending' };
  for (const [field, value] of [['amount_cents', 1.5], ['amount_cents', 0], ['amount_cents', '100'], ['amount_cents', 1000001], ['month', '2026-03'], ['month', PREFIX + '2026-13'],
    ['status', 'paid'], ['comment', '=SUM(A1)'], ['comment', 'no prefix'], ['roommate_id', ''], ['cancelled_at', 'yesterday']]) {
    assert.throws(() => db.insert('RENT_PAYMENTS', { ...good, [field]: value }), new RegExp('RENT_PAYMENTS|' + field), `${field}=${value}`);
  }
  assert.doesNotThrow(() => db.insert('RENT_PAYMENTS', good));
});

test('the sheet is added by the migration to a database that predates it, and every other sheet stays as it is', () => {
  const spreadsheet = database({ without: ['RENT_PAYMENTS'] });
  const before = spreadsheet.getSheetByName('FEEDBACK').values.map((row) => row.slice());
  const project = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [spreadsheet], now: NOW, maintenance: true });
  const summary = plain(project.get('setupDatabase_')());
  assert.deepEqual(summary.filter((line) => !line.endsWith('unchanged')), ['RENT_PAYMENTS: created']);
  assert.deepEqual(spreadsheet.getSheetByName('RENT_PAYMENTS').values[0], ['payment_id', 'roommate_id', 'month', 'amount_cents', 'comment', 'status', 'created_at', 'acknowledged_by', 'acknowledged_at', 'cancelled_at']);
  assert.deepEqual(spreadsheet.getSheetByName('FEEDBACK').values, before);
  assert.deepEqual(plain(project.get('setupDatabase_')()).filter((line) => !line.endsWith('unchanged')), []);
});

test('before the migration the calls answer with the setup message and write nothing', () => {
  const spreadsheet = database({ without: ['RENT_PAYMENTS'] });
  const project = server(spreadsheet);
  failed(pay(project, JO), 'DATABASE_NOT_SET_UP');
  failed(list(project, JO), 'DATABASE_NOT_SET_UP');
  assert.equal(spreadsheet.getSheetByName('RENT_PAYMENTS'), null);
});

// Writes: one setValues per change, flushed under the script lock, safe to retry

const sheetOf = (spreadsheet, name = 'RENT_PAYMENTS') => spreadsheet.getSheetByName(name);
/** Records every setValues of the sheet; `fail` makes them throw, `failAppend` does the same for appendRow. */
const watchWrites = (spreadsheet, { fail = false, failAppend = false, sheetName } = {}) => {
  const sheet = sheetOf(spreadsheet, sheetName);
  const writes = [];
  const getRange = sheet.getRange.bind(sheet);
  const appendRow = sheet.appendRow.bind(sheet);
  sheet.getRange = (...args) => {
    const range = getRange(...args);
    const setValues = range.setValues;
    range.setValues = (data) => {
      writes.push({ args, data });
      if (fail) throw new Error('Service error: Spreadsheets');
      return setValues(data);
    };
    return range;
  };
  sheet.appendRow = (row) => {
    writes.push({ append: true });
    if (failAppend) throw new Error('Service error: Spreadsheets');
    return appendRow(row);
  };
  return writes;
};
const eventsOf = (project, run) => {
  project.lock.events.length = 0;
  const result = run();
  return { result, events: project.lock.events.slice() };
};

test('cancelling writes the row with one setValues, and a failed write changes nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet, { now: JUST_AFTER_PENDING });
  const writes = watchWrites(spreadsheet);
  assert.equal(cancel(project, SAM, PENDING).ok, true);
  assert.equal(writes.length, 1, 'cancelling is one write');
  assert.equal(writes[0].args[2], 1, 'one row');
  const row = rows(spreadsheet).find((r) => r.payment_id === PENDING);
  assert.deepEqual([row.status, row.cancelled_at.toISOString(), row.acknowledged_by, row.roommate_id, row.amount_cents], ['cancelled', JUST_AFTER_PENDING.toISOString(), '', SAM, 45000]);

  const broken = database();
  const brokenProject = server(broken, { now: JUST_AFTER_PENDING });
  watchWrites(broken, { fail: true });
  const before = JSON.stringify(rows(broken));
  failed(cancel(brokenProject, SAM, PENDING), 'WRITE_FAILED');
  assert.equal(JSON.stringify(rows(broken)), before, 'a failed write leaves the row exactly as it was');
  assert.deepEqual(brokenProject.lock.events.filter((e) => e === 'lock').length, brokenProject.lock.events.filter((e) => e === 'unlock').length, 'the lock is always released');
});

test('a successful write is flushed before the script lock is released; a write that changes nothing is not', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const paid = eventsOf(project, () => pay(project, JO, { submission_id: 'flushed-key-000000001', amount_cents: 800 }));
  assert.deepEqual(paid.events, ['lock', 'flush', 'unlock']);
  assert.deepEqual(eventsOf(project, () => pay(project, JO, { submission_id: 'flushed-key-000000001', amount_cents: 800 })).events, ['lock', 'unlock'], 'a duplicate writes nothing, so nothing is flushed');
  const more = pay(project, JO, { amount_cents: 900 }).payment.payment_id;
  assert.deepEqual(eventsOf(project, () => cancel(project, JO, more)).events, ['lock', 'flush', 'unlock']);
  assert.deepEqual(eventsOf(project, () => cancel(project, JO, more)).events, ['lock', 'unlock']);
  assert.deepEqual(eventsOf(project, () => list(project, JO)).events, [], 'reading never locks or flushes');
});

test('a failed flush is an error, the lock is still released, and a retry is safe', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  project.flush.fail = true;
  const before = rows(spreadsheet).length;
  const lost = eventsOf(project, () => pay(project, JO, { submission_id: 'flush-key-0000000001', amount_cents: 1234, comment: 'retry me' }));
  failed(lost.result, 'WRITE_FAILED');
  assert.deepEqual(lost.events, ['lock', 'flush', 'unlock']);
  assert.equal(JSON.stringify(lost.result).includes('Spreadsheets'), false, 'no internal detail reaches the page');
  project.flush.fail = false;
  const retried = pay(project, JO, { submission_id: 'flush-key-0000000001', amount_cents: 1234, comment: 'retry me' });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.duplicate, true, 'the retry finds the payment the failed call wrote, so it is stored once');
  assert.equal(rows(spreadsheet).length, before + 1);

  const id = retried.payment.payment_id;
  project.flush.fail = true;
  failed(cancel(project, JO, id), 'WRITE_FAILED');
  project.flush.fail = false;
  const cancelled = cancel(project, JO, id);
  assert.deepEqual([cancelled.ok, cancelled.payment.status], [true, 'cancelled']);
  assert.equal(rows(spreadsheet).filter((r) => r.payment_id === id).length, 1);
});

test('a failed append stores nothing, skips the flush, releases the lock and can be retried at once', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const writes = watchWrites(spreadsheet, { failAppend: true });
  const before = rows(spreadsheet).length;
  project.flush.calls = 0;
  failed(pay(project, JO, { submission_id: 'append-key-000000001', amount_cents: 555 }), 'WRITE_FAILED');
  assert.equal(rows(spreadsheet).length, before);
  assert.equal(project.flush.calls, 0, 'nothing was written, so nothing is flushed');
  assert.equal(project.lock.held, false);
  writes.length = 0;
  sheetOf(spreadsheet).appendRow = Object.getPrototypeOf(sheetOf(spreadsheet)).appendRow.bind(sheetOf(spreadsheet));
  const again = pay(project, JO, { submission_id: 'append-key-000000001', amount_cents: 555 });
  assert.deepEqual([again.ok, again.duplicate], [true, false]);
  assert.equal(rows(spreadsheet).length, before + 1);
});

test('the storage layer validates the merged row and treats acknowledged and cancelled payments as final', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const db = project.get('SheetDb');
  const snapshot = () => JSON.stringify(rows(spreadsheet));
  const before = snapshot();
  const stamp = new Date(NOW);
  const refused = [
    { status: 'acknowledged' },
    { status: 'acknowledged', acknowledged_by: ALEX },
    { status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: stamp, cancelled_at: stamp },
    { status: 'cancelled' },
    { status: 'cancelled', cancelled_at: stamp, acknowledged_by: ALEX },
    { status: 'pending', cancelled_at: stamp },
    { status: 'pending', acknowledged_by: ALEX },
    { acknowledged_at: stamp },
    { cancelled_at: stamp },
    { status: 'paid' },
    { amount_cents: 1.5 },
    { amount_cents: 0 },
    { month: '2026-03' },
    { comment: 'no prefix' },
    { roommate_id: '' },
  ];
  for (const changes of refused) assert.throws(() => db.update('RENT_PAYMENTS', PENDING, changes), /RENT_PAYMENTS/, JSON.stringify(changes));
  assert.equal(snapshot(), before, 'a refused change writes nothing');
  assert.throws(() => db.insert('RENT_PAYMENTS', { roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 100, status: 'acknowledged' }), /RENT_PAYMENTS/);
  assert.throws(() => db.insert('RENT_PAYMENTS', { roommate_id: SAM, month: PREFIX + '2026-03', amount_cents: 100, status: 'cancelled', acknowledged_by: ALEX, cancelled_at: stamp }), /RENT_PAYMENTS/);
  assert.doesNotThrow(() => db.update('RENT_PAYMENTS', PENDING, { status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: stamp }));
  for (const changes of [{ status: 'pending' }, { status: 'cancelled', cancelled_at: stamp }, { comment: PREFIX + 'x' }]) {
    assert.throws(() => db.update('RENT_PAYMENTS', PENDING, changes), /acknowledged payment cannot be changed/);
  }

  const other = pay(project, JO, { amount_cents: 990 }).payment.payment_id;
  assert.equal(cancel(project, JO, other).ok, true);
  const closed = JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === other));
  for (const changes of [{ status: 'pending', cancelled_at: '' }, { status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: stamp, cancelled_at: '' }, { amount_cents: 1 }, { comment: PREFIX + 'x' }]) {
    assert.throws(() => db.update('RENT_PAYMENTS', other, changes), /cancelled payment cannot be changed/, JSON.stringify(changes));
  }
  assert.equal(JSON.stringify(rows(spreadsheet).find((r) => r.payment_id === other)), closed, 'a cancelled payment is never reopened');
});

test('listing is never capped: more than 500 payments all come back, so totals and the household overview stay complete', () => {
  const MANY = 620;
  const SAMS = 560; // more than 500 of them are one roommate's own
  const spreadsheet = database({
    edit: (sheets) => {
      const [headers, ...body] = sheets.RENT_PAYMENTS;
      const template = body[1]; // a pending payment of Sam's
      const at = (name) => headers.indexOf(name);
      for (let i = 0; i < MANY; i++) {
        const row = template.slice();
        row[at('payment_id')] = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
        row[at('roommate_id')] = i < SAMS ? SAM : KIM;
        row[at('month')] = PREFIX + '2026-02';
        row[at('amount_cents')] = 100;
        row[at('comment')] = '';
        row[at('status')] = i === 0 ? 'pending' : 'cancelled'; // the oldest is the only one not cancelled
        row[at('created_at')] = new Date(Date.UTC(2025, 0, 1) + i * 60000);
        row[at('acknowledged_by')] = '';
        row[at('acknowledged_at')] = '';
        row[at('cancelled_at')] = i === 0 ? '' : new Date(Date.UTC(2025, 0, 1) + i * 60000 + 1000);
        sheets.RENT_PAYMENTS.push(row);
      }
    },
  });
  const project = server(spreadsheet);
  const mine = list(project, SAM);
  assert.equal(mine.ok, true, JSON.stringify(mine).slice(0, 200));
  assert.equal(mine.payments.length, SAMS + FIXTURES.RENT_PAYMENTS.length, 'every one of Sam\'s payments, with no cut-off');
  assert.ok(mine.payments.some((p) => p.payment_id === '00000000-0000-4000-8000-000000000000' && p.status === 'reported'), 'the oldest reported payment is still there');
  assert.ok(mine.payments.every((p) => p.is_yours), 'only their own');
  const february = list(project, SAM, { month: '2026-02' }).payments;
  assert.equal(february.length, SAMS);
  assert.equal(february.filter((p) => p.status === 'reported').length, 1);
  const everyone = list(project, ALEX);
  assert.equal(everyone.payments.length, MANY + FIXTURES.RENT_PAYMENTS.length, 'the collecting admin sees everyone\'s');
  assert.equal(everyone.payments.filter((p) => p.status === 'reported').length, 2, 'both reported payments are in the overview');
  assert.deepEqual(list(project, KIM).payments.map((p) => p.is_yours), new Array(MANY - SAMS).fill(true), 'another roommate gets only their own');
  const times = everyone.payments.map((p) => Date.parse(p.created_at));
  assert.deepEqual(times, times.slice().sort((a, b) => b - a), 'still newest first');
});

// Monthly rent status (RENT_STATUS): each member's own, visible to the collecting admin, independent per month

const STATUS_SHEET = 'RENT_STATUS';
const [LATER, HANDLED] = FIXTURES.RENT_STATUS.map((s) => s.status_id); // Sam: later arrangement, Jo: rent handled, both February 2026
const setStatus = (project, who, request = {}) => plain(project.get('setRentStatus')({ token: tokenOf(project, who), month: '2026-03', status: 'rent_handled', ...request }));
const statuses = (project, who, request = {}) => plain(project.get('listRentStatuses')({ token: tokenOf(project, who), month: '2026-03', ...request }));
const statusRows = (spreadsheet) => {
  const [headers, ...body] = spreadsheet.getSheetByName(STATUS_SHEET).values;
  return body.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
};
const fixedPayments = (spreadsheet) => JSON.stringify(spreadsheet.getSheetByName('RENT_PAYMENTS').values);

test('a month starts as "update needed", and a member sees only their own status', () => {
  const project = server(database());
  const own = statuses(project, SAM);
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.deepEqual([own.is_collector, own.month, own.statuses.length], [false, '2026-03', 1]);
  assert.deepEqual(
    [own.statuses[0].status, own.statuses[0].pause_until, own.statuses[0].comment, own.statuses[0].updated_at, own.statuses[0].is_yours],
    ['update_needed', null, '', null, true]
  );
  assert.deepEqual(own.statuses[0].member, { roommate_id: SAM, name: 'Sam Example', avatar: null });
  const february = statuses(project, SAM, { month: '2026-02' }).statuses[0];
  assert.deepEqual([february.status, february.pause_until, february.comment], ['later_arrangement', '2026-02-28', 'Paying on the 28th']);
  assert.deepEqual(Object.keys(own.statuses[0]).sort(), ['comment', 'is_yours', 'member', 'month', 'pause_until', 'status', 'updated_at'], 'nothing beyond the status');
  assert.equal(JSON.stringify(own).includes(JO), false, 'no other roommate appears');
});

test('the collecting admin sees every active roommate for the month, with defaults where nothing is stored', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const all = statuses(project, ALEX, { month: '2026-02' });
  assert.deepEqual([all.ok, all.is_collector, all.statuses.length], [true, true, 4]);
  assert.deepEqual(all.statuses.map((s) => [s.member.roommate_id, s.status]), [[ALEX, 'update_needed'], [SAM, 'later_arrangement'], [JO, 'rent_handled'], [KIM, 'update_needed']]);
  assert.deepEqual(all.statuses.map((s) => s.is_yours), [true, false, false, false]);
  const inactive = database({ edit: (sheets) => { sheets.ROOMMATES.find((row) => row[0] === KIM)[sheets.ROOMMATES[0].indexOf('active')] = false; } });
  assert.equal(statuses(server(inactive), ALEX).statuses.length, 3, 'a former roommate is not listed');
  const notCollector = server(database({ edit: makeAdmin(JO) }));
  assert.deepEqual(statuses(notCollector, JO).statuses.map((s) => s.member.roommate_id), [JO], 'another admin sees only their own');
  assert.deepEqual(statuses(notCollector, SAM).statuses.map((s) => s.member.roommate_id), [SAM]);
});

test('a member sets their own status for a month: stored once, rewritten in place, other months untouched', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = statusRows(spreadsheet).length;
  const set = setStatus(project, KIM, { status: 'personal_circumstances', comment: '  Hospital stay  ' });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual([set.rent_status.status, set.rent_status.pause_until, set.rent_status.comment, set.rent_status.updated_at, set.rent_status.is_yours], ['personal_circumstances', null, 'Hospital stay', NOW.toISOString(), true]);
  let stored = statusRows(spreadsheet);
  assert.equal(stored.length, before + 1);
  const row = stored[stored.length - 1];
  assert.deepEqual([row.roommate_id, row.month, row.status, row.pause_until, row.comment, row.updated_at.toISOString()], [KIM, PREFIX + '2026-03', 'personal_circumstances', '', PREFIX + 'Hospital stay', NOW.toISOString()]);
  assert.ok(row.status_id && row.created_at);

  const later = server(spreadsheet, { now: new Date(NOW.getTime() + 3600 * 1000) });
  const changed = setStatus(later, KIM, { status: 'landlord_direct', pause_until: '2026-03-20' });
  assert.deepEqual([changed.ok, changed.rent_status.status, changed.rent_status.pause_until, changed.rent_status.comment], [true, 'landlord_direct', '2026-03-20', ''], 'the comment follows the request');
  stored = statusRows(spreadsheet);
  assert.equal(stored.length, before + 1, 'one row per roommate and month');
  assert.equal(stored[stored.length - 1].pause_until.toISOString(), '2026-03-19T23:00:00.000Z', 'a Berlin midnight');
  assert.equal(stored[stored.length - 1].status_id, row.status_id);

  const april = setStatus(later, KIM, { month: '2026-04', status: 'rent_handled' });
  assert.equal(april.ok, true);
  assert.equal(statusRows(spreadsheet).length, before + 2, 'a new month is its own row');
  assert.equal(statuses(later, KIM, { month: '2026-05' }).statuses[0].status, 'update_needed', 'and the next month starts fresh');
  assert.equal(statuses(later, KIM).statuses[0].status, 'landlord_direct', 'March is unchanged by April');
});

test('repeating a status changes nothing, and update_needed with no comment stores nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  assert.equal(setStatus(project, KIM, { status: 'update_needed' }).rent_status.status, 'update_needed');
  assert.equal(statusRows(spreadsheet).length, FIXTURES.RENT_STATUS.length, 'the default is not written');
  setStatus(project, KIM, { status: 'later_arrangement', pause_until: '2026-03-25', comment: 'Next week' });
  const snapshot = JSON.stringify(statusRows(spreadsheet));
  project.flush.calls = 0;
  const again = eventsOf(project, () => setStatus(server(spreadsheet, { now: new Date(NOW.getTime() + 3600 * 1000) }), KIM, { status: 'later_arrangement', pause_until: '2026-03-25', comment: 'Next week' }));
  assert.equal(again.result.ok, true);
  assert.equal(JSON.stringify(statusRows(spreadsheet)), snapshot, 'nothing is rewritten, so updated_at stays');
  const back = setStatus(project, KIM, { status: 'update_needed' });
  assert.deepEqual([back.rent_status.status, back.rent_status.pause_until, back.rent_status.comment], ['update_needed', null, ''], 'a member can return a month to update needed');
  assert.equal(statusRows(spreadsheet).filter((r) => r.roommate_id === KIM).length, 1, 'the row is kept, never deleted');
});

test('only the signed-in member is changed: identity comes from the session, never from the request', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const extra of [{ roommate_id: SAM }, { member: SAM }, { acknowledged_by: ALEX }, { updated_at: '2020-01-01' }, { extra: 1 }]) {
    failed(setStatus(project, JO, extra), 'INVALID_REQUEST');
  }
  failed(plain(project.get('setRentStatus')({ token: 'v1.forged.token', month: '2026-03', status: 'rent_handled' })), 'UNAUTHENTICATED');
  failed(plain(project.get('listRentStatuses')({ token: tokenOf(project, SAM), month: '2026-03', roommate_id: JO })), 'INVALID_REQUEST');
  assert.equal(statusRows(spreadsheet).length, FIXTURES.RENT_STATUS.length);
  assert.equal(setStatus(project, SAM, { month: '2026-02', status: 'rent_handled' }).ok, true, 'Sam changes Sam\'s February');
  const rows = statusRows(spreadsheet);
  assert.equal(rows.find((r) => r.status_id === LATER).status, 'rent_handled');
  assert.equal(rows.find((r) => r.status_id === HANDLED).roommate_id, JO, 'Jo\'s row is untouched');
  assert.equal(rows.find((r) => r.status_id === HANDLED).status, 'rent_handled');
  assert.equal(setStatus(project, ALEX, { month: '2026-02', status: 'personal_circumstances' }).rent_status.member.roommate_id, ALEX, 'even the collecting admin sets only their own');
  assert.equal(rows.find((r) => r.status_id === HANDLED).status, 'rent_handled');
});

test('statuses, months, pause dates and comments are validated, and nothing is stored when they are not', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = JSON.stringify(statusRows(spreadsheet));
  for (const status of ['settled', '', 'RENT_HANDLED', 'update_needed ', 5, null]) failed(setStatus(project, KIM, { status }), status === 5 || status === null ? 'INVALID_REQUEST' : 'RENT_STATUS_INVALID');
  for (const month of ['2026-3', '2026-13', 'March', '2026-03-01', 202603]) failed(setStatus(project, KIM, { month }), month === 202603 ? 'INVALID_REQUEST' : 'RENT_MONTH_INVALID');
  failed(setStatus(project, KIM, { month: '2023-02' }), 'RENT_MONTH_INVALID');
  failed(setStatus(project, KIM, { month: '2027-04' }), 'RENT_MONTH_INVALID');
  assert.equal(setStatus(project, KIM, { month: '2024-03' }).ok, true, 'the oldest allowed month');
  assert.equal(setStatus(project, KIM, { month: '2027-03' }).ok, true, 'the newest allowed month');
  for (const pause_until of ['2026-03-10', '2026-03-09', '2025-01-01', '2027-03-12', '2026-02-30', '2026-3-20', 'tomorrow', '20260320', null, 20260320]) {
    failed(setStatus(project, KIM, { pause_until }), pause_until === null || pause_until === 20260320 ? 'INVALID_REQUEST' : 'RENT_PAUSE_INVALID');
  }
  failed(setStatus(project, KIM, { status: 'update_needed', pause_until: '2026-03-20' }), 'RENT_PAUSE_INVALID');
  assert.equal(setStatus(project, KIM, { pause_until: '2026-03-11' }).ok, true, 'tomorrow is the earliest');
  assert.equal(setStatus(project, KIM, { month: '2026-06', pause_until: '2027-03-11' }).ok, true, 'a year ahead is the limit');
  failed(setStatus(project, KIM, { month: '2026-07', pause_until: '2027-03-12' }), 'RENT_PAUSE_INVALID');
  failed(setStatus(project, KIM, { comment: 'x'.repeat(1001) }), 'MESSAGE_TOO_LONG');
  failed(setStatus(project, KIM, { comment: 42 }), 'INVALID_REQUEST');
  failed(plain(project.get('listRentStatuses')({ token: tokenOf(project, KIM) })), 'INVALID_REQUEST');
  failed(statuses(project, KIM, { month: '2026-13' }), 'RENT_MONTH_INVALID');
  assert.notEqual(JSON.stringify(statusRows(spreadsheet)), before, 'only the valid ones were stored');
  assert.equal(statusRows(spreadsheet).filter((r) => r.roommate_id === KIM).length, 4, '2026-03, 2024-03, 2027-03 and 2026-06');
});

test('a comment that looks like a formula is stored as text, and the page gets it back unchanged', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  for (const comment of ['=HYPERLINK("http://example.com")', '+1 later', '-5', '@SUM(A1)', '\tindented']) {
    const set = setStatus(project, KIM, { comment });
    assert.equal(set.ok, true, comment);
    const stored = statusRows(spreadsheet).find((r) => r.roommate_id === KIM && r.month === PREFIX + '2026-03');
    assert.equal(stored.comment.charAt(0), PREFIX, 'stored behind the text prefix');
    assert.equal(set.rent_status.comment, comment.trim() === comment ? comment : comment.trim());
  }
  assert.equal(setStatus(project, KIM, { comment: '   ' }).rent_status.comment, '', 'a blank comment is not stored');
});

test('setting a status never creates or changes a payment', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = fixedPayments(spreadsheet);
  for (const status of ['later_arrangement', 'personal_circumstances', 'landlord_direct', 'rent_handled', 'update_needed']) {
    assert.equal(setStatus(project, SAM, { month: '2026-01', status, comment: 'x' }).ok, true);
  }
  assert.equal(fixedPayments(spreadsheet), before);
  assert.equal(list(project, SAM).payments.length, FIXTURES.RENT_PAYMENTS.length);
  assert.equal(list(project, ALEX).payments.find((p) => p.payment_id === PENDING).status, 'reported', 'still as it was reported');
});

test('status writes are one write each, flushed before the lock is released, and a failure is retry-safe', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const writes = watchWrites(spreadsheet, { sheetName: STATUS_SHEET });
  const created = eventsOf(project, () => setStatus(project, KIM, { status: 'later_arrangement', pause_until: '2026-03-20' }));
  assert.deepEqual(created.events, ['lock', 'flush', 'unlock']);
  const changed = eventsOf(project, () => setStatus(project, KIM, { status: 'rent_handled' }));
  assert.deepEqual(changed.events, ['lock', 'flush', 'unlock']);
  assert.deepEqual(eventsOf(project, () => setStatus(project, KIM, { status: 'rent_handled' })).events, ['lock', 'unlock'], 'no change, no flush');
  assert.equal(eventsOf(project, () => statuses(project, KIM)).events.length, 0, 'reading never locks');

  const broken = database();
  const brokenProject = server(broken);
  brokenProject.flush.fail = true;
  const lost = eventsOf(brokenProject, () => setStatus(brokenProject, KIM, { status: 'rent_handled', comment: 'retry' }));
  failed(lost.result, 'WRITE_FAILED');
  assert.deepEqual(lost.events, ['lock', 'flush', 'unlock']);
  brokenProject.flush.fail = false;
  const retried = setStatus(brokenProject, KIM, { status: 'rent_handled', comment: 'retry' });
  assert.deepEqual([retried.ok, retried.rent_status.status], [true, 'rent_handled']);
  assert.equal(statusRows(broken).filter((r) => r.roommate_id === KIM).length, 1, 'the retry did not add a second row');

  const failing = database();
  const failingProject = server(failing);
  setStatus(failingProject, KIM, { status: 'later_arrangement', pause_until: '2026-03-20' });
  const snapshot = JSON.stringify(statusRows(failing));
  const updateWrites = watchWrites(failing, { fail: true, sheetName: STATUS_SHEET });
  failed(setStatus(failingProject, KIM, { status: 'rent_handled' }), 'WRITE_FAILED');
  assert.equal(updateWrites.length, 1, 'one write was attempted');
  assert.equal(JSON.stringify(statusRows(failing)), snapshot, 'a failed write leaves the row as it was');
  assert.equal(writes.filter((w) => !w.append).length, 1, 'changing a row is one setValues');
  assert.equal(writes.filter((w) => w.append).length, 1, 'a new row is one append');
});

test('the storage layer refuses a status row that is malformed or moved to another roommate or month', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const db = project.get('SheetDb');
  const before = JSON.stringify(statusRows(spreadsheet));
  const stamp = new Date(NOW);
  for (const changes of [{ roommate_id: JO }, { month: PREFIX + '2026-03' }, { status: 'settled' }, { status: 'update_needed' }, { pause_until: 'soon' }, { comment: 'no prefix' }, { comment: '=SUM(A1)' }, { updated_at: 'yesterday' }, { updated_at: '' }]) {
    assert.throws(() => db.update(STATUS_SHEET, LATER, changes), /RENT_STATUS|must not start/, JSON.stringify(changes));
  }
  assert.equal(JSON.stringify(statusRows(spreadsheet)), before);
  assert.doesNotThrow(() => db.update(STATUS_SHEET, LATER, { status: 'rent_handled', pause_until: '', updated_at: stamp }));
  const good = { roommate_id: KIM, month: PREFIX + '2026-03', status: 'rent_handled', updated_at: stamp };
  for (const [field, value] of [['status', 'settled'], ['month', '2026-03'], ['roommate_id', ''], ['pause_until', 'soon'], ['comment', 'x'], ['updated_at', 'x']]) {
    assert.throws(() => db.insert(STATUS_SHEET, { ...good, [field]: value }), /RENT_STATUS|must not start|field/, `${field}=${value}`);
  }
  assert.throws(() => db.insert(STATUS_SHEET, { ...good, status: 'update_needed', pause_until: stamp }), /update_needed month has no pause date/);
  assert.doesNotThrow(() => db.insert(STATUS_SHEET, good));
});

test('before the migration the status calls answer with the setup message and write nothing', () => {
  const spreadsheet = database({ without: [STATUS_SHEET] });
  const project = server(spreadsheet);
  failed(setStatus(project, KIM), 'DATABASE_NOT_SET_UP');
  failed(statuses(project, KIM), 'DATABASE_NOT_SET_UP');
  assert.equal(spreadsheet.getSheetByName(STATUS_SHEET), null);
});

// Monthly overview: who has confirmed the month, and only that

const overview = (project, who, request = {}) => plain(project.get('getRentOverview')({ token: tokenOf(project, who), month: '2026-03', ...request }));

test('the overview gives every member the active roommates’ names and whether each confirmed the month, and nothing private', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  pay(project, JO, { amount_cents: 20000, comment: 'private half' }); // a partial payment settles nothing
  assert.equal(setStatus(project, SAM, { status: 'paid', comment: 'private note' }).ok, true);
  assert.equal(setStatus(project, KIM, { status: 'later_arrangement', pause_until: '2026-03-20', comment: 'private reason' }).ok, true);
  const seen = overview(project, JO);
  assert.equal(seen.ok, true, JSON.stringify(seen));
  assert.deepEqual([seen.is_collector, seen.month, seen.due_day], [false, '2026-03', null]);
  const byName = Object.fromEntries(seen.members.map((m) => [m.name, m]));
  assert.deepEqual(Object.keys(byName).sort(), FIXTURES.ROOMMATES.filter((r) => r.active).map((r) => r.name).sort());
  assert.deepEqual([byName['Sam Example'].paid, byName['Jo Example'].paid, byName['Kim Example'].paid], [true, false, false]);
  assert.equal(byName['Jo Example'].is_you, true);
  for (const member of seen.members) assert.deepEqual(Object.keys(member).sort(), ['avatar', 'is_you', 'name', 'paid', 'roommate_id']);
  const text = JSON.stringify(seen);
  for (const secret of ['private', '20000', 'cents', 'later_arrangement', 'pause', '2026-03-20']) assert.ok(!text.includes(secret), secret);
  // The same answer for a non-collecting admin, and for the collector: the amounts stay in the collector's own calls.
  assert.deepEqual(overview(project, ALEX).members, seen.members.map((m) => ({ ...m, is_you: m.roommate_id === ALEX })));
  assert.equal(overview(server(spreadsheet, { collector: null }), ALEX).is_collector, false);
  assert.equal(overview(project, ALEX).is_collector, true);
});

test('only the collecting admin can read amounts, comments and payment history; a member and another admin cannot', () => {
  const spreadsheet = database({ edit: makeAdmin(SAM) });
  const project = server(spreadsheet);
  pay(project, JO, { amount_cents: 12345, comment: 'for the collector' });
  setStatus(project, JO, { status: 'landlord_direct', comment: 'status comment' });
  assert.equal(list(project, ALEX).payments.some((p) => p.amount_cents === 12345 && p.comment === 'for the collector'), true);
  const sharedStatuses = (who) => plain(project.get('listRentStatuses')({ token: tokenOf(project, who), month: '2026-03' })).statuses;
  assert.equal(sharedStatuses(ALEX).some((s) => s.comment === 'status comment'), true);
  for (const who of [SAM, KIM]) { // SAM is an admin but not the collector
    assert.equal(list(project, who).payments.some((p) => p.payer.roommate_id === JO), false, who);
    assert.deepEqual(sharedStatuses(who).map((s) => s.member.roommate_id), [who]);
  }
  assert.ok(!JSON.stringify(overview(project, SAM)).includes('12345'));
});

test('the due day comes from RENT_DUE_DAY and is only shown when it is a day from 1 to 28', () => {
  const project = (value) => loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, RENT_DUE_DAY: value }, spreadsheets: [database()], now: NOW, maintenance: false });
  assert.equal(overview(project('5'), JO).due_day, 5);
  for (const bad of ['0', '29', 'x', '', '2.5']) assert.equal(overview(project(bad), JO).due_day, null, bad);
});

test('the overview needs a month, refuses anything else in the request, and writes nothing', () => {
  const spreadsheet = database();
  const project = server(spreadsheet);
  const before = spreadsheet.snapshot();
  failed(plain(project.get('getRentOverview')({ token: tokenOf(project, JO) })), 'INVALID_REQUEST');
  failed(overview(project, JO, { roommate_id: SAM }), 'INVALID_REQUEST');
  failed(overview(project, JO, { month: '2026-13' }), 'RENT_MONTH_INVALID');
  assert.equal(spreadsheet.snapshot(), before);
});

test('a status is a month’s settlement only when the member says paid; setting it back reopens the month', () => {
  const project = server(database());
  assert.equal(setStatus(project, KIM, { status: 'paid' }).rent_status.status, 'paid');
  assert.equal(overview(project, JO).members.find((m) => m.roommate_id === KIM).paid, true);
  assert.equal(overview(project, JO, { month: '2026-04' }).members.find((m) => m.roommate_id === KIM).paid, false, 'each month starts on its own');
  setStatus(project, KIM, { status: 'update_needed' });
  assert.equal(overview(project, JO).members.find((m) => m.roommate_id === KIM).paid, false);
});
