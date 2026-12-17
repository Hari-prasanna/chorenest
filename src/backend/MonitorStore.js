/**
 * Monitoring persistence (see Monitor.js): a separate spreadsheet per environment, set in the Script Property
 * MONITOR_SPREADSHEET_ID, with three sheets:
 *   EVENTS    faults, authentication events (sign-in, sign-out, failed sign-ins, lock-outs, password changes), admin
 *             actions, Telegram failures. At most MONITOR_MAX_EVENTS_PER_HOUR rows an hour, then one marker row.
 *   HOURLY    one row per hour and operation: calls, errors, faults, success rate, average and maximum duration.
 *   ACTIVITY  one row per hour and member: calls and the last time seen.
 * HOURLY and ACTIVITY are counted in CacheService (one JSON bucket per UTC hour, updated by every API call, polls
 * included, with no Sheet write) and written when the first call of a later hour finds the finished hours: a flush.
 *
 * Limits, by design (the numbers are approximate):
 *   - Two executions that update a bucket at the same moment can lose one count (the cache has no atomic update).
 *   - CacheService keeps a value for at most six hours and may evict it earlier. A finished hour is only written by a
 *     later call, so the counts of the last hour before a quiet spell longer than about six hours are lost.
 *   - A flush runs in the request that triggers it (a few hundred milliseconds, once an hour). It takes the user lock,
 *     so two flushes never run at once, and it writes only the rows HOURLY / ACTIVITY do not yet contain, so a lost
 *     cache entry, a retry or a flush that failed half way never duplicates or drops a row.
 *
 * A spreadsheet belongs to one environment: an empty one is claimed on first use (a marker is stored in it), and a
 * different environment's, the household database, or one with foreign sheets or changed headers is refused. Rows
 * older than 30 days are deleted. Only fixed codes, IDs and counts are stored, never tokens, content or request bodies.
 * Every failure here is swallowed after one warning per execution; it never interrupts or alters an operation.
 */
const MONITOR_PROPERTY = 'MONITOR_SPREADSHEET_ID';
const MONITOR_MARKER_KEY = 'chorenest_monitoring_environment';
const MONITOR_TABLES = {
  EVENTS: ['logged_at', 'environment', 'request_id', 'severity', 'event', 'operation', 'outcome', 'error_code', 'duration_ms', 'member_id', 'service', 'detail'],
  HOURLY: ['hour_start', 'hour', 'environment', 'operation', 'calls', 'errors', 'faults', 'success_rate', 'avg_ms', 'max_ms'],
  ACTIVITY: ['hour_start', 'hour', 'environment', 'member_id', 'calls', 'last_seen'],
};
const MONITOR_RETENTION_DAYS = 30;
const MONITOR_MAX_EVENTS_PER_HOUR = 120;
const MONITOR_CACHE_SECONDS = 6 * 60 * 60; // the longest CacheService keeps a value
const MONITOR_LOOKBACK_HOURS = 6; // finished hours a flush looks for: as long as a cached bucket can live
const MONITOR_FLUSH_RETRY_MS = 10 * 60 * 1000;
const MONITOR_MAX_OPERATIONS = 60;
const MONITOR_MAX_MEMBERS = 100;
const MONITOR_DUPLICATE_WINDOW = 1200; // rows at the end of a sheet that are checked for rows of an hour already written
const MONITOR_HOUR_MS = 60 * 60 * 1000;

function monitorConfigured_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(MONITOR_PROPERTY) || '').trim();
  } catch (error) {
    return '';
  }
}

/** The script cache, or null when it is unavailable. */
function monitorCache_() {
  try {
    return CacheService.getScriptCache() || null;
  } catch (error) {
    return null;
  }
}

/** The UTC hour of a time as a number, 2026011312 for 12:00-12:59 on 13 January 2026: no date parsing anywhere. */
function monitorHour_(ms) {
  const date = new Date(ms);
  return date.getUTCFullYear() * 1000000 + (date.getUTCMonth() + 1) * 10000 + date.getUTCDate() * 100 + date.getUTCHours();
}

/** One warning per execution when monitoring storage cannot be used (the reason is a fixed code). */
function monitorWarnOnce_(code) {
  try {
    if (monitorState_.warned) return;
    monitorState_.warned = true;
    const write = console.warn || console.log;
    write.call(console, { event: 'monitor_unavailable', request_id: monitorRequestId_(), error_code: code });
  } catch (error) {
    // nothing left to do
  }
}

function monitorFailureCode_(error) {
  return error && typeof error.code === 'string' && /^MONITOR_[A-Z_]{1,40}$/.test(error.code) ? error.code : 'MONITOR_WRITE_FAILED';
}

/** An Error with a fixed MONITOR_* code. These stay inside the monitor: they are never an API answer. */
function monitorProblem_(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// ---------- the spreadsheet ----------

/**
 * Opens the monitoring spreadsheet for this environment. Throws an error with a fixed MONITOR_* code when it must not
 * be used. An empty spreadsheet is claimed for this environment, with its three sheets. A caller that has already read
 * the environment passes it, so the Script Property is read once.
 */
function monitorOpen_(spreadsheetId, environment = getEnvironment_()) {
  if (!SPREADSHEET_ID_PATTERN.test(spreadsheetId)) throw monitorProblem_('MONITOR_CONFIG_INVALID', 'Invalid ' + MONITOR_PROPERTY + '.');
  if (spreadsheetId === String(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || '').trim()) {
    throw monitorProblem_('MONITOR_SAME_AS_DATABASE', MONITOR_PROPERTY + ' must not be the household spreadsheet.');
  }
  let spreadsheet;
  try {
    spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  } catch (error) {
    throw monitorProblem_('MONITOR_UNAVAILABLE', 'The monitoring spreadsheet cannot be opened.');
  }
  if (getEnvironmentMarker_(spreadsheet) !== null) throw monitorProblem_('MONITOR_IS_DATABASE', 'That spreadsheet is a household database.');
  const marker = spreadsheet.getDeveloperMetadata().filter(function (entry) {
    return entry.getKey() === MONITOR_MARKER_KEY;
  })[0];
  if (!marker) {
    // Only an empty spreadsheet (a new one holds one blank sheet) may be claimed. Whatever its sheets are called, one
    // with content in it belongs to someone else, and a sheet already named like ours would fail to be created.
    const used = spreadsheet.getSheets().some(function (sheet) {
      return sheet.getLastRow() > 0 || sheet.getLastColumn() > 0;
    });
    const foreign = Object.keys(MONITOR_TABLES).some(function (name) {
      return spreadsheet.getSheetByName(name) !== null;
    });
    if (used || foreign) throw monitorProblem_('MONITOR_NOT_EMPTY', 'The spreadsheet already has content and is not marked for this use.');
    Object.keys(MONITOR_TABLES).forEach(function (name) {
      monitorCreateTable_(spreadsheet, name);
    });
    spreadsheet.addDeveloperMetadata(MONITOR_MARKER_KEY, environment);
  } else if (marker.getValue() !== environment) {
    throw monitorProblem_('MONITOR_ENVIRONMENT_MISMATCH', 'The monitoring spreadsheet belongs to another environment.');
  }
  return spreadsheet;
}

function monitorCreateTable_(spreadsheet, name) {
  const sheet = spreadsheet.insertSheet(name);
  sheet.appendRow(MONITOR_TABLES[name]);
  sheet.setFrozenRows(1);
  return sheet;
}

/** One of the three sheets of an opened, verified monitoring spreadsheet: created if missing, refused if its header changed. */
function monitorTable_(spreadsheet, name) {
  const sheet = spreadsheet.getSheetByName(name);
  if (!sheet) return monitorCreateTable_(spreadsheet, name);
  const columns = MONITOR_TABLES[name];
  const header = sheet.getLastRow() === 0 ? [] : sheet.getRange(1, 1, 1, columns.length).getValues()[0];
  if (header.join('|') !== columns.join('|')) throw monitorProblem_('MONITOR_SCHEMA_INVALID', 'The ' + name + ' header was changed.');
  return sheet;
}

/** Appends rows below the last row with one write, instead of one appendRow call per row. */
function monitorAppend_(sheet, rows) {
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

/** Text that starts like a formula is stored as text. */
function monitorCell_(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
}

function monitorRow_(table, values) {
  return MONITOR_TABLES[table].map(function (column) {
    return monitorCell_(values[column]);
  });
}

/**
 * Deletes rows older than 30 days from the three sheets (their first column is a time and rows are in time order), at
 * most about once every six hours. The newest row of a sheet is always kept.
 */
function monitorTrim_(spreadsheet, now) {
  const cache = monitorCache_();
  if (cache) {
    if (cache.get('monitor-trimmed')) return;
    cache.put('monitor-trimmed', '1', MONITOR_CACHE_SECONDS);
  }
  const cutoff = now - MONITOR_RETENTION_DAYS * 24 * MONITOR_HOUR_MS;
  Object.keys(MONITOR_TABLES).forEach(function (name) {
    const sheet = spreadsheet.getSheetByName(name);
    const last = sheet ? sheet.getLastRow() : 0;
    if (last < 3) return;
    const times = sheet.getRange(2, 1, last - 1, 1).getValues();
    let expired = 0;
    while (expired < times.length - 1 && new Date(times[expired][0]).getTime() < cutoff) expired += 1;
    if (expired > 0) sheet.deleteRows(2, expired);
  });
}

// ---------- EVENTS ----------

/**
 * The hourly cap on EVENTS rows, kept in CacheService: 'yes' (write), 'marker' (write one row saying the cap was
 * reached) or 'no'. Concurrent executions can overshoot by a few rows; a missing cache never blocks a write.
 */
function monitorAdmit_(now) {
  const cache = monitorCache_();
  if (!cache) return 'yes';
  const key = 'monitor-events-' + monitorHour_(now);
  const written = parseInt(cache.get(key) || '0', 10) || 0;
  cache.put(key, String(written + 1), 2 * 60 * 60);
  if (written < MONITOR_MAX_EVENTS_PER_HOUR) return 'yes';
  return written === MONITOR_MAX_EVENTS_PER_HOUR ? 'marker' : 'no';
}

/** Appends one EVENTS row, within the hourly cap. Never throws. */
function monitorPersist_(record, spreadsheetId) {
  if (!spreadsheetId || monitorState_.writing) return; // not configured, or recording never records itself
  monitorState_.writing = true;
  try {
    const now = Date.now();
    const admission = monitorAdmit_(now);
    if (admission === 'no') return;
    const spreadsheet = monitorOpen_(spreadsheetId);
    const sheet = monitorTable_(spreadsheet, 'EVENTS');
    const values = admission === 'marker'
      ? { environment: record.environment, severity: 'warn', event: 'monitor_cap_reached', outcome: 'error', error_code: 'MONITOR_HOURLY_CAP', detail: 'More than ' + MONITOR_MAX_EVENTS_PER_HOUR + ' rows this hour: the rest are only in the log.' }
      : record;
    sheet.appendRow(monitorRow_('EVENTS', Object.assign({}, values, { logged_at: new Date(now) })));
    monitorTrim_(spreadsheet, now);
  } catch (error) {
    monitorWarnOnce_(monitorFailureCode_(error));
  } finally {
    monitorState_.writing = false;
  }
}

// ---------- HOURLY and ACTIVITY ----------

function monitorParse_(raw) {
  try {
    const bucket = JSON.parse(raw);
    return bucket && typeof bucket === 'object' && bucket.ops && bucket.m ? bucket : null;
  } catch (error) {
    return null;
  }
}

/**
 * Counts one finished API call in this hour's bucket. Cache only: no Sheet is opened unless a flush is due, which is
 * the first call of a new hour (or a retry ten minutes after a failed flush). Never throws.
 */
function monitorAggregate_(frame, record, now) {
  try {
    if (!frame.monitorId) return;
    const cache = monitorCache_();
    if (!cache) return;
    const key = 'monitor-bucket-' + monitorHour_(now);
    let bucket = monitorParse_(cache.get(key));
    if (!bucket) bucket = { ops: {}, m: {}, f: 1, a: 0 }; // f: finished hours still to write; a: not before this time
    const operation = record.operation;
    if (!bucket.ops[operation] && Object.keys(bucket.ops).length < MONITOR_MAX_OPERATIONS) bucket.ops[operation] = [0, 0, 0, 0, 0];
    const op = bucket.ops[operation];
    if (op) {
      op[0] += 1; // calls
      if (record.outcome !== 'ok') op[1] += 1; // errors, refusals included
      if (record.severity === 'error') op[2] += 1; // faults
      op[3] += record.duration_ms;
      op[4] = Math.max(op[4], record.duration_ms);
    }
    if (record.member_id) {
      if (!bucket.m[record.member_id] && Object.keys(bucket.m).length < MONITOR_MAX_MEMBERS) bucket.m[record.member_id] = [0, 0];
      const member = bucket.m[record.member_id];
      if (member) {
        member[0] += 1;
        member[1] = now;
      }
    }
    const due = bucket.f === 1 && now >= bucket.a;
    cache.put(key, JSON.stringify(bucket), MONITOR_CACHE_SECONDS);
    if (!due) return;
    bucket = monitorParse_(cache.get(key)) || bucket; // keep counts that arrived meanwhile
    if (monitorFlush_(frame.monitorId, now)) bucket.f = 0;
    else bucket.a = now + MONITOR_FLUSH_RETRY_MS;
    cache.put(key, JSON.stringify(bucket), MONITOR_CACHE_SECONDS);
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/**
 * The rows already in this sheet for any hour, as { hour: { key: true } } (columns B to D: the hour as a number, the
 * environment, and the operation or member). A flush that failed half way is finished later with only the rows that are
 * missing, so no row is ever written twice and none is skipped.
 */
function monitorWrittenKeys_(sheet) {
  const written = {};
  const last = sheet.getLastRow();
  if (last < 2) return written;
  const from = Math.max(2, last - MONITOR_DUPLICATE_WINDOW + 1);
  sheet.getRange(from, 2, last - from + 1, 3).getValues().forEach(function (row) {
    const hour = Number(row[0]);
    written[hour] = written[hour] || {};
    written[hour][String(row[2])] = true;
  });
  return written;
}

/**
 * Writes the finished hours found in the cache to HOURLY and ACTIVITY, oldest first, and drops them from the cache.
 * Returns true when nothing is left to retry (including when another execution is flushing), false after a failure.
 * Never throws.
 */
function monitorFlush_(spreadsheetId, now) {
  if (monitorState_.writing) return true;
  const cache = monitorCache_();
  if (!cache) return true;
  const finished = [];
  for (let back = MONITOR_LOOKBACK_HOURS; back >= 1; back--) {
    const at = now - back * MONITOR_HOUR_MS;
    const key = 'monitor-bucket-' + monitorHour_(at);
    if (cache.get(key)) finished.push({ key: key, hour: monitorHour_(at), start: new Date(Math.floor(at / MONITOR_HOUR_MS) * MONITOR_HOUR_MS) });
  }
  if (!finished.length) return true;
  monitorState_.writing = true;
  let lock = null;
  try {
    lock = LockService.getUserLock(); // not the script lock: household writes never wait for a flush
    if (!lock.tryLock(500)) return false;
    const environment = getEnvironment_();
    const spreadsheet = monitorOpen_(spreadsheetId, environment);
    const hourly = monitorTable_(spreadsheet, 'HOURLY');
    const activity = monitorTable_(spreadsheet, 'ACTIVITY');
    const hourlyDone = monitorWrittenKeys_(hourly);
    const activityDone = monitorWrittenKeys_(activity);
    const hourlyRows = [];
    const activityRows = [];
    const flushed = [];
    finished.forEach(function (item) {
      const bucket = monitorParse_(cache.get(item.key)); // read again: another execution may have flushed it meanwhile
      if (!bucket) return;
      const hourlyKnown = hourlyDone[item.hour] || {};
      const activityKnown = activityDone[item.hour] || {};
      Object.keys(bucket.ops).sort().forEach(function (operation) {
        if (hourlyKnown[operation]) return;
        const op = bucket.ops[operation];
        hourlyRows.push(monitorRow_('HOURLY', {
          hour_start: item.start, hour: item.hour, environment: environment, operation: operation, calls: op[0], errors: op[1], faults: op[2],
          success_rate: op[0] ? Math.round(((op[0] - op[1]) / op[0]) * 1000) / 1000 : '', avg_ms: op[0] ? Math.round(op[3] / op[0]) : '', max_ms: op[4],
        }));
      });
      Object.keys(bucket.m).sort().forEach(function (memberId) {
        if (activityKnown[memberId]) return;
        activityRows.push(monitorRow_('ACTIVITY', { hour_start: item.start, hour: item.hour, environment: environment, member_id: memberId, calls: bucket.m[memberId][0], last_seen: new Date(bucket.m[memberId][1]) }));
      });
      flushed.push(item.key);
    });
    // The cache entries go only after both writes, so a failure in between is finished by the next flush from the rows still missing.
    monitorAppend_(hourly, hourlyRows);
    monitorAppend_(activity, activityRows);
    flushed.forEach(function (key) {
      cache.remove(key);
    });
    monitorTrim_(spreadsheet, now);
    return true;
  } catch (error) {
    monitorWarnOnce_(monitorFailureCode_(error));
    return false;
  } finally {
    monitorState_.writing = false;
    try {
      if (lock) lock.releaseLock();
    } catch (error) {
      // the lock expires by itself
    }
  }
}
