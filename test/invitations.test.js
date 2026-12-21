'use strict';

// Invitation-based registration (src/backend/Invitations.js): admin-only, single-use, expiring, keyed-hash invitations;
// the roster email must match; registration makes a ROOMMATE account only; rate limits, replay and race safety.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, PROD_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');

const [ALEX, SAM, JO, KIM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const NOW = new Date('2026-03-10T12:00:00Z');
const KIM_EMAIL = 'kim@example.com';
const PASSWORD = 'a long kim sentence 42';
const later = (minutes) => new Date(NOW.getTime() + minutes * 60 * 1000);
const NO_ACCOUNT = { username: '', role: '', password_hash: '', must_change_password: '', session_version: '', failed_logins: '', locked_until: '', password_expires_at: '' };

/** The fixture household with Kim (active) not yet holding an account; `edit` may change other ROOMMATES rows. */
function database({ environment = 'DEV', edit = () => {} } = {}) {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  const [headers, ...rows] = sheets.ROOMMATES;
  const records = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
  Object.assign(records.find((r) => r.roommate_id === KIM), NO_ACCOUNT);
  edit(records);
  sheets.ROOMMATES = [headers, ...records.map((record) => headers.map((h) => record[h]))];
  return new FakeSpreadsheet(environment === 'PROD' ? PROD_SPREADSHEET_ID : DEV_SPREADSHEET_ID, { marker: environment, sheets });
}

/** One deployment: the same Sheet and cache across calls at different times. */
function deployment({ environment = 'DEV', db = database({ environment }) } = {}) {
  const cache = new Map();
  const at = (now = NOW) => {
    const project = loadProject({ properties: { ENVIRONMENT: environment, SPREADSHEET_ID: db.id }, spreadsheets: [db], now, maintenance: false, cache });
    project.get('AUTH_SETTINGS').iterations = 10000;
    return project;
  };
  return { db, cache, at };
}

const call = (project, name, request) => plain(project.get(name)(request));
const invite = (project, roommateId = KIM, by = ALEX) => call(project, 'adminCreateInvitation', { token: sessionToken(project, by), roommate_id: roommateId });
const register = (project, code, fields = {}) => call(project, 'registerWithInvitation', { code, email: KIM_EMAIL, username: 'kimmy', password: PASSWORD, ...fields });
const rows = (db, sheet) => {
  const [headers, ...values] = db.getSheetByName(sheet).values;
  return values.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
};
const invitationOf = (db, id) => rows(db, 'INVITATIONS').find((r) => r.roommate_id === id);
const roommate = (db, id) => rows(db, 'ROOMMATES').find((r) => r.roommate_id === id);
const failed = (result, code) => assert.equal(result.ok === false && result.error.code, code, JSON.stringify(result));

// ---------- issuing ----------

test('an admin gets a random code once; only its keyed hash is stored, with a 72-hour expiry', () => {
  const d = deployment();
  const first = invite(d.at());
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.match(first.invitation_code, /^[abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ2346789]{16}$/);
  assert.equal(first.expires_at, later(72 * 60).toISOString());
  assert.deepEqual([first.account.roommate_id, first.account.status], [KIM, 'none']);
  const row = invitationOf(d.db, KIM);
  assert.match(row.token_hash, /^i1\.[A-Za-z0-9_-]{43}$/);
  assert.equal(row.attempts, 0);
  assert.ok(!JSON.stringify(d.db.snapshot()).includes(first.invitation_code), 'the code itself is never stored');
  assert.notEqual(invite(d.at()).invitation_code, first.invitation_code, 'every code is fresh');
  assert.equal(rows(d.db, 'INVITATIONS').filter((r) => r.roommate_id === KIM).length, 1, 'one row per roommate, rewritten');
});

test('invitations are only for an active roommate without an account, and only from an admin', () => {
  const d = deployment({ db: database({ edit: (records) => { records.find((r) => r.roommate_id === JO).active = false; } }) });
  const before = d.db.snapshot();
  failed(invite(d.at(), SAM), 'ACCOUNT_EXISTS');
  failed(invite(d.at(), JO), 'ACCOUNT_INVALID');
  failed(invite(d.at(), KIM, SAM), 'FORBIDDEN');
  assert.equal(d.db.snapshot(), before);
});

// ---------- registering ----------

test('registering makes a ROOMMATE account, signs in, uses the code up and keeps the roster row otherwise', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  const before = roommate(d.db, KIM);
  const result = register(d.at(later(5)), code, { username: '  KimMy ', email: ' Kim@Example.com ' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.viewer, { roommate_id: KIM, name: 'Kim Example', role: 'ROOMMATE', must_change_password: false, telegram_required: false, telegram_connected: false, welcome_dismissed: false });
  const after = roommate(d.db, KIM);
  assert.deepEqual([after.username, after.role, after.must_change_password, after.active, after.email, after.member_code], ['kimmy', 'ROOMMATE', false, true, before.email, before.member_code]);
  assert.match(after.password_hash, /^pbkdf2_sha256_pepper\$/);
  assert.equal(invitationOf(d.db, KIM).token_hash, '', 'used up');
  assert.equal(call(d.at(later(6)), 'signIn', { username: 'kimmy', password: PASSWORD }).ok, true);
  failed(register(d.at(later(7)), code, { username: 'kimmy2' }), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, 'kimmy', 'a reused code changes nothing');
});

test('the request cannot ask for a role: any extra field is refused, and the account is never ADMIN', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  const before = d.db.snapshot();
  for (const extra of [{ role: 'ADMIN' }, { roommate_id: KIM }, { token: 'x' }]) failed(register(d.at(), code, extra), 'INVALID_REQUEST');
  assert.equal(d.db.snapshot(), before);
  assert.equal(register(d.at(), code).viewer.role, 'ROOMMATE');
});

test('unknown, malformed, expired and replaced codes all get INVITATION_INVALID', () => {
  const d = deployment();
  const { invitation_code: old } = invite(d.at());
  const { invitation_code: code } = invite(d.at(later(1)));
  failed(register(d.at(later(2)), old), 'INVITATION_INVALID');
  failed(register(d.at(later(2)), 'abcdefghijkmnpqr'), 'INVITATION_INVALID');
  failed(register(d.at(later(2)), 'short'), 'INVITATION_INVALID');
  failed(register(d.at(later(72 * 60 + 2)), code), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, '');
});

test('the email must be the one on the roster; five wrong emails use the code up', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  for (let i = 1; i <= 4; i++) {
    failed(register(d.at(), code, { email: 'sam@example.com' }), 'INVITATION_INVALID');
    assert.equal(invitationOf(d.db, KIM).attempts, i);
  }
  const project = d.at();
  failed(register(project, code, { email: 'someone@else.org' }), 'INVITATION_INVALID');
  assert.equal(invitationOf(d.db, KIM).token_hash, '');
  assert.ok(project.events.some((e) => e.event === 'invitation_attempts_exhausted' && e.member_id === KIM));
  failed(register(d.at(), code), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, '');
});

test('a taken username is only reported once the code and email are right; weak passwords cost nothing', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  failed(register(d.at(), 'abcdefghijkmnpqr', { username: 'sam' }), 'INVITATION_INVALID');
  failed(register(d.at(), code, { username: 'SAM' }), 'USERNAME_TAKEN');
  failed(register(d.at(), code, { username: '1bad' }), 'ACCOUNT_INVALID');
  for (const password of ['short', 'password123', 'my kimmy password']) failed(register(d.at(), code, { password }), 'PASSWORD_WEAK');
  assert.equal(invitationOf(d.db, KIM).attempts, 0);
  assert.equal(register(d.at(), code).ok, true);
});

test('a roommate who moved out, or got an account another way, can no longer register', () => {
  for (const change of [{ active: false }, { username: 'kim', role: 'ROOMMATE' }]) {
    const d = deployment();
    const { invitation_code: code } = invite(d.at());
    const sheet = d.db.getSheetByName('ROOMMATES');
    const row = sheet.values.find((r) => r[0] === KIM);
    for (const [key, value] of Object.entries(change)) row[sheet.values[0].indexOf(key)] = value;
    failed(register(d.at(), code, { username: 'kimmy' }), 'INVITATION_INVALID');
  }
});

test('two requests racing with one code: only the first creates the account', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  const project = d.at(later(1));
  const context = project.get('globalThis');
  let inner = null;
  // The slow hash runs between the two locked steps: the second request arrives exactly then and finishes first.
  project.get('hashPassword_ = (function (original) { return function (password) { if (globalThis.__race) { const race = globalThis.__race; globalThis.__race = null; race(); } return original(password); }; })(hashPassword_)');
  context.__race = () => {
    inner = register(project, code, { username: 'racer', password: 'the other racing sentence 9' });
  };
  const outer = register(project, code);
  assert.equal(inner.ok, true, JSON.stringify(inner));
  failed(outer, 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, 'racer');
});

test('an invitation that runs out while the password is being hashed is refused at the locked recheck', () => {
  const d = deployment();
  const { invitation_code: code, expires_at: expiresAt } = invite(d.at());
  const project = d.at(new Date(Date.parse(expiresAt) - 60 * 1000)); // one minute before it expires
  const afterExpiry = Date.parse(expiresAt) + 60 * 1000;
  project.get('hashPassword_ = (function (original) { return function (password) { if (globalThis.__expire) { globalThis.__expire(); globalThis.__expire = null; } return original(password); }; })(hashPassword_)');
  // The clock moves past the expiry during the slow hash, between the two locked steps.
  project.get('globalThis').__expire = () => project.get(`globalThis.Date = (function (RealDate) { return class extends RealDate { constructor(...args) { super(...(args.length ? args : [${afterExpiry}])); } static now() { return ${afterExpiry}; } }; })(globalThis.Date)`);
  failed(register(project, code), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, '', 'no account was created');
  assert.equal(roommate(d.db, KIM).password_hash, '');
  assert.notEqual(invitationOf(d.db, KIM).token_hash, '', 'the code is not consumed by a refused request');
  const fresh = d.at(new Date(Date.parse(expiresAt) - 60 * 1000));
  assert.equal(register(fresh, code).ok, true, 'the same code still works while it is valid, so the clock was the only difference');
});

test('the wrong-email limit lives in the Sheet, so a lost or cold cache does not reset it', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  for (let i = 1; i <= 4; i++) {
    failed(register(deployment({ db: d.db }).at(), code, { email: 'sam@example.com' }), 'INVITATION_INVALID'); // a new cache every time
    assert.equal(invitationOf(d.db, KIM).attempts, i);
  }
  failed(register(deployment({ db: d.db }).at(), code, { email: 'someone@else.org' }), 'INVITATION_INVALID');
  assert.equal(invitationOf(d.db, KIM).token_hash, '', 'the fifth wrong email uses the code up');
  failed(register(deployment({ db: d.db }).at(), code), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, '');
});

test('registration attempts are limited per hour for the household', () => {
  const d = deployment();
  const { invitation_code: code } = invite(d.at());
  for (let i = 0; i < 20; i++) failed(register(d.at(), 'abcdefghijkmnpqr'), 'INVITATION_INVALID');
  failed(register(d.at(), code), 'REGISTRATION_RATE_LIMITED');
  assert.equal(register(d.at(later(61)), code).ok, true, 'the next hour starts afresh');
});

test('an invitation only works in the environment that issued it', () => {
  const dev = deployment();
  const { invitation_code: code } = invite(dev.at());
  const prod = deployment({ environment: 'PROD' });
  const row = dev.db.getSheetByName('INVITATIONS').values.find((r) => r[1] === KIM);
  prod.db.getSheetByName('INVITATIONS').values.push(row.slice());
  failed(register(prod.at(), code), 'INVITATION_INVALID');
});

test('the code, email and password never reach logs or monitoring', () => {
  const d = deployment();
  const issuing = d.at();
  const { invitation_code: code } = invite(issuing);
  const projects = [issuing, d.at()];
  register(projects[1], code, { email: 'sam@example.com' });
  projects.push(d.at());
  register(projects[2], code);
  const text = JSON.stringify(projects.map((p) => [p.events, p.logs]));
  for (const secret of [code, KIM_EMAIL, 'sam@example.com', PASSWORD]) assert.ok(!text.includes(secret), 'leaked a secret value');
});

// ---------- personal links ----------

test('the invitation carries a personal link with the code when APP_URL is set, and only the bare code otherwise', () => {
  const d = deployment();
  const without = invite(d.at());
  assert.equal(without.invitation_link, null);
  const project = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: d.db.id, APP_URL: 'https://script.google.com/macros/s/AKfycbExample/exec' }, spreadsheets: [d.db], now: NOW, maintenance: false });
  project.get('AUTH_SETTINGS').iterations = 10000;
  const linked = call(project, 'adminCreateInvitation', { token: sessionToken(project, ALEX), roommate_id: KIM });
  assert.equal(linked.invitation_link, `https://script.google.com/macros/s/AKfycbExample/exec?invite=${linked.invitation_code}`);
  assert.notEqual(linked.invitation_code, without.invitation_code, 'a new invitation replaces the old one');
  // The link opens the form with the code; it creates nothing and works once, like the bare code.
  const code = new URL(linked.invitation_link).searchParams.get('invite');
  failed(register(d.at(), code, { email: '' }), 'INVALID_REQUEST');
  failed(register(d.at(), code, { email: 'someone.else@example.com' }), 'INVITATION_INVALID');
  assert.equal(roommate(d.db, KIM).username, '');
  assert.equal(register(d.at(), code).ok, true);
  failed(register(d.at(), code, { username: 'second' }), 'INVITATION_INVALID');
});

test('the page gets an invite only when the link holds a well-formed code, and never anything else', () => {
  const serve = (event) => {
    const template = { evaluate: () => ({ setTitle: () => ({ addMetaTag: () => 'page' }) }) };
    const project = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [database()], maintenance: false });
    project.get('globalThis').HtmlService = { createTemplateFromFile: () => template };
    project.get('doGet_')(event);
    return template.invite;
  };
  assert.equal(serve({ parameter: { invite: 'aCdEfGhJkMnPqRtU' } }), 'aCdEfGhJkMnPqRtU');
  assert.equal(serve({ parameter: { invite: '  aCdEfGhJkMnPqRtU ' } }), 'aCdEfGhJkMnPqRtU');
  for (const invite of ['', 'short', 'aCdEfGhJkMnPqRtU1', '"><script>alert(1)</script>', 'OOOOOOOOOOOOOOOO', ['aCdEfGhJkMnPqRtU']]) assert.equal(serve({ parameter: { invite } }), '', JSON.stringify(invite));
  assert.equal(serve(undefined), '');
  assert.equal(serve({}), '');
});
