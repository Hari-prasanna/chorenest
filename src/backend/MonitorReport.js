/**
 * Admin-only monitoring reads (browser APIs adminMonitoringSummary and adminHealthCheck, wrapped in Endpoints.js).
 * Everything here only reads: it never writes to a Sheet, never sends a message and never changes a setting.
 *
 * The summary keeps four things apart, so a reader can tell them from each other:
 *   - MISSING data:      hours without any recorded call. They may have been quiet or lost (see MonitorStore.js), and hours
 *                        before monitoring began are not counted at all (quality.tracking_since).
 *   - APPROXIMATE data:  HOURLY and ACTIVITY come from cache counters: always labelled approximate. EVENTS rows are exact
 *                        (capped at 120 an hour; quality.events_capped says when the cap was reached).
 *   - CONFIGURATION:     health checks of kind "configuration" look at Script Properties and triggers only.
 *   - SERVICE HEALTH:    checks of kind "service" make a small read-only call (Sheets, Drive, Telegram getMe, the cache);
 *                        checks of kind "monitoring" look at the monitoring pipeline itself.
 * Nothing returned contains an ID of a Sheet or folder, a token, a secret or message content.
 */
const MONITOR_RANGES = { '24h': 24, '7d': 7 * 24, '30d': 30 * 24 };
const MONITOR_EVENT_SCAN_ROWS = 600;
const MONITOR_EVENT_LIMIT = 50;
const MONITOR_DAY_MS = 24 * 60 * 60 * 1000;
const MONITOR_OPERATION_PATTERN = /^[A-Za-z0-9]{1,40}$/;
const MONITOR_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function monitorInvalid_() {
  return appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
}

/** A "YYYY-MM-DD" (UTC day) as milliseconds, or INVALID_REQUEST. */
function monitorDayMs_(text) {
  const parts = typeof text === 'string' ? MONITOR_DAY_PATTERN.exec(text) : null;
  if (!parts) throw monitorInvalid_();
  const ms = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== text) throw monitorInvalid_();
  return ms;
}

/**
 * The whole UTC hours a summary covers: { from, to } in ms, `to` exclusive. Either a preset (the last 24 hours, 7 or 30
 * days, ending with the current hour) or optional UTC dates from / to (inclusive). Never earlier than the retention.
 */
function monitorWindow_(request, now) {
  const hour = MONITOR_HOUR_MS;
  const thisHour = Math.floor(now / hour) * hour;
  const earliest = thisHour + hour - MONITOR_RETENTION_DAYS * MONITOR_DAY_MS; // at most the 30 days that are kept
  let from;
  let to = thisHour + hour;
  if (request.from !== undefined || request.to !== undefined) {
    from = request.from === undefined ? earliest : monitorDayMs_(request.from);
    if (request.to !== undefined) to = Math.min(to, monitorDayMs_(request.to) + MONITOR_DAY_MS);
  } else {
    const range = request.range === undefined ? '24h' : request.range;
    if (typeof range !== 'string' || !Object.prototype.hasOwnProperty.call(MONITOR_RANGES, range)) throw monitorInvalid_();
    from = to - MONITOR_RANGES[range] * hour;
  }
  from = Math.max(Math.floor(from / hour) * hour, earliest);
  if (to <= from) throw monitorInvalid_();
  return { from: from, to: to };
}

function monitorTime_(value) {
  const ms = new Date(value).getTime();
  return isNaN(ms) ? null : ms;
}

/** Sums rows into per-operation figures and totals. `ms` is the summed duration (average times calls). */
function monitorFigures_(ops) {
  const view = function (name, entry) {
    return {
      operation: name,
      calls: entry.calls,
      errors: entry.errors,
      faults: entry.faults,
      success_rate: entry.calls ? Math.round(((entry.calls - entry.errors) / entry.calls) * 1000) / 1000 : null,
      avg_ms: entry.calls ? Math.round(entry.ms / entry.calls) : null,
      max_ms: entry.calls ? entry.max : null,
    };
  };
  const total = { calls: 0, errors: 0, faults: 0, ms: 0, max: 0 };
  const list = Object.keys(ops).map(function (name) {
    const entry = ops[name];
    total.calls += entry.calls;
    total.errors += entry.errors;
    total.faults += entry.faults;
    total.ms += entry.ms;
    total.max = Math.max(total.max, entry.max);
    return view(name, entry);
  }).sort(function (a, b) {
    return b.calls - a.calls || (a.operation < b.operation ? -1 : 1);
  });
  const totals = view('', total);
  delete totals.operation;
  return { operations: list, totals: totals };
}

/** The sheet's data rows (below the header) as arrays of `columns` cells; `last` rows from the end at most. */
function monitorTail_(sheet, columns, limit) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const from = limit ? Math.max(2, last - limit + 1) : 2;
  return sheet.getRange(from, 1, last - from + 1, columns).getValues();
}

function monitorEmptySummary_(base, state, code) {
  return Object.assign(base, {
    monitoring: { state: state, code: code || '' },
    totals: { calls: 0, errors: 0, faults: 0, success_rate: null, avg_ms: null, max_ms: null },
    operations: [],
    members: [],
    events: [],
  });
}

/**
 * The summary for one window and an optional operation. Never throws for a monitoring problem: it answers with the
 * state ("not_configured" or "unavailable" and a fixed code) and no figures.
 */
function monitorSummary_(request, roommates, now) {
  const window = monitorWindow_(request, now);
  const operation = request.operation;
  if (operation !== undefined && (typeof operation !== 'string' || !MONITOR_OPERATION_PATTERN.test(operation))) throw monitorInvalid_();
  const base = {
    ok: true,
    generated_at: new Date(now).toISOString(),
    environment: monitorEnvironment_(),
    window: { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() },
    filter: { operation: operation === undefined ? '' : operation },
    operations_available: [],
    quality: { metrics: 'approximate', events: 'exact', retention_days: MONITOR_RETENTION_DAYS },
  };
  const spreadsheetId = monitorConfigured_();
  if (!spreadsheetId) return monitorEmptySummary_(base, 'not_configured');

  let spreadsheet;
  let hourlyRows;
  let activityRows;
  let eventRows;
  try {
    spreadsheet = monitorOpen_(spreadsheetId);
    hourlyRows = monitorTail_(monitorTable_(spreadsheet, 'HOURLY'), MONITOR_TABLES.HOURLY.length, 0);
    activityRows = monitorTail_(monitorTable_(spreadsheet, 'ACTIVITY'), MONITOR_TABLES.ACTIVITY.length, 0);
    eventRows = monitorTail_(monitorTable_(spreadsheet, 'EVENTS'), MONITOR_TABLES.EVENTS.length, MONITOR_EVENT_SCAN_ROWS);
  } catch (error) {
    return monitorEmptySummary_(base, 'unavailable', monitorFailureCode_(error));
  }

  const names = {};
  roommates.forEach(function (roommate) {
    names[roommate.roommate_id] = String(roommate.name);
  });
  const inWindow = function (ms) {
    return ms !== null && ms >= window.from && ms < window.to;
  };

  // HOURLY: written rows first, then what the cache still holds for hours (or operations) not written yet.
  const ops = {};
  const available = {}; // every operation seen in the window, so the filter can still offer the others
  const hoursWithData = {};
  const written = {};
  let trackingSince = null;
  hourlyRows.forEach(function (row) {
    const start = monitorTime_(row[0]);
    if (start === null) return;
    trackingSince = trackingSince === null ? start : Math.min(trackingSince, start);
    written[Number(row[1]) + '|' + row[3]] = true;
    if (!inWindow(start)) return;
    hoursWithData[Number(row[1])] = true;
    available[row[3]] = true;
    if (operation !== undefined && row[3] !== operation) return;
    const entry = ops[row[3]] || (ops[row[3]] = { calls: 0, errors: 0, faults: 0, ms: 0, max: 0 });
    entry.calls += Number(row[4]) || 0;
    entry.errors += Number(row[5]) || 0;
    entry.faults += Number(row[6]) || 0;
    entry.ms += (Number(row[8]) || 0) * (Number(row[4]) || 0);
    entry.max = Math.max(entry.max, Number(row[9]) || 0);
  });
  const members = {};
  const writtenMembers = {};
  activityRows.forEach(function (row) {
    const start = monitorTime_(row[0]);
    if (start === null) return;
    writtenMembers[Number(row[1]) + '|' + row[3]] = true;
    if (!inWindow(start)) return;
    const entry = members[row[3]] || (members[row[3]] = { calls: 0, lastSeen: 0, hours: 0 });
    entry.calls += Number(row[4]) || 0;
    entry.hours += 1;
    entry.lastSeen = Math.max(entry.lastSeen, monitorTime_(row[5]) || 0);
  });

  const unwrittenHours = {};
  const cache = monitorCache_();
  if (cache) {
    for (let back = 0; back <= MONITOR_LOOKBACK_HOURS; back++) {
      const at = now - back * MONITOR_HOUR_MS;
      const hour = monitorHour_(at);
      const start = Math.floor(at / MONITOR_HOUR_MS) * MONITOR_HOUR_MS;
      let bucket = null;
      try {
        bucket = monitorParse_(cache.get('monitor-bucket-' + hour));
      } catch (error) {
        bucket = null;
      }
      if (!bucket || !inWindow(start)) continue;
      trackingSince = trackingSince === null ? start : Math.min(trackingSince, start);
      hoursWithData[hour] = true;
      Object.keys(bucket.ops).forEach(function (name) {
        available[name] = true;
        if (written[hour + '|' + name] || (operation !== undefined && name !== operation)) return;
        const cached = bucket.ops[name];
        const entry = ops[name] || (ops[name] = { calls: 0, errors: 0, faults: 0, ms: 0, max: 0 });
        entry.calls += cached[0];
        entry.errors += cached[1];
        entry.faults += cached[2];
        entry.ms += cached[3];
        entry.max = Math.max(entry.max, cached[4]);
        if (back > 0) unwrittenHours[hour] = true;
      });
      Object.keys(bucket.m).forEach(function (memberId) {
        if (writtenMembers[hour + '|' + memberId]) return;
        const entry = members[memberId] || (members[memberId] = { calls: 0, lastSeen: 0, hours: 0 });
        entry.calls += bucket.m[memberId][0];
        entry.hours += 1;
        entry.lastSeen = Math.max(entry.lastSeen, bucket.m[memberId][1]);
      });
    }
  }

  const events = [];
  let capped = false;
  eventRows.forEach(function (row) {
    const at = monitorTime_(row[0]);
    if (!inWindow(at)) return;
    if (row[4] === 'monitor_cap_reached') capped = true;
    if (operation !== undefined && row[5] !== operation) return;
    events.push({
      logged_at: new Date(at).toISOString(), request_id: String(row[2]), severity: String(row[3]), event: String(row[4]),
      operation: String(row[5]), outcome: String(row[6]), error_code: String(row[7]), member_id: String(row[9]),
      member_name: Object.prototype.hasOwnProperty.call(names, row[9]) ? names[row[9]] : '', service: String(row[10]), detail: String(row[11]),
    });
  });
  events.reverse();

  const figures = monitorFigures_(ops);
  const startHour = trackingSince === null ? window.to : Math.max(window.from, Math.floor(trackingSince / MONITOR_HOUR_MS) * MONITOR_HOUR_MS);
  const expected = Math.max(0, Math.round((window.to - startHour) / MONITOR_HOUR_MS));
  const withData = Math.min(expected, Object.keys(hoursWithData).length);
  return Object.assign(base, {
    monitoring: { state: 'ready', code: '' },
    operations_available: Object.keys(available).sort(),
    quality: {
      metrics: 'approximate',
      events: 'exact',
      events_capped: capped,
      retention_days: MONITOR_RETENTION_DAYS,
      tracking_since: trackingSince === null ? null : new Date(trackingSince).toISOString(),
      hours_expected: expected,
      hours_with_data: withData,
      hours_without_data: expected - withData,
      unwritten_hours: Object.keys(unwrittenHours).length,
      current_hour_partial: window.to > Math.floor(now / MONITOR_HOUR_MS) * MONITOR_HOUR_MS,
      cache: cache ? 'available' : 'unavailable',
    },
    totals: figures.totals,
    operations: figures.operations,
    members: Object.keys(members).map(function (memberId) {
      const entry = members[memberId];
      return {
        roommate_id: memberId, name: Object.prototype.hasOwnProperty.call(names, memberId) ? names[memberId] : '', calls: entry.calls,
        active_hours: entry.hours, last_seen: entry.lastSeen ? new Date(entry.lastSeen).toISOString() : null,
      };
    }).sort(function (a, b) {
      return b.calls - a.calls || (a.roommate_id < b.roommate_id ? -1 : 1);
    }),
    events: events.slice(0, MONITOR_EVENT_LIMIT),
  });
}

// ---------- health checks ----------

/** Runs one check. `work` returns { status, detail } or throws; a failure is reported as a fixed code, never a message. */
function monitorCheck_(checks, id, label, kind, work) {
  const started = Date.now();
  let result;
  try {
    result = work();
  } catch (error) {
    result = { status: 'fail', detail: 'The check could not be completed.', code: monitorServiceCode_(error) };
  }
  checks.push({ id: id, label: label, kind: kind, status: result.status, detail: result.detail, code: result.code || '', ms: Date.now() - started });
}

const HEALTH_OK = function (detail) {
  return { status: 'ok', detail: detail };
};

function monitorProperty_(key) {
  return String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
}

/**
 * The health checks: "configuration" (properties and triggers, no outside call), "service" (a small read-only call to
 * Sheets, Drive, Telegram and the cache) and "monitoring" (the monitoring spreadsheet and its counters). Statuses:
 * ok, warn, fail, skipped (not applicable here). Nothing is written, sent or changed.
 */
function monitorHealth_(now) {
  const checks = [];
  const properties = PropertiesService.getScriptProperties();
  let environment = 'UNKNOWN';

  monitorCheck_(checks, 'environment', 'Environment', 'configuration', function () {
    environment = getEnvironment_();
    return HEALTH_OK('This is ' + environment + '.');
  });
  monitorCheck_(checks, 'secrets', 'Sign-in secrets', 'configuration', function () {
    getAuthSecrets_();
    return HEALTH_OK('Both secrets are set and different.');
  });
  monitorCheck_(checks, 'database_id', 'Household Sheet ID', 'configuration', function () {
    return SPREADSHEET_ID_PATTERN.test(monitorProperty_('SPREADSHEET_ID')) ? HEALTH_OK('A Sheet ID is set.') : { status: 'fail', detail: 'SPREADSHEET_ID is missing or malformed.' };
  });
  monitorCheck_(checks, 'photo_folder_id', 'Photo folder setting', 'configuration', function () {
    return DRIVE_ID_PATTERN.test(monitorProperty_('PHOTO_FOLDER_ID')) ? HEALTH_OK('A photo folder is set.') : { status: 'warn', detail: 'PHOTO_FOLDER_ID is not set: photos are off.' };
  });
  monitorCheck_(checks, 'telegram_config', 'Telegram settings', 'configuration', function () {
    const config = readTelegramConfig_();
    if (config.missing.length) return { status: 'warn', detail: 'Missing or malformed: ' + config.missing.join(', ') + '.' };
    if (environment === 'PROD' && config.dryRun) return { status: 'warn', detail: 'Complete, but PROD is set to dry run: nothing is sent.' };
    return HEALTH_OK(config.dryRun ? 'Complete. Dry run: nothing is sent.' : 'Complete. Reminders are sent.');
  });
  monitorCheck_(checks, 'reminder_trigger', 'Friday reminder trigger', 'configuration', function () {
    const count = reminderTriggers_().length;
    if (count === 1) return HEALTH_OK('One trigger is installed.');
    return { status: 'warn', detail: count === 0 ? 'No reminder trigger is installed.' : count + ' reminder triggers are installed: duplicates send twice.' };
  });
  monitorCheck_(checks, 'maintenance_window', 'Maintenance window', 'configuration', function () {
    return monitorProperty_('MAINTENANCE_UNTIL') ? { status: 'warn', detail: 'MAINTENANCE_UNTIL is set: delete it when maintenance is done.' } : HEALTH_OK('Closed.');
  });
  monitorCheck_(checks, 'monitor_id', 'Monitoring Sheet setting', 'configuration', function () {
    const id = monitorConfigured_();
    if (!id) return { status: 'warn', detail: 'MONITOR_SPREADSHEET_ID is not set: only the log is kept.' };
    return SPREADSHEET_ID_PATTERN.test(id) ? HEALTH_OK('A monitoring Sheet is set.') : { status: 'fail', detail: 'MONITOR_SPREADSHEET_ID is malformed.' };
  });

  monitorCheck_(checks, 'sheets', 'Household Sheet', 'service', function () {
    const database = openDatabase_();
    const names = Object.keys(SCHEMAS);
    names.forEach(function (name) {
      readTable_(database, name);
    });
    return HEALTH_OK(names.length + ' sheets are readable and have the expected columns.');
  });
  monitorCheck_(checks, 'drive', 'Photo folder in Drive', 'service', function () {
    if (!DRIVE_ID_PATTERN.test(monitorProperty_('PHOTO_FOLDER_ID'))) return { status: 'skipped', detail: 'No photo folder is set.' };
    photoFolder_();
    return HEALTH_OK('The folder is reachable and private.');
  });
  monitorCheck_(checks, 'telegram', 'Telegram bot', 'service', function () {
    const config = readTelegramConfig_();
    if (config.missing.length) return { status: 'skipped', detail: 'Telegram is not fully set up.' };
    let response;
    try {
      response = UrlFetchApp.fetch(TELEGRAM_API + config.token + '/getMe', { method: 'get', muteHttpExceptions: true });
    } catch (error) {
      return { status: 'fail', detail: 'Telegram could not be reached.', code: 'TELEGRAM_UNREACHABLE' };
    }
    const status = response.getResponseCode();
    if (status !== 200) return { status: 'fail', detail: 'Telegram refused the bot token.', code: 'TELEGRAM_HTTP_' + status };
    const botName = monitorProperty_('TELEGRAM_BOT_USERNAME').replace(/^@/, '');
    if (!botName) return HEALTH_OK('Telegram accepts the bot token. Nothing was sent.');
    // Connecting reads the bot's updates: the link must name this bot, and a webhook would make Telegram refuse the read.
    let me = '';
    let hooked = null;
    try {
      me = String(JSON.parse(response.getContentText()).result.username || '');
      hooked = Boolean(JSON.parse(UrlFetchApp.fetch(TELEGRAM_API + config.token + '/getWebhookInfo', { method: 'get', muteHttpExceptions: true }).getContentText()).result.url);
    } catch (error) {
      return { status: 'warn', detail: 'Telegram answered, but the bot name or webhook could not be read.' };
    }
    if (me.toLowerCase() !== botName.toLowerCase()) return { status: 'fail', detail: 'TELEGRAM_BOT_USERNAME is not the name of the bot that owns the token: connection links open the wrong bot.', code: 'TELEGRAM_BOT_MISMATCH' };
    if (hooked) return { status: 'fail', detail: 'This bot has a webhook, so connecting cannot read Start messages. Use a bot without one.', code: 'TELEGRAM_WEBHOOK_SET' };
    return HEALTH_OK('Telegram accepts the bot token, the bot name matches and no webhook is set. Nothing was sent.');
  });
  monitorCheck_(checks, 'cache', 'Script cache', 'service', function () {
    const cache = monitorCache_();
    if (!cache) return { status: 'fail', detail: 'CacheService is unavailable: hourly counts are not kept.' };
    cache.put('monitor-health-probe', '1', 60);
    const read = cache.get('monitor-health-probe') === '1';
    cache.remove('monitor-health-probe');
    return read ? HEALTH_OK('The cache stores and returns values.') : { status: 'warn', detail: 'The cache did not return a value just stored.' };
  });

  const id = monitorConfigured_();
  let spreadsheet = null;
  monitorCheck_(checks, 'monitor_sheet', 'Monitoring Sheet', 'monitoring', function () {
    if (!id) return { status: 'skipped', detail: 'Not configured.' };
    spreadsheet = monitorOpen_(id);
    Object.keys(MONITOR_TABLES).forEach(function (name) {
      monitorTable_(spreadsheet, name);
    });
    return HEALTH_OK('Reachable, marked for ' + environment + ', headers as expected.');
  });
  monitorCheck_(checks, 'monitor_data', 'Hourly data', 'monitoring', function () {
    if (!spreadsheet) return { status: 'skipped', detail: 'The monitoring Sheet is not available.' };
    const rows = monitorTail_(spreadsheet.getSheetByName('HOURLY'), 1, 0);
    if (!rows.length) return { status: 'warn', detail: 'No hourly data has been written yet.' };
    const oldest = monitorTime_(rows[0][0]);
    const newest = monitorTime_(rows[rows.length - 1][0]);
    if (oldest !== null && now - oldest > (MONITOR_RETENTION_DAYS + 1) * MONITOR_DAY_MS) return { status: 'warn', detail: 'Rows older than 30 days are still present.' };
    return HEALTH_OK('Data from ' + (oldest === null ? '?' : new Date(oldest).toISOString().slice(0, 10)) + ' to ' + (newest === null ? '?' : new Date(newest).toISOString().slice(0, 10)) + '.');
  });
  monitorCheck_(checks, 'monitor_flush', 'Hourly counters', 'monitoring', function () {
    if (!id) return { status: 'skipped', detail: 'Not configured.' };
    const cache = monitorCache_();
    if (!cache) return { status: 'skipped', detail: 'The cache is unavailable.' };
    const current = monitorParse_(cache.get('monitor-bucket-' + monitorHour_(now)));
    let finished = 0;
    for (let back = 1; back <= MONITOR_LOOKBACK_HOURS; back++) {
      if (cache.get('monitor-bucket-' + monitorHour_(now - back * MONITOR_HOUR_MS))) finished += 1;
    }
    if (current && current.f === 1 && current.a > 0) return { status: 'warn', detail: 'A write of finished hours failed and is being retried.' };
    if (finished > 0) return { status: 'warn', detail: finished + ' finished hour(s) are not written yet.' };
    return HEALTH_OK(current ? 'Counting this hour; nothing is waiting to be written.' : 'Nothing is being counted yet.');
  });

  const rank = { fail: 3, warn: 2, ok: 1, skipped: 0 };
  const worst = function (list) {
    return list.reduce(function (status, check) {
      return rank[check.status] > rank[status] ? check.status : status;
    }, 'skipped');
  };
  const summary = {};
  ['configuration', 'service', 'monitoring'].forEach(function (kind) {
    summary[kind] = worst(checks.filter(function (check) {
      return check.kind === kind;
    }));
  });
  return { ok: true, generated_at: new Date(now).toISOString(), environment: environment, checks: checks, summary: summary, overall: worst(checks) };
}

// ---------- browser API implementations (wrapped in Endpoints.js) ----------

/** Browser API: { token, range?, from?, to?, operation? } -> the summary above. ADMIN only; read-only. */
function adminMonitoringSummary_(request) {
  return adminCall_(request, { range: 'optional', from: 'optional', to: 'optional', operation: 'optional' }, function () {
    const roommates = SheetDb.list('ROOMMATES');
    requireAdmin_(request, roommates);
    return monitorSummary_(request, roommates, Date.now());
  });
}

/** Browser API: { token } -> { ok, checks, summary, overall }. ADMIN only; read-only, sends and changes nothing. */
function adminHealthCheck_(request) {
  return adminCall_(request, {}, function () {
    requireAdmin_(request, SheetDb.list('ROOMMATES'));
    return monitorHealth_(Date.now());
  });
}
