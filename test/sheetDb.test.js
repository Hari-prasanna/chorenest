'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  DEV_SPREADSHEET_ID,
  PROD_SPREADSHEET_ID,
  FIXTURES,
  FakeSpreadsheet,
  fixtureRecords,
  fixtureSheet,
  loadProject,
  plain,
  writableFixture,
} = require('./support/appsScript');

const ROOMMATE_HEADERS = ['roommate_id', 'member_code', 'name', 'email', 'telegram_username', 'active', 'welcome_sent_at', 'created_at', 'username', 'role', 'password_hash', 'must_change_password', 'session_version', 'failed_logins', 'locked_until', 'password_expires_at', 'avatar', 'telegram_chat_id', 'last_active_at'];

function devProject(spreadsheets, properties = {}) {
  return loadProject({
    properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...properties },
    spreadsheets,
  });
}

function setUpSpreadsheet(id, environment) {
  const spreadsheet = new FakeSpreadsheet(id);
  loadProject({ properties: { ENVIRONMENT: environment, SPREADSHEET_ID: id }, spreadsheets: [spreadsheet] }).get('setupDatabase_')();
  return spreadsheet;
}

// Missing configuration

test('missing or invalid ENVIRONMENT fails before SPREADSHEET_ID is used', () => {
  for (const environment of [undefined, '', 'dev', 'STAGING']) {
    const properties = { SPREADSHEET_ID: DEV_SPREADSHEET_ID };
    if (environment !== undefined) properties.ENVIRONMENT = environment;
    const project = loadProject({ properties, spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID)] });
    assert.throws(() => project.get('SheetDb').list('ROOMMATES'), /Invalid ENVIRONMENT/);
    assert.throws(() => project.get('setupDatabase_')(), /Invalid ENVIRONMENT/);
    assert.deepEqual(project.opened, []);
  }
});

test('missing or malformed SPREADSHEET_ID fails without opening a spreadsheet', () => {
  const url = `https://docs.google.com/spreadsheets/d/${DEV_SPREADSHEET_ID}/edit`;
  for (const spreadsheetId of [undefined, '', 'short', url]) {
    const project = loadProject({
      properties: spreadsheetId === undefined ? { ENVIRONMENT: 'DEV' } : { ENVIRONMENT: 'DEV', SPREADSHEET_ID: spreadsheetId },
    });
    assert.throws(() => project.get('SheetDb').list('ROOMMATES'), /Invalid SPREADSHEET_ID/);
    assert.throws(() => project.get('setupDatabase_')(), /Invalid SPREADSHEET_ID/);
    assert.throws(() => project.get('diagnoseDatabase_')(), /Invalid SPREADSHEET_ID/);
    assert.deepEqual(project.opened, []);
  }
});

test('data access refuses a spreadsheet that has not been set up', () => {
  const project = devProject([new FakeSpreadsheet(DEV_SPREADSHEET_ID)]);
  assert.throws(() => project.get('SheetDb').list('ROOMMATES'), /not set up/);
});

// Environment isolation

test('each project opens only the spreadsheet in its own Script Properties', () => {
  const dev = setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV');
  const prod = setUpSpreadsheet(PROD_SPREADSHEET_ID, 'PROD');
  const devApp = devProject([dev, prod]);
  const prodApp = loadProject({ properties: { ENVIRONMENT: 'PROD', SPREADSHEET_ID: PROD_SPREADSHEET_ID }, spreadsheets: [dev, prod] });

  devApp.get('SheetDb').insert('ROOMMATES', { member_code: 'DEV-001', name: 'Dev', email: 'dev@example.com', active: true });
  prodApp.get('SheetDb').insert('ROOMMATES', { member_code: 'PRD-001', name: 'Prod', email: 'prod@example.com', active: true });

  assert.deepEqual(devApp.opened, [DEV_SPREADSHEET_ID]);
  assert.deepEqual(prodApp.opened, [PROD_SPREADSHEET_ID]);
  assert.deepEqual(plain(devApp.get('SheetDb').list('ROOMMATES').map((r) => r.name)), ['Dev']);
  assert.deepEqual(plain(prodApp.get('SheetDb').list('ROOMMATES').map((r) => r.name)), ['Prod']);
});

test('data access refuses a spreadsheet whose time zone differs from the script', () => {
  // Africa/Lagos shares Berlin's winter offset but has no daylight saving time.
  for (const timeZone of ['America/Los_Angeles', 'Etc/UTC', 'Europe/London', 'Africa/Lagos']) {
    const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
      marker: 'DEV',
      timeZone,
      sheets: { ROOMMATES: fixtureSheet('ROOMMATES') },
    });
    const before = spreadsheet.snapshot();
    const project = devProject([spreadsheet]);
    const message = new RegExp(`time zone ${timeZone} does not match script time zone Europe/Berlin`);
    assert.throws(() => project.get('SheetDb').list('ROOMMATES'), message);
    assert.throws(() => project.get('SheetDb').insert('ROOMMATES', writableFixture('ROOMMATES')), message);
    assert.equal(spreadsheet.snapshot(), before);

    const report = plain(project.get('diagnoseDatabase_')());
    assert.equal(report.ok, false, timeZone);
    assert.equal(report.spreadsheetTimeZone, timeZone);
  }
});

test('Arctic/Longyearbyen is accepted as the IANA link to Europe/Berlin', () => {
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, { timeZone: 'Arctic/Longyearbyen' });
  const project = devProject([spreadsheet]);
  project.get('setupDatabase_')();
  const stored = project.get('SheetDb').insert('ROOMMATES', writableFixture('ROOMMATES'));
  assert.equal(project.get('SheetDb').list('ROOMMATES')[0].roommate_id, stored.roommate_id);

  const report = plain(project.get('diagnoseDatabase_')());
  assert.equal(report.ok, true);
  assert.equal(report.spreadsheetTimeZone, 'Arctic/Longyearbyen');
  assert.equal(report.scriptTimeZone, 'Europe/Berlin');

  const timeZonesMatch = project.get('timeZonesMatch_');
  assert.equal(timeZonesMatch('Europe/Berlin', 'Arctic/Longyearbyen'), true);
  assert.equal(timeZonesMatch('Arctic/Longyearbyen', 'America/Los_Angeles'), false);
  assert.equal(timeZonesMatch('Europe/Oslo', 'Europe/Berlin'), false);
});

test('DEV configured with the PROD spreadsheet ID refuses to read, write or set up', () => {
  const prod = setUpSpreadsheet(PROD_SPREADSHEET_ID, 'PROD');
  const before = prod.snapshot();
  const devApp = devProject([prod], { SPREADSHEET_ID: PROD_SPREADSHEET_ID });

  assert.throws(() => devApp.get('SheetDb').list('ROOMMATES'), /belongs to PROD, not DEV/);
  assert.throws(
    () => devApp.get('SheetDb').insert('ROOMMATES', { member_code: 'XXX-001', name: 'Xavier', email: 'x@example.com', active: true }),
    /belongs to PROD, not DEV/
  );
  assert.throws(() => devApp.get('setupDatabase_')(), /belongs to PROD, not DEV/);
  assert.equal(prod.snapshot(), before);
});

test('diagnoseDatabase is DEV-only and read-only', () => {
  const prod = setUpSpreadsheet(PROD_SPREADSHEET_ID, 'PROD');
  const prodApp = loadProject({ properties: { ENVIRONMENT: 'PROD', SPREADSHEET_ID: PROD_SPREADSHEET_ID }, spreadsheets: [prod] });
  assert.throws(() => prodApp.get('diagnoseDatabase_')(), /only available in DEV/);
  assert.deepEqual(prodApp.opened, []);

  const blank = new FakeSpreadsheet(DEV_SPREADSHEET_ID);
  const before = blank.snapshot();
  const report = plain(devProject([blank]).get('diagnoseDatabase_')());
  assert.equal(report.ok, false);
  assert.equal(report.environmentMarker, null);
  assert.deepEqual(report.sheets.ROOMMATES, { exists: false });
  assert.equal(blank.snapshot(), before);
});

test('diagnoseDatabase reports a healthy DEV database', () => {
  const report = plain(devProject([setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV')]).get('diagnoseDatabase_')());
  assert.equal(report.ok, true);
  assert.equal(report.spreadsheetId, DEV_SPREADSHEET_ID);
  assert.equal(report.spreadsheetTimeZone, report.scriptTimeZone);
  assert.deepEqual(report.sheets.ROTATION, { exists: true, rows: 0, missing: [], errors: [] });
});

// Admin entry points

test('admin functions reject web app visitors other than the owner', () => {
  for (const activeUser of ['', 'roommate@example.com']) {
    const project = loadProject({
      properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID },
      spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID)],
      activeUser,
    });
    for (const name of ['setupDatabase_', 'diagnoseDatabase_']) {
      assert.throws(() => project.get(name)(), /only be run by the script owner/, `${name} as ${JSON.stringify(activeUser)}`);
    }
    assert.deepEqual(project.opened, []);
  }
});

test('the web app executes as the deploying owner, which the admin owner check relies on', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'appsscript.json'), 'utf8'));
  assert.equal(manifest.webapp.executeAs, 'USER_DEPLOYING');
});

// Setup

test('setupDatabase creates all sheets with headers and marks the environment', () => {
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID);
  const summary = plain(devProject([spreadsheet]).get('setupDatabase_')());
  assert.deepEqual(summary, [
    'ROOMMATES: created',
    'ROTATION: created',
    'CLEANING_LOGS: created',
    'SWAPS: created',
    'VACATIONS: created',
    'MESSAGES: created',
    'PASSWORD_RESETS: created',
    'FEEDBACK: created',
    'RENT_PAYMENTS: created',
    'RENT_STATUS: created',
    'INVITATIONS: created',
    'TELEGRAM_PAIRINGS: created',
  ]);
  assert.deepEqual(spreadsheet.getSheetByName('ROOMMATES').values, [ROOMMATE_HEADERS]);
  assert.equal(spreadsheet.getSheetByName('SWAPS').frozenRows, 1);
  assert.deepEqual(spreadsheet.metadata, [{ key: 'chorenest_environment', value: 'DEV' }]);
});

test('setupDatabase is repeatable and keeps existing data', () => {
  const spreadsheet = setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV');
  const project = devProject([spreadsheet]);
  project.get('SheetDb').insert('ROOMMATES', { member_code: 'ALX-001', name: 'Alex', email: 'alex@example.com', active: true });
  const before = spreadsheet.snapshot();

  const summary = plain(project.get('setupDatabase_')());
  assert.ok(summary.every((line) => line.endsWith('unchanged')));
  assert.equal(spreadsheet.snapshot(), before);
});

test('setupDatabase appends missing columns without moving existing data', () => {
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    sheets: { ROOMMATES: [['name', 'roommate_id'], ['Alex', 'm1']] },
  });
  const summary = plain(devProject([spreadsheet]).get('setupDatabase_')());
  assert.equal(summary[0], 'ROOMMATES: added member_code, email, telegram_username, active, welcome_sent_at, created_at, username, role, password_hash, must_change_password, session_version, failed_logins, locked_until, password_expires_at, avatar, telegram_chat_id, last_active_at');
  assert.deepEqual(spreadsheet.getSheetByName('ROOMMATES').values, [
    ['name', 'roommate_id', 'member_code', 'email', 'telegram_username', 'active', 'welcome_sent_at', 'created_at', 'username', 'role', 'password_hash', 'must_change_password', 'session_version', 'failed_logins', 'locked_until', 'password_expires_at', 'avatar', 'telegram_chat_id', 'last_active_at'],
    ['Alex', 'm1'],
  ]);
});

test('setupDatabase adds only the FEEDBACK sheet to a database that predates it, and keeps every other cell', () => {
  const spreadsheet = setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV');
  const project = devProject([spreadsheet]);
  project.get('SheetDb').insert('ROOMMATES', { member_code: 'ALX-001', name: 'Alex', email: 'alex@example.com', active: true });
  spreadsheet.sheets.delete('FEEDBACK'); // the state of a database set up before feedback existed
  const before = spreadsheet.snapshot();

  const summary = plain(project.get('setupDatabase_')());
  assert.deepEqual(summary.filter((line) => !line.endsWith('unchanged')), ['FEEDBACK: created']);
  const feedback = spreadsheet.getSheetByName('FEEDBACK');
  assert.deepEqual(feedback.values, [['feedback_id', 'roommate_id', 'category', 'message', 'page', 'app_version', 'status', 'created_at', 'resolved_at']]);
  assert.equal(feedback.frozenRows, 1);
  spreadsheet.sheets.delete('FEEDBACK');
  assert.equal(spreadsheet.snapshot(), before, 'nothing else changed');

  assert.deepEqual(plain(project.get('setupDatabase_')()).filter((line) => !line.endsWith('unchanged')), ['FEEDBACK: created'], 'and it is created again if missing');
  assert.ok(plain(project.get('setupDatabase_')()).every((line) => line.endsWith('unchanged')), 'a repeat changes nothing');
});

test('setupDatabase changes nothing if any sheet has an unfixable problem', () => {
  const cases = {
    'unknown column': [['roommate_id', 'nickname']],
    'data in row 1': [['Alex', 'alex@example.com']],
    'data without a header': [['roommate_id'], ['m1', 'stray']],
  };
  for (const [label, values] of Object.entries(cases)) {
    const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, { sheets: { ROOMMATES: values } });
    const before = spreadsheet.snapshot();
    assert.throws(() => devProject([spreadsheet]).get('setupDatabase_')(), /made no changes/, label);
    assert.equal(spreadsheet.snapshot(), before, label);
  }
});

// Mapping through SheetDb

const RENT_HEADERS = ['payment_id', 'roommate_id', 'month', 'amount_cents', 'comment', 'status', 'created_at', 'acknowledged_by', 'acknowledged_at', 'cancelled_at'];

test('insert keeps an ID the caller passes, refuses an unusable one, and never takes one from the record', () => {
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: { RENT_PAYMENTS: [RENT_HEADERS] } });
  const SheetDb = devProject([spreadsheet]).get('SheetDb');
  const payment = { roommate_id: 'id-1', month: String.fromCharCode(0x200b) + '2026-03', amount_cents: 100, status: 'pending' };
  assert.equal(SheetDb.insert('RENT_PAYMENTS', payment, 'rp1-chosen-by-the-caller').payment_id, 'rp1-chosen-by-the-caller');
  assert.equal(spreadsheet.getSheetByName('RENT_PAYMENTS').values[1][0], 'rp1-chosen-by-the-caller');
  for (const bad of ['', 'has space', 'x'.repeat(65), '=HYPERLINK', null]) assert.throws(() => SheetDb.insert('RENT_PAYMENTS', payment, bad), /not a usable row ID/);
  assert.throws(() => SheetDb.insert('RENT_PAYMENTS', { ...payment, payment_id: 'sneaky' }), /set automatically/);
  assert.equal(spreadsheet.getSheetByName('RENT_PAYMENTS').values.length, 2, 'only the first insert was stored');
});

test('insert assigns a stable ID and created_at and maps by the sheet header order', () => {
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, {
    marker: 'DEV',
    sheets: { ROOMMATES: [['welcome_sent_at', 'email', 'created_at', 'telegram_username', 'active', 'name', 'member_code', 'roommate_id', 'username', 'role', 'password_hash', 'must_change_password', 'session_version', 'failed_logins', 'locked_until', 'password_expires_at', 'avatar', 'telegram_chat_id', 'last_active_at']] },
  });
  const SheetDb = devProject([spreadsheet]).get('SheetDb');

  const stored = SheetDb.insert('ROOMMATES', { member_code: 'ALX-001', name: 'Alex', email: 'alex@example.com', active: true });
  assert.match(stored.roommate_id, /^[0-9a-f-]{36}$/);
  const row = spreadsheet.getSheetByName('ROOMMATES').values[1];
  assert.deepEqual([row[0], row[1], row[3], row[4], row[5], row[6], row[7]], ['', 'alex@example.com', '', true, 'Alex', 'ALX-001', stored.roommate_id]);
  assert.equal(Object.prototype.toString.call(row[2]), '[object Date]');

  assert.deepEqual(plain(SheetDb.list('ROOMMATES').map(({ created_at, ...rest }) => rest)), [
    { welcome_sent_at: '', email: 'alex@example.com', telegram_username: '', active: true, name: 'Alex', member_code: 'ALX-001', roommate_id: stored.roommate_id, username: '', role: '', password_hash: '', must_change_password: '', session_version: '', failed_logins: '', locked_until: '', password_expires_at: '', avatar: '', telegram_chat_id: '', last_active_at: '' },
  ]);
});

test('list maps every fixture sheet by header name, whatever the column order', () => {
  const sheets = Object.fromEntries(
    Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name, Object.keys(FIXTURES[name][0]).reverse())])
  );
  const SheetDb = devProject([new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets })]).get('SheetDb');
  for (const name of Object.keys(FIXTURES)) {
    assert.deepEqual(plain(SheetDb.list(name)), plain(fixtureRecords(name)), name);
  }
});

test('insert rejects invalid records before touching the spreadsheet', () => {
  const project = devProject([]);
  assert.throws(() => project.get('SheetDb').insert('ROOMMATES', { name: 'Alex', phone: '1' }), /unknown field phone/);
  assert.deepEqual(project.opened, []);
});

test('list skips blank rows and rejects sheets with schema problems', () => {
  const spreadsheet = setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV');
  spreadsheet.getSheetByName('ROTATION').values.push(['', '', '', ''], ['r1', 1, 'm1', '']);
  const SheetDb = devProject([spreadsheet]).get('SheetDb');
  assert.deepEqual(plain(SheetDb.list('ROTATION')), [{ rotation_id: 'r1', position: 1, roommate_id: 'm1', created_at: '' }]);

  spreadsheet.getSheetByName('SWAPS').values[0].push('notes');
  assert.throws(() => SheetDb.list('SWAPS'), /unknown column: notes/);
});

test('one execution opens and checks the spreadsheet once; insert reads the header row only, update reads the table once', () => {
  const spreadsheet = setUpSpreadsheet(DEV_SPREADSHEET_ID, 'DEV');
  const sheet = spreadsheet.getSheetByName('VACATIONS');
  const reads = [];
  const { getDataRange, getRange } = Object.getPrototypeOf(sheet);
  sheet.getDataRange = function () {
    reads.push('table');
    return getDataRange.call(this);
  };
  sheet.getRange = function (row, column, rows, columns) {
    const range = getRange.call(this, row, column, rows, columns);
    return { setValues: range.setValues, getValues: () => (reads.push(`rows ${row}-${row + rows - 1}`), range.getValues()) };
  };
  const project = devProject([spreadsheet]);
  const SheetDb = project.get('SheetDb');

  const stored = SheetDb.insert('VACATIONS', writableFixture('VACATIONS'));
  assert.deepEqual(reads, ['rows 1-1']);
  SheetDb.update('VACATIONS', stored.vacation_id, { cancelled_at: 'gone' });
  assert.deepEqual(reads, ['rows 1-1', 'table']);
  assert.equal(SheetDb.list('VACATIONS').find((v) => v.vacation_id === stored.vacation_id).cancelled_at, 'gone', 'later reads see the write');
  assert.deepEqual(project.opened, [DEV_SPREADSHEET_ID]);

  project.get('SheetDb').list('VACATIONS');
  assert.deepEqual(project.opened, [DEV_SPREADSHEET_ID, DEV_SPREADSHEET_ID], 'a new execution opens and checks again');

  // A failed check keeps nothing, so the next call in the same execution checks again.
  const fresh = devProject([spreadsheet]);
  const db = fresh.get('SheetDb');
  const timeZone = spreadsheet.timeZone;
  spreadsheet.timeZone = 'UTC';
  assert.throws(() => db.list('VACATIONS'), /time zone/);
  spreadsheet.timeZone = timeZone;
  db.list('VACATIONS');
  assert.deepEqual(fresh.opened, [DEV_SPREADSHEET_ID, DEV_SPREADSHEET_ID]);
});

test('update rejects a value that starts like a formula, before touching the spreadsheet', () => {
  const project = devProject([]);
  for (const lead of ['=', '+', '-', '@', '\t']) {
    assert.throws(() => project.get('SheetDb').update('VACATIONS', 'v1', { cancelled_at: lead + '1' }), /must not start with/, JSON.stringify(lead));
  }
  assert.deepEqual(project.opened, []);
});
