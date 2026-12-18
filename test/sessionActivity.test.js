'use strict';

// Sliding sessions (src/backend/Auth.js, AuthApi.js): 60 days without use ends a session, use renews it with at most one
// write a day, a background call renews nothing, the six-month ceiling and every revocation still hold.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, fixtureSheet, loadProject, plain, sessionToken } = require('./support/appsScript');

const [ALEX, SAM] = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
const NOW = new Date('2026-03-10T12:00:00Z');
const DAY = 24 * 3600e3;
const at = (days, extra = 0) => new Date(NOW.getTime() + days * DAY + extra);

function database() {
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}
const projectAt = (db, now) => loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [db], now, maintenance: false });
const ok = (result) => result && result.ok === true;
const codeOf = (result) => (result && result.error ? result.error.code : 'OK');
const lastActive = (db, id) => {
  const [headers, ...rows] = db.getSheetByName('ROOMMATES').values;
  const value = rows.find((r) => r[0] === id)[headers.indexOf('last_active_at')];
  return value === '' ? null : value.getTime();
};
const schedule = (db, token, now) => plain(projectAt(db, now).get('getRotationSchedule')({ token }));

test('use renews the session, a quiet 60 days ends it, and the six-month ceiling ends it however much it is used', () => {
  const db = database();
  const token = sessionToken(projectAt(db, NOW), SAM);
  assert.equal(codeOf(schedule(db, token, at(0))), 'OK');
  assert.equal(lastActive(db, SAM), null, 'a call right after sign-in changes nothing');
  // Used every 50 days: it never sits idle for more than 60.
  for (const day of [50, 100, 150]) assert.equal(codeOf(schedule(db, token, at(day))), 'OK', 'day ' + day);
  assert.equal(lastActive(db, SAM), at(150).getTime());
  assert.equal(codeOf(schedule(db, token, at(182))), 'OK', 'still inside six months');
  assert.equal(codeOf(schedule(db, token, at(183, 1))), 'UNAUTHENTICATED', 'the absolute maximum, despite use');

  const idle = database();
  const idleToken = sessionToken(projectAt(idle, NOW), SAM);
  assert.equal(codeOf(schedule(idle, idleToken, at(60))), 'OK');
  const quiet = database();
  const quietToken = sessionToken(projectAt(quiet, NOW), SAM);
  assert.equal(codeOf(schedule(quiet, quietToken, at(60, 1))), 'UNAUTHENTICATED', 'more than 60 days without use');
  assert.equal(lastActive(quiet, SAM), null, 'a refused call renews nothing');
});

test('activity is written at most once a day', () => {
  const db = database();
  const token = sessionToken(projectAt(db, NOW), SAM);
  schedule(db, token, at(0, 3600e3));
  assert.equal(lastActive(db, SAM), null, 'inside the first day: no write');
  schedule(db, token, at(2));
  const first = db.snapshot();
  assert.equal(lastActive(db, SAM), at(2).getTime());
  schedule(db, token, at(2, 23 * 3600e3));
  assert.equal(db.snapshot(), first, 'a second call within a day writes nothing');
  schedule(db, token, at(3, 3600e3));
  assert.equal(lastActive(db, SAM), at(3, 3600e3).getTime(), 'a day later it is renewed once more');
});

test('only the signed-in person’s own row is written, and the write touches no other account field', () => {
  const db = database();
  const token = sessionToken(projectAt(db, NOW), SAM);
  const [headers, ...before] = db.getSheetByName('ROOMMATES').values.map((row) => row.slice());
  schedule(db, token, at(5));
  const after = db.getSheetByName('ROOMMATES').values.slice(1);
  const column = headers.indexOf('last_active_at');
  after.forEach((row, index) => row.forEach((value, i) => {
    if (i === column && row[0] === SAM) return;
    assert.deepEqual(value, before[index][i], row[0] + ' ' + headers[i]);
  }));
});

test('an admin call is use too, and a call that fails to record it still answers', () => {
  const db = database();
  const token = sessionToken(projectAt(db, NOW), ALEX);
  assert.equal(ok(plain(projectAt(db, at(4)).get('adminListAccounts')({ token }))), true);
  assert.equal(lastActive(db, ALEX), at(4).getTime());

  const broken = database();
  const brokenToken = sessionToken(projectAt(broken, NOW), SAM);
  const project = projectAt(broken, at(4));
  const sheet = broken.getSheetByName('ROOMMATES');
  const original = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => {
    const range = original(...args);
    return { ...range, setValues: () => { throw new Error('Service error: Spreadsheets'); } };
  };
  assert.equal(codeOf(plain(project.get('getRotationSchedule')({ token: brokenToken }))), 'OK', 'recording is best effort');
});

test('logout, a password change, a reset and a disabled account still end a session that is in regular use', () => {
  const db = database();
  const token = sessionToken(projectAt(db, NOW), SAM);
  assert.equal(codeOf(schedule(db, token, at(30))), 'OK');
  const project = projectAt(db, at(31));
  project.get('SheetDb').update('ROOMMATES', SAM, { session_version: 1 });
  assert.equal(codeOf(schedule(db, token, at(31, 1000))), 'UNAUTHENTICATED', 'revoked');
  const disabled = database();
  const other = sessionToken(projectAt(disabled, NOW), SAM);
  projectAt(disabled, at(1)).get('SheetDb').update('ROOMMATES', SAM, { active: false });
  assert.equal(codeOf(schedule(disabled, other, at(2))), 'UNAUTHENTICATED', 'deactivated');
  const signedOut = database();
  const out = sessionToken(projectAt(signedOut, NOW), SAM);
  assert.equal(plain(projectAt(signedOut, at(2)).get('signOut')({ token: out })).ok, true);
  assert.equal(codeOf(schedule(signedOut, out, at(3))), 'UNAUTHENTICATED', 'signed out');
});

// ---------- sign-in after a quiet spell (an expired token must stay expired) ----------

const PASSWORD = 'correct horse battery';

/** Fixtures where Sam can sign in with PASSWORD. */
function databaseWithPassword() {
  const hasher = loadProject({ properties: { ENVIRONMENT: 'DEV' }, maintenance: false });
  hasher.get('AUTH_SETTINGS').iterations = 10000;
  const hash = hasher.get('hashPassword_')(PASSWORD);
  const sheets = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  const headers = sheets.ROOMMATES[0];
  sheets.ROOMMATES = sheets.ROOMMATES.map((row, i) => (i > 0 && row[0] === SAM ? row.map((value, j) => (headers[j] === 'password_hash' ? hash : value)) : row));
  return new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets });
}
const signIn = (db, now) => {
  const project = projectAt(db, now);
  project.get('AUTH_SETTINGS').iterations = 10000;
  return plain(project.get('signIn')({ username: FIXTURES.ROOMMATES[1].username, password: PASSWORD }));
};
const versionOf = (db, id) => {
  const [headers, ...rows] = db.getSheetByName('ROOMMATES').values;
  return rows.find((r) => r[0] === id)[headers.indexOf('session_version')];
};

test('signing in records the activity under the lock, and signing in after 60 quiet days ends every older token', () => {
  const db = databaseWithPassword();
  const first = signIn(db, NOW);
  assert.equal(ok(first), true, JSON.stringify(first));
  assert.equal(lastActive(db, SAM), NOW.getTime(), 'sign-in itself is recorded');
  assert.equal(versionOf(db, SAM) || 0, 0, 'a sign-in within the window keeps other devices signed in');
  assert.equal(codeOf(schedule(db, first.session.token, at(1))), 'OK');

  // The first token goes quiet for 61 days and is refused; the same person signs in on another device.
  assert.equal(codeOf(schedule(db, first.session.token, at(62))), 'UNAUTHENTICATED');
  const second = signIn(db, at(62));
  assert.equal(ok(second), true);
  assert.equal(lastActive(db, SAM), at(62).getTime());
  // Using the new session must not make the expired one valid again.
  assert.equal(codeOf(schedule(db, second.session.token, at(64))), 'OK');
  assert.equal(codeOf(schedule(db, first.session.token, at(64))), 'UNAUTHENTICATED', 'the expired token stays expired');
});

test('a password change records activity too', () => {
  const db = databaseWithPassword();
  const signedIn = signIn(db, NOW);
  const project = projectAt(db, at(1));
  project.get('AUTH_SETTINGS').iterations = 10000;
  const changed = plain(project.get('changePassword')({ token: signedIn.session.token, current_password: PASSWORD, new_password: 'another long passphrase 7' }));
  assert.equal(ok(changed), true, JSON.stringify(changed));
  assert.equal(lastActive(db, SAM), at(1).getTime());
});

test('the 60-day limit is judged at the lock after hashing: exactly 60 days keeps other sessions, a hash that crosses it ends them', () => {
  const setLastActive = (db, ms) => {
    const [headers, ...rows] = db.getSheetByName('ROOMMATES').values;
    rows.find((r) => r[0] === SAM)[headers.indexOf('last_active_at')] = new Date(ms);
  };
  // Hashing is slow in production; here the clock jumps `skewMs` while the password is checked.
  const signInWithSlowHash = (db, skewMs) => {
    const project = projectAt(db, NOW);
    project.get('AUTH_SETTINGS').iterations = 10000;
    project.get(`(() => {
      const RealDate = Date;
      let skew = 0;
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [RealDate.now() + skew])); }
        static now() { return RealDate.now() + skew; }
      };
      const verify = verifyPassword_;
      verifyPassword_ = function () { const result = verify.apply(null, arguments); skew = ${skewMs}; return result; };
    })()`);
    return plain(project.get('signIn')({ username: FIXTURES.ROOMMATES[1].username, password: PASSWORD }));
  };
  const cases = [
    [0, 0, false, 'exactly 60 days, no delay'],
    [1, 0, true, '60 days and a millisecond'],
    [0, 1, true, 'exactly 60 days when the check began, one millisecond more by the time the lock is held'],
    [-1000, 999, false, 'still inside the limit after the delay'],
  ];
  for (const [extra, skew, revoked, label] of cases) {
    const db = databaseWithPassword();
    setLastActive(db, NOW.getTime() - 60 * DAY - extra);
    const result = signInWithSlowHash(db, skew);
    assert.equal(ok(result), true, label + ' ' + JSON.stringify(result));
    assert.equal(versionOf(db, SAM) || 0, revoked ? 1 : 0, label);
    assert.equal(lastActive(db, SAM), NOW.getTime() + skew, label + ': activity is stamped with the time at the lock');
  }
});
