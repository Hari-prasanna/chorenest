'use strict';

// What the page really receives. google.script.run turns a Date anywhere in an answer into null, and each page then
// shows its retry state ("Couldn't load rent", "Couldn't load the league", ...). So the real answers, built from real
// Sheet values (Date cells, empty cells), must hold only plain data and pass the page's own checks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject } = require('./support/appsScript');

const [ALEX, SAM, JO] = FIXTURES.ROOMMATES.map((r) => r.roommate_id); // Alex is the ADMIN and the collecting admin
const NOW = new Date('2026-12-15T09:30:00Z');
const stamp = (text) => new Date(text);

const page = () => {
  const context = vm.createContext({ Intl, Date, Math, JSON });
  for (const file of ['ScheduleView.html', 'RentView.html', 'FeedbackView.html', 'LeaderboardView.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', file), 'utf8');
    vm.runInContext(html.replace(/^[\s\S]*?<script>/, '').replace(/<\/script>[\s\S]*$/, ''), context);
  }
  return (call, ...args) => {
    context.args = args;
    return vm.runInContext(`${call}(...args)`, context);
  };
};
const assertTransportable = (value, where) => {
  const kind = Object.prototype.toString.call(value);
  assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value) || ['[object Object]', '[object Array]'].includes(kind), `${where} is a ${kind}, which google.script.run does not carry`);
  if (value && typeof value === 'object') Object.entries(value).forEach(([key, inner]) => assertTransportable(inner, `${where}.${key}`));
};

const sheetsWith = (rows) => {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  for (const [name, records] of Object.entries(rows)) sheets[name] = [sheets[name][0], ...records.map((record) => sheets[name][0].map((header) => (header in record ? record[header] : '')))];
  return sheets;
};
const projectWith = (rows) => loadProject({
  properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, RENT_COLLECTOR_MEMBER_CODE: FIXTURES.ROOMMATES[0].member_code },
  spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: sheetsWith(rows) })], now: NOW, maintenance: false,
});
const call = (project, who, name, request = {}) => project.get(name)({ token: asSignedIn(project, { roommate_id: who }).token, ...request });
const ZWSP = String.fromCharCode(0x200b);

test('a stored rent payment and the month statuses reach the page as plain data it accepts', () => {
  const payment = { payment_id: 'pay-1', roommate_id: SAM, month: ZWSP + '2026-12', amount_cents: 45000, comment: '', status: 'pending', created_at: stamp('2026-12-14T08:00:00Z'), acknowledged_by: '', acknowledged_at: '', cancelled_at: '' };
  const legacy = { ...payment, payment_id: 'pay-2', status: 'acknowledged', acknowledged_by: ALEX, acknowledged_at: stamp('2026-12-15T08:00:00Z') }; // from the retired approval step
  const project = projectWith({ RENT_PAYMENTS: [payment, legacy], RENT_STATUS: [] });
  const run = page();
  for (const who of [SAM, ALEX]) {
    const list = call(project, who, 'listRentPayments');
    const statuses = call(project, who, 'listRentStatuses', { month: '2026-12' });
    assertTransportable(list, 'listRentPayments');
    assertTransportable(statuses, 'listRentStatuses');
    assert.deepEqual(list.payments.map((p) => p.status).sort(), ['acknowledged', 'reported']);
    assert.equal(run('isValidRentList', list), true, JSON.stringify(list));
    assert.equal(run('isValidRentStatusList', statuses, '2026-12'), true, JSON.stringify(statuses));
  }
  const sent = call(project, JO, 'submitRentPayment', { submission_id: 'page-contract-0000001', month: '2026-12', amount_cents: 1050 });
  assertTransportable(sent, 'submitRentPayment');
  assert.equal(run('isValidRentPayment', sent.payment), true, JSON.stringify(sent));
});

test('stored feedback, open and resolved, reaches the page as plain data it accepts', () => {
  const row = { feedback_id: 'fb-1', roommate_id: SAM, category: 'bug', message: ZWSP + 'It is broken', page: 'rent', app_version: '1.2.0', status: 'open', created_at: stamp('2026-12-14T08:00:00Z'), resolved_at: '' };
  const project = projectWith({ FEEDBACK: [row, { ...row, feedback_id: 'fb-2', status: 'resolved', resolved_at: stamp('2026-12-15T07:00:00Z') }] });
  const list = call(project, ALEX, 'adminListFeedback');
  assertTransportable(list, 'adminListFeedback');
  assert.equal(list.feedback.length, 2);
  assert.equal(page()('isValidFeedbackList', list), true, JSON.stringify(list));
});

test('the league, this month and all time, reaches the page as plain data it accepts', () => {
  const turn = { rotation_id: FIXTURES.ROTATION[0].rotation_id, roommate_id: SAM, outcome: 'completed', due_date: stamp('2026-12-13T23:00:00Z'), resolved_at: stamp('2026-12-13T12:00:00Z'), completed_at: stamp('2026-12-13T12:00:00Z'), notes: '', created_at: stamp('2026-12-13T12:00:01Z') };
  const project = projectWith({ CLEANING_LOGS: [{ ...turn, log_id: 'log-1' }] });
  const run = page();
  for (const period of ['month', 'all']) {
    const league = call(project, SAM, 'getLeaderboard', { period });
    assertTransportable(league, 'getLeaderboard');
    assert.equal(run('isValidLeaderboard', league), true, JSON.stringify(league));
  }
});
