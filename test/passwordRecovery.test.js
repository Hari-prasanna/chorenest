'use strict';

// Self-service password recovery (src/backend/PasswordRecovery.js): opt-in, DEV recipients only, no enumeration,
// keyed single-use codes with expiry, attempts, cooldown and rate limits, replay and race safety, session revocation,
// and nothing sensitive in logs, monitoring or the Sheet.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_MONITOR_ID, DEV_SPREADSHEET_ID, PROD_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');

const [ALEX, SAM, JO, KIM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const NOW = new Date('2026-03-10T12:00:00Z');
const SAM_EMAIL = 'sam@example.com';
const NEW_PASSWORD = 'a long new sentence 42';
const ENABLED = { PASSWORD_RESET_ENABLED: 'true', PASSWORD_RESET_DEV_RECIPIENTS: 'sam@example.com, jo@example.com,kim@example.com, alex@example.com' };
const later = (minutes, from = NOW) => new Date(from.getTime() + minutes * 60 * 1000);

/** The fixture household; `roommates(rows)` may change the ROOMMATES rows (objects keyed by header). */
function database({ environment = 'DEV', roommates } = {}) {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  if (roommates) {
    const [headers, ...rows] = sheets.ROOMMATES;
    const records = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
    roommates(records);
    sheets.ROOMMATES = [headers, ...records.map((record) => headers.map((h) => record[h]))];
  }
  return new FakeSpreadsheet(environment === 'PROD' ? PROD_SPREADSHEET_ID : DEV_SPREADSHEET_ID, { marker: environment, sheets });
}

/** One deployment: the same Sheet, cache and mailbox across calls at different times. */
function deployment({ properties = ENABLED, environment = 'DEV', db = database({ environment }), monitor } = {}) {
  const state = { db, monitor, cache: new Map(), mail: { sent: [], fail: false, quota: 100 }, lock: { events: [], held: false, deny: false } };
  const at = (now = NOW) => {
    const project = loadProject({
      properties: { ENVIRONMENT: environment, SPREADSHEET_ID: db.id, ...(monitor ? { MONITOR_SPREADSHEET_ID: DEV_MONITOR_ID } : {}), ...properties },
      spreadsheets: monitor ? [db, monitor] : [db], now, maintenance: false, cache: state.cache, mail: state.mail, lock: state.lock,
    });
    project.get('AUTH_SETTINGS').iterations = 10000;
    return project;
  };
  return { ...state, at };
}
const call = (project, name, request) => plain(project.get(name)(request));
const ask = (project, email = SAM_EMAIL) => call(project, 'requestPasswordReset', { email });
const verify = (project, code, email = SAM_EMAIL) => call(project, 'verifyPasswordReset', { email, code });
const complete = (project, code, password = NEW_PASSWORD, email = SAM_EMAIL) => call(project, 'completePasswordReset', { email, code, new_password: password });
const codeIn = (message) => message.body.match(/\b(\d{6})\b/)[1];
const lastCode = (d) => codeIn(d.mail.sent[d.mail.sent.length - 1]);
const resets = (db) => {
  const [headers, ...rows] = db.getSheetByName('PASSWORD_RESETS').values;
  return rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
};
const resetOf = (db, id) => resets(db).find((r) => r.roommate_id === id);
const roommate = (db, id) => {
  const [headers, ...rows] = db.getSheetByName('ROOMMATES').values;
  return rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]]))).find((r) => r.roommate_id === id);
};
const failed = (result, code) => assert.equal(result.ok === false && result.error.code, code, JSON.stringify(result));
const GENERIC = { ok: true, cooldown_seconds: 60, expires_minutes: 10 };

// ---------- switched off, DEV and PROD ----------

test('recovery is off unless PASSWORD_RESET_ENABLED is "true": every step says so and nothing is written or sent', () => {
  for (const properties of [{}, { PASSWORD_RESET_ENABLED: 'false' }, { PASSWORD_RESET_ENABLED: 'yes', PASSWORD_RESET_DEV_RECIPIENTS: SAM_EMAIL }]) {
    const d = deployment({ properties });
    const before = d.db.snapshot();
    const project = d.at();
    failed(ask(project), 'RESET_UNAVAILABLE');
    failed(verify(project, '123456'), 'RESET_UNAVAILABLE');
    failed(complete(project, '123456'), 'RESET_UNAVAILABLE');
    assert.equal(d.db.snapshot(), before);
    assert.deepEqual(d.mail.sent, []);
  }
});

test('DEV emails only the addresses in PASSWORD_RESET_DEV_RECIPIENTS; PROD emails any registered roommate', () => {
  const dev = deployment({ properties: { PASSWORD_RESET_ENABLED: 'true', PASSWORD_RESET_DEV_RECIPIENTS: 'jo@example.com' } });
  assert.deepEqual(ask(dev.at()), GENERIC, 'the same answer as for a sent code');
  assert.deepEqual(dev.mail.sent, [], 'Sam is not a DEV recipient');
  assert.equal(resetOf(dev.db, SAM), undefined, 'no code is even created');
  ask(dev.at(), 'jo@example.com');
  assert.deepEqual(dev.mail.sent.map((m) => [m.to, m.subject]), [['jo@example.com', '[DEV] Your ChoreNest password reset code']]);

  const prod = deployment({ environment: 'PROD', properties: { PASSWORD_RESET_ENABLED: 'true' } });
  assert.deepEqual(ask(prod.at()), GENERIC);
  assert.deepEqual(prod.mail.sent.map((m) => [m.to, m.subject, m.name]), [[SAM_EMAIL, 'Your ChoreNest password reset code', 'ChoreNest']]);
});

// ---------- requesting a code ----------

test('a code is emailed after the lock is released; only its keyed hash is stored, with a 10-minute expiry', () => {
  const d = deployment();
  const project = d.at();
  assert.deepEqual(ask(project, '  Sam@Example.COM '), GENERIC, 'the address is matched without case or spaces');
  const [message] = d.mail.sent;
  assert.equal(message.to, SAM_EMAIL);
  assert.equal(message.lockHeld, false, 'no Sheet lock is held while mailing');
  assert.match(message.body, /^Hi Sam Example,\n\nYour ChoreNest password reset code is: \d{6}\n\nIt works for 10 minutes, once\./);
  assert.ok(!('htmlBody' in message), 'plain text only');
  assert.doesNotMatch(message.body, /do not reply|no-?reply/i, 'a Gmail sender can receive replies');
  assert.equal(message.name, 'ChoreNest', 'the sender display name');
  const code = codeIn(message);
  const row = resetOf(d.db, SAM);
  assert.match(row.code_hash, /^r1\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(d.db.snapshot()).includes(code), 'the code itself is never stored');
  assert.ok(!JSON.stringify(resets(d.db)).includes(SAM_EMAIL), 'nor the address');
  assert.deepEqual([row.attempts, row.expires_at.toISOString(), row.sent_at.toISOString()], [0, later(10).toISOString(), NOW.toISOString()]);
  assert.deepEqual(project.utilities.sleeps, [2500], 'the answer is padded to a fixed time');
});

test('unknown, shared, inactive and disabled addresses get exactly the same answer, and nothing is sent or stored', () => {
  const cases = {
    unknown: [database(), 'nobody@example.com'],
    shared: [database({ roommates: (rows) => { rows.find((r) => r.roommate_id === KIM).email = SAM_EMAIL; } }), SAM_EMAIL],
    inactive: [database({ roommates: (rows) => { rows.find((r) => r.roommate_id === SAM).active = false; } }), SAM_EMAIL],
    disabled: [database({ roommates: (rows) => { rows.find((r) => r.roommate_id === SAM).password_hash = ''; } }), SAM_EMAIL],
    noAccount: [database({ roommates: (rows) => { Object.assign(rows.find((r) => r.roommate_id === SAM), { username: '', role: '', password_hash: '' }); } }), SAM_EMAIL],
  };
  for (const [name, [db, email]] of Object.entries(cases)) {
    const d = deployment({ db, properties: { ...ENABLED, PASSWORD_RESET_DEV_RECIPIENTS: ENABLED.PASSWORD_RESET_DEV_RECIPIENTS + ',nobody@example.com' } });
    const before = d.db.snapshot();
    const project = d.at();
    assert.deepEqual(ask(project, email), GENERIC, name);
    assert.deepEqual(d.mail.sent, [], name);
    assert.equal(d.db.snapshot(), before, name);
    assert.deepEqual(project.utilities.sleeps, [2500], `${name}: padded like a sent code`);
  }
});

test('malformed requests are refused before anything is read', () => {
  const d = deployment();
  const project = d.at();
  for (const request of [{}, { email: 5 }, { email: 'not-an-address' }, { email: 'a@b' }, { email: `${'x'.repeat(250)}@example.com` }, { email: SAM_EMAIL, extra: '1' }, null, 'sam@example.com']) {
    failed(call(project, 'requestPasswordReset', request), 'INVALID_REQUEST');
  }
  failed(call(project, 'verifyPasswordReset', { email: SAM_EMAIL }), 'INVALID_REQUEST');
  failed(call(project, 'completePasswordReset', { email: SAM_EMAIL, code: '123456' }), 'INVALID_REQUEST');
  assert.deepEqual(project.opened, []);
  assert.deepEqual(d.mail.sent, []);
});

test('a second request within a minute sends nothing; a later one replaces the code, and the old one stops working', () => {
  const d = deployment();
  ask(d.at());
  const first = lastCode(d);
  assert.deepEqual(ask(d.at(later(0.5))), GENERIC);
  assert.equal(d.mail.sent.length, 1, 'cooldown');
  ask(d.at(later(1.1)));
  assert.equal(d.mail.sent.length, 2);
  const second = lastCode(d);
  assert.equal(resets(d.db).filter((r) => r.roommate_id === SAM).length, 1, 'one row per roommate, rewritten');
  if (first !== second) failed(verify(d.at(later(1.2)), first), 'RESET_CODE_INVALID');
  assert.deepEqual(verify(d.at(later(1.3)), second), { ok: true });
});

test('each address, known or not, may ask five times an hour; the household at most thirty emails an hour', () => {
  for (const email of [SAM_EMAIL, 'nobody@example.com']) {
    const d = deployment();
    for (let i = 0; i < 5; i++) assert.deepEqual(ask(d.at(later(2 * i)), email), GENERIC, `${email} #${i + 1}`);
    failed(ask(d.at(later(11)), email), 'RESET_RATE_LIMITED');
    assert.deepEqual(ask(d.at(later(61)), email), GENERIC, 'the next hour starts afresh');
  }
  const d = deployment();
  d.cache.set(`reset-global-${Math.floor(NOW.getTime() / 3600000)}`, '30');
  const project = d.at();
  assert.deepEqual(ask(project), GENERIC);
  assert.deepEqual(d.mail.sent, []);
  assert.equal(resetOf(d.db, SAM), undefined);
  const event = project.events.find((e) => e.event === 'password_reset_not_sent');
  assert.deepEqual([event.error_code, event.member_id], ['RESET_RATE_LIMITED', SAM]);
});

test('a mail failure or an empty quota is recorded, and the answer stays the same', () => {
  for (const [setup, code] of [[(mail) => { mail.fail = true; }, 'MAIL_SEND_FAILED'], [(mail) => { mail.quota = 0; }, 'MAIL_QUOTA_EXCEEDED']]) {
    const d = deployment();
    setup(d.mail);
    const project = d.at();
    assert.deepEqual(ask(project), GENERIC);
    const event = project.events.find((e) => e.event === 'password_reset_email_failed');
    assert.deepEqual([event.error_code, event.member_id, event.service, event.outcome, event.level], [code, SAM, 'mail', 'error', 'error']);
    assert.doesNotMatch(JSON.stringify([project.events, project.logs]), /sam@example\.com|too many times/);
    if (code === 'MAIL_SEND_FAILED') assert.match(JSON.stringify(project.logs), /Reset email not sent: quota/, 'a fixed category is logged, not the error text');
  }
});

// ---------- checking the code ----------

test('verify accepts the live code without using it up; anything else is the same RESET_CODE_INVALID', () => {
  const d = deployment();
  ask(d.at());
  const code = lastCode(d);
  const wrong = code === '000000' ? '000001' : '000000';
  assert.deepEqual(verify(d.at(later(1)), code), { ok: true });
  assert.deepEqual(verify(d.at(later(2)), code), { ok: true }, 'still usable');
  failed(verify(d.at(later(2)), wrong), 'RESET_CODE_INVALID');
  failed(verify(d.at(later(2)), code, 'nobody@example.com'), 'RESET_CODE_INVALID');
  failed(verify(d.at(later(2)), code, 'jo@example.com'), 'RESET_CODE_INVALID');
  for (const malformed of ['12345', '1234567', 'abcdef', ' 123456', '']) failed(verify(d.at(later(2)), malformed), 'RESET_CODE_INVALID');
  failed(verify(d.at(later(10)), code), 'RESET_CODE_INVALID', 'expired after 10 minutes');
  assert.equal(resetOf(d.db, SAM).attempts, 1, 'only a wrong try at a live code counts');
});

test('five wrong tries use the code up, even the right one fails afterwards, and that is recorded', () => {
  const d = deployment();
  ask(d.at());
  const code = lastCode(d);
  const wrong = (i) => String((Number(code) + 1 + i) % 1000000).padStart(6, '0');
  for (let i = 0; i < 4; i++) failed(verify(d.at(later(1)), wrong(i)), 'RESET_CODE_INVALID');
  assert.equal(resetOf(d.db, SAM).attempts, 4);
  const project = d.at(later(1));
  failed(complete(project, wrong(4)), 'RESET_CODE_INVALID');
  assert.deepEqual([resetOf(d.db, SAM).attempts, resetOf(d.db, SAM).code_hash], [5, '']);
  assert.ok(project.events.some((e) => e.event === 'password_reset_attempts_exhausted' && e.member_id === SAM));
  failed(verify(d.at(later(2)), code), 'RESET_CODE_INVALID');
  failed(complete(d.at(later(2)), code), 'RESET_CODE_INVALID');
});

// ---------- setting the new password ----------

test('completing sets the new password, ends every session, clears a lock, and the code cannot be used again', () => {
  const d = deployment({ db: database({ roommates: (rows) => { Object.assign(rows.find((r) => r.roommate_id === SAM), { failed_logins: 3, locked_until: later(10) }); } }) });
  const oldToken = sessionToken(d.at(), SAM);
  ask(d.at());
  const code = lastCode(d);
  const project = d.at(later(2));
  assert.deepEqual(complete(project, code), { ok: true });
  const sam = roommate(d.db, SAM);
  assert.deepEqual([sam.session_version, sam.failed_logins, sam.locked_until, sam.must_change_password], [1, 0, '', false]);
  assert.equal(resetOf(d.db, SAM).code_hash, '');
  assert.ok(project.events.some((e) => e.event === 'password_reset_completed' && e.member_id === SAM));

  const after = d.at(later(3));
  failed(call(after, 'getRotationSchedule', { token: oldToken }), 'UNAUTHENTICATED');
  assert.equal(call(after, 'signIn', { username: 'sam', password: NEW_PASSWORD }).ok, true);
  failed(complete(d.at(later(4)), code, 'another fine sentence 7'), 'RESET_CODE_INVALID');
  failed(verify(d.at(later(4)), code), 'RESET_CODE_INVALID');
});

test('a weak new password is refused after the code check and costs no try', () => {
  const d = deployment();
  ask(d.at());
  const code = lastCode(d);
  for (const weak of ['short', 'password123', 'aaaaaaaaaaaa', 'sam-is-my-name-ok', '']) failed(complete(d.at(later(1)), code, weak), 'PASSWORD_WEAK');
  assert.equal(resetOf(d.db, SAM).attempts, 0);
  assert.deepEqual(complete(d.at(later(1)), code), { ok: true });
});

test('a password change, an admin reset or a sign-out after the email makes the code useless', () => {
  const changes = {
    signOut: (project) => call(project, 'signOut', { token: sessionToken(project, SAM) }),
    adminReset: (project) => call(project, 'adminResetSignIn', { token: sessionToken(project, ALEX), roommate_id: SAM }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const d = deployment();
    ask(d.at());
    const code = lastCode(d);
    assert.equal(change(d.at(later(1))).ok, true, name);
    failed(verify(d.at(later(2)), code), 'RESET_CODE_INVALID');
    failed(complete(d.at(later(2)), code), 'RESET_CODE_INVALID');
  }
});

test('two requests racing with one code: only the first sets a password', () => {
  const d = deployment();
  ask(d.at());
  const code = lastCode(d);
  const project = d.at(later(1));
  const context = project.get('globalThis');
  let inner = null;
  // The slow hash runs between the two locked steps: the second request arrives exactly then and finishes first.
  project.get('hashPassword_ = (function (original) { return function (password) { if (globalThis.__race) { const race = globalThis.__race; globalThis.__race = null; race(); } return original(password); }; })(hashPassword_)');
  context.__race = () => {
    inner = complete(project, code, 'the other racing sentence 9');
  };
  const outer = complete(project, code);
  assert.deepEqual(inner, { ok: true });
  failed(outer, 'RESET_CODE_INVALID');
  assert.equal(call(d.at(later(2)), 'signIn', { username: 'sam', password: 'the other racing sentence 9' }).ok, true);
});

// ---------- secrets ----------

test('the stored hash is keyed: it depends on the secret pepper and the environment', () => {
  const d = deployment();
  const account = { roommate_id: SAM, email: SAM_EMAIL, session_version: 0, password_hash: 'x' };
  const hash = (properties, environment = 'DEV') => loadProject({ properties: { ENVIRONMENT: environment, SPREADSHEET_ID: d.db.id, ...properties }, spreadsheets: [d.db] }).get('resetCodeHash_')(account, '123456', 1);
  const base = hash({});
  assert.notEqual(hash({ PASSWORD_PEPPER: 'another-password-pepper-0123456789abcdefghijklmno' }), base);
  assert.notEqual(hash({}, 'PROD'), base);
  assert.match(base, /^r1\.[A-Za-z0-9_-]{43}$/);
});

test('logs, monitoring and the Sheet never contain the address, the code or the password', () => {
  const monitor = new FakeSpreadsheet(DEV_MONITOR_ID);
  const d = deployment({ monitor });
  const projects = [d.at()];
  ask(projects[0]);
  const code = lastCode(d);
  const wrong = code === '111111' ? '222222' : '111111';
  projects.push(d.at(later(1)));
  verify(projects[1], wrong);
  verify(projects[1], code);
  complete(projects[1], code);
  ask(projects[1], 'nobody@example.com');
  const text = JSON.stringify([projects.map((p) => [p.events, p.logs]), monitor.snapshot(), resets(d.db)]);
  for (const secret of [SAM_EMAIL, 'nobody@example.com', code, wrong, NEW_PASSWORD]) assert.ok(!text.includes(secret), `leaked ${secret}`);
  const names = monitor.getSheetByName('EVENTS').values.slice(1).map((row) => row[4]);
  assert.ok(names.includes('password_reset_sent') && names.includes('password_reset_completed'), names.join());
});
