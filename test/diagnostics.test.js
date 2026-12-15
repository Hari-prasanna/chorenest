'use strict';

// TEMPORARY with src/frontend/Diagnostics.html: the console diagnostics name the failing field and kind, change nothing,
// and never print tokens, comments, names, amounts or a whole answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const lines = [];
const context = vm.createContext({ Intl, Date, Math, JSON, console: { info: (line) => lines.push(line) } });
for (const file of ['ScheduleView.html', 'RentView.html', 'FeedbackView.html', 'LeaderboardView.html', 'Diagnostics.html']) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', file), 'utf8');
  vm.runInContext(html.replace(/^[\s\S]*?<script>/, '').replace(/<\/script>[\s\S]*$/, ''), context);
}
const run = (code, values = {}) => {
  Object.assign(context, values);
  lines.length = 0;
  vm.runInContext(code, context);
  return lines.map((line) => JSON.parse(line.replace('[ChoreNest diag] ', '')));
};
const payment = (extra = {}) => ({
  payment_id: 'p1', month: '2026-12', amount_cents: 45050, comment: 'SECRET comment', status: 'pending', created_at: '2026-12-15T09:00:00.000Z',
  acknowledged_at: null, cancelled_at: null, is_yours: true, can_cancel: true, can_acknowledge: false, payer: { roommate_id: 'id-1', name: 'Private Name', avatar: null }, ...extra,
});
const list = (payments) => ({ ok: true, is_collector: false, payments });
const report = (answer) => run("diagAnswer('rent.list', answer, isValidRentList)", { answer })[0];

test('a good answer reports its shape and sizes, and nothing sensitive', () => {
  const [line] = run("diagAnswer('rent.list', answer, isValidRentList)", { answer: list([payment()]) });
  assert.deepEqual(
    [line.label, line.handler, line.answerType, line.valid, line.keys, line.sizes],
    ['rent.list', 'success', 'object', true, ['is_collector', 'ok', 'payments'], { payments: 1 }]
  );
  for (const secret of ['45050', 'SECRET', 'Private Name', 'id-1']) assert.ok(!JSON.stringify(line).includes(secret), secret);
});

test('the first refused field is named with the kind of value it held and what the check expects', () => {
  const wrongAmount = report(list([payment(), payment({ amount_cents: '45050' })]));
  assert.equal(wrongAmount.valid, false);
  assert.deepEqual(wrongAmount.failedAt.field, 'payments[].amount_cents');
  assert.equal(wrongAmount.failedAt.actual, 'string(length 5)');
  assert.equal(wrongAmount.failedAt.expected, 'whole number, 1 to 1000000');
  assert.ok(wrongAmount.failedAt.siblings.includes('comment'), 'sibling field names, not values');
  assert.ok(!JSON.stringify(wrongAmount).includes('45050') && !JSON.stringify(wrongAmount).includes('SECRET'));

  assert.equal(report(list([payment({ comment: undefined })])).failedAt.actual, 'undefined');
  assert.equal(report(list([payment({ payer: { roommate_id: 'id-1', name: 7 } })])).failedAt.field, 'payments[].payer.name');
  const badDate = report(list([payment({ created_at: '15.12.2026 10:00' })])).failedAt;
  assert.equal(badDate.field, 'payments[].created_at');
  assert.match(badDate.actual, /^string\(length 16\) shape 99\.99\.9999 99:99, Date\.parse fails$/);
  assert.equal(report({ ok: true, is_collector: 'no', payments: [] }).failedAt.field, 'is_collector');
  assert.equal(report({ ok: true, is_collector: false, payments: {} }).failedAt.field, 'payments');
});

test('null and an error answer are named as what they are', () => {
  assert.deepEqual([report(null).answerType, report(null).failedAt], ['null', { field: '(the answer itself)', actual: 'null' }]);
  const refused = report({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'text with a token' } });
  assert.deepEqual([refused.errorCode, refused.failedAt.field, refused.failedAt.actual], ['INTERNAL_ERROR', 'ok', 'boolean false']);
  assert.ok(!JSON.stringify(refused).includes('token'));
});

test('status, feedback and league checks are probed the same way', () => {
  const entry = (extra = {}) => ({ month: '2026-12', status: 'update_needed', pause_until: null, comment: '', updated_at: null, is_yours: false, member: { roommate_id: 'id-1', name: 'Private Name' }, ...extra });
  const [status] = run("diagAnswer('rent.status', answer, (copy) => isValidRentStatusList(copy, '2026-12'), { month: '2026-12' })", { answer: { ok: true, is_collector: false, month: '2026-12', statuses: [entry()] } });
  assert.deepEqual([status.valid, status.failedAt.field, status.context], [false, 'statuses[].is_yours', { month: '2026-12' }]);

  const item = { feedback_id: 'f1', message: 'PRIVATE message', category: 'Bug', status: 'open', page: 'plans', app_version: '1.2.0', created_at: '2026-12-15T09:00:00.000Z', resolved_at: null, author: { roommate_id: 'id-1', name: 'Private Name' } };
  const [feedback] = run("diagAnswer('feedback.list', answer, isValidFeedbackList)", { answer: { ok: true, feedback: [item] } });
  assert.deepEqual([feedback.failedAt.field, feedback.failedAt.actual, feedback.sizes], ['feedback[].category', 'string(length 3) "Bug"', { feedback: 1 }]);
  assert.ok(!JSON.stringify(feedback).includes('PRIVATE'));

  const row = { rank: 0, roommate: { roommate_id: 'id-1', name: 'Private Name', active: true }, is_you: true, points: 15, completed: 1, current_streak: 1, best_streak: 1, on_time_percent: 100 };
  const [league] = run("diagAnswer('league', answer, isValidLeaderboard, { requestedPeriod: 'month', periodMatches: true })", { answer: { ok: true, period: 'month', month: '2026-12', entries: [row] } });
  assert.deepEqual([league.failedAt.field, league.failedAt.actual, league.failedAt.expected], ['entries[].rank', 'number(whole)', 'whole number, 1 or more']);
});

test('the failure handler line holds the kind of error and a trimmed message, no long tokens', () => {
  const [line] = run("diagFailure('league', error)", { error: { name: 'Error', message: 'Exception: Service failed ' + 'a'.repeat(40) + ' tail' } });
  assert.deepEqual([line.handler, line.errorType, line.errorName, line.messageHead], ['failure', 'object', 'Error', 'Exception: Service failed … tail']);
  assert.deepEqual(run("diagFailure('rent.list', undefined)")[0].errorType, 'undefined');
  assert.deepEqual(run("diagSent('rent.list')")[0], { label: 'rent.list', event: 'request sent' });
});
