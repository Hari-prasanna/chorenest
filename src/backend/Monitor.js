/**
 * Backend observability: structured logging and request IDs. Everything here is private (trailing "_"), nothing is
 * browser-callable, and nothing here can change what an API returns or throws.
 *
 *  - Every browser-callable function runs through observe_ (Endpoints.js). It writes ONE structured record to the
 *    native Apps Script log (console.info / warn / error with an object, so Cloud Logging stores it as a jsonPayload):
 *    request ID, operation, outcome, error code, duration, the signed-in member's ID and, per service, how many
 *    calls, how many failed and how long they took (sheets, drive, telegram).
 *  - MonitorStore.js adds persistence in a separate monitoring spreadsheet (MONITOR_SPREADSHEET_ID): EVENTS (faults,
 *    authentication events, admin actions), and HOURLY / ACTIVITY (approximate per-hour API and user statistics,
 *    counted in CacheService and written once per hour).
 *  - The request ID is also on the "API error" line, so a failure can be followed from the browser's report to the
 *    log.
 *  - Never recorded: tokens, passwords, hashes, secrets, message or photo content, request bodies, e-mail addresses.
 *    Only fixed codes, IDs and a short sanitized description of the failure (monitorText_); raw errors are never logged.
 *  - A failure in here is swallowed: it never interrupts or alters an operation.
 */
const MONITOR_DETAIL_LIMIT = 200;
const MONITOR_STACK_LIMIT = 600;

// Refusals that are the caller's doing (not a fault of the server); everything else that fails is a fault.
const MONITOR_CLIENT_CODES = [
  'UNAUTHENTICATED', 'PASSWORD_CHANGE_REQUIRED', 'FORBIDDEN', 'LOGIN_FAILED', 'PASSWORD_WEAK', 'PASSWORD_REUSED',
  'TEMP_PASSWORD_EXPIRED', 'PASSWORD_CHANGE_FAILED', 'INVALID_REQUEST', 'BUSY', 'NOT_A_TRIGGER',
  'RESET_CODE_INVALID', 'RESET_RATE_LIMITED', 'RESET_UNAVAILABLE', 'INVITATION_INVALID', 'REGISTRATION_RATE_LIMITED',
];
// Public codes that mean the server, its configuration or a Google service failed. Unknown codes (an unexpected
// exception, TELEGRAM_*, REMINDER_*) count as faults too; the other public codes are refusals of a request.
const MONITOR_FAULT_CODES = [
  'CONFIG_INVALID', 'SPREADSHEET_UNAVAILABLE', 'DATABASE_NOT_SET_UP', 'DATABASE_ENVIRONMENT_MISMATCH', 'TIMEZONE_MISMATCH',
  'SCHEMA_INVALID', 'WRITE_FAILED', 'ROTATION_DATA_INVALID', 'PHOTO_NOT_CONFIGURED', 'PHOTO_UPLOAD_FAILED',
  'PHOTO_STORAGE_FAILED', 'INTERNAL_ERROR', 'ONBOARDING_INCOMPLETE',
];
// What an event may carry, and what each field must look like (codes and IDs are checked, never redacted).
const MONITOR_CODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MONITOR_EVENT_FIELDS = { outcome: MONITOR_CODE_PATTERN, error_code: MONITOR_CODE_PATTERN, member_id: MONITOR_CODE_PATTERN, service: MONITOR_CODE_PATTERN };

// One execution is one isolate, so this is per request. `current` is the API call in progress.
const monitorState_ = { current: null, writing: false, warned: false };

// Faults are always stored. Refusals only when someone may be probing, and the important operations (sign-in and
// sign-out, password changes, admin actions, the reminder) whatever their outcome, apart from a malformed request.
const MONITOR_SECURITY_CODES = ['LOGIN_FAILED', 'PASSWORD_CHANGE_FAILED', 'FORBIDDEN', 'RESET_CODE_INVALID', 'RESET_RATE_LIMITED', 'INVITATION_INVALID', 'REGISTRATION_RATE_LIMITED'];
const MONITOR_IMPORTANT_OPERATIONS = [
  'signIn', 'signOut', 'changePassword', 'registerWithInvitation', 'runFridayReminder', 'runRentReminder', 'adminAddRoommate', 'adminProvisionAccount', 'adminCreateInvitation',
  'adminResetSignIn', 'adminDisableSignIn', 'adminEndSessions', 'adminChangeRole', 'adminSetFeedbackStatus',
];

// ---------- the request frame ----------

/** Opens the frame for one API call. Never throws; returns null if it could not (then nothing is recorded). */
function monitorStart_(operation) {
  try {
    let environment = 'UNKNOWN';
    try {
      environment = getEnvironment_();
    } catch (error) {
      environment = 'UNKNOWN'; // a broken ENVIRONMENT is reported by the API itself
    }
    const frame = {
      requestId: Utilities.getUuid().replace(/-/g, '').slice(0, 12),
      operation: operation,
      environment: environment,
      startedAt: Date.now(),
      monitorId: monitorConfigured_(),
      memberId: null,
      services: {},
      errorCode: null,
      quiet: false,
      detail: '',
      stack: '',
      previous: monitorState_.current,
    };
    monitorState_.current = frame;
    return frame;
  } catch (error) {
    return null;
  }
}

/** Marks the current request as one that must leave nothing in the monitoring spreadsheet, whatever its outcome (a dry run). */
function monitorQuiet_() {
  try {
    if (monitorState_.current) monitorState_.current.quiet = true;
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/** The current request's ID, for log lines that should be findable next to the API record. Never throws. */
function monitorRequestId_() {
  try {
    return monitorState_.current ? monitorState_.current.requestId : '';
  } catch (error) {
    return '';
  }
}

/** The current request's ID when `code` is a server fault (not a refusal), else ''. Never throws. */
function monitorFaultReference_(code) {
  try {
    return monitorIsFault_(code) ? monitorRequestId_() : '';
  } catch (error) {
    return '';
  }
}

/** Remembers who is acting (a roommate ID taken from the verified session, never from the request). Never throws. */
function monitorMember_(roommateId) {
  try {
    if (monitorState_.current && typeof roommateId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(roommateId)) monitorState_.current.memberId = roommateId;
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/** Adds a short, redacted explanation to the current record. Never throws. */
function monitorDetail_(text) {
  try {
    if (monitorState_.current) monitorState_.current.detail = monitorText_(text, MONITOR_DETAIL_LIMIT);
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/** Notes the failure that apiError_ is about to turn into a public answer (the code is already decided). Never throws. */
function monitorError_(error, code, known) {
  try {
    const frame = monitorState_.current;
    if (!frame) return;
    frame.errorCode = code;
    frame.detail = monitorText_(error && error.message, MONITOR_DETAIL_LIMIT);
    // A stack names functions and lines, never values: kept for faults only.
    if (!known) frame.stack = monitorText_(error && error.stack, MONITOR_STACK_LIMIT);
  } catch (failure) {
    // monitoring must not interrupt the call
  }
}

/** Marks the current call as failed with a fixed code when the API itself returns no error object (the page). Never throws. */
function monitorFail_(code, error) {
  try {
    if (!monitorState_.current) return;
    monitorState_.current.errorCode = String(code).slice(0, 60);
    monitorState_.current.detail = monitorText_(error && error.message, MONITOR_DETAIL_LIMIT);
  } catch (failure) {
    // monitoring must not interrupt the call
  }
}

/**
 * Runs an API handler and records how it went. The handler's return value is returned unchanged and its exceptions
 * propagate unchanged; recording can neither fail nor delay them beyond the (capped) Sheet write for faults.
 */
function observe_(operation, handler, request) {
  const frame = monitorStart_(operation);
  let result;
  try {
    result = handler(request);
  } catch (error) {
    monitorFinish_(frame, undefined, error);
    throw error;
  }
  monitorFinish_(frame, result, null);
  return result;
}

/** The error code of an API answer: { ok: false, error: { code } } (household APIs) or { ok: false, error: 'CODE' } (reminder). */
function monitorCodeOf_(result) {
  if (!result || typeof result !== 'object' || result.ok !== false) return null;
  const error = result.error;
  const code = typeof error === 'string' ? error : error && typeof error === 'object' ? error.code : '';
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(code) ? code : 'UNKNOWN_ERROR';
}

function monitorFinish_(frame, result, thrown) {
  try {
    if (!frame) return;
    monitorState_.current = frame.previous;
    const code = thrown ? 'UNHANDLED_EXCEPTION' : monitorCodeOf_(result) || frame.errorCode;
    if (thrown) {
      frame.detail = monitorText_(thrown && thrown.message, MONITOR_DETAIL_LIMIT);
      frame.stack = monitorText_(thrown && thrown.stack, MONITOR_STACK_LIMIT);
    }
    if (!frame.memberId && result && result.viewer && typeof result.viewer.roommate_id === 'string') {
      frame.memberId = /^[A-Za-z0-9-]{1,64}$/.test(result.viewer.roommate_id) ? result.viewer.roommate_id : null;
    }
    const record = {
      event: 'api',
      request_id: frame.requestId,
      environment: frame.environment,
      operation: frame.operation,
      outcome: code ? 'error' : 'ok',
      severity: !code ? 'info' : monitorIsFault_(code) ? 'error' : 'warn',
      error_code: code || '',
      duration_ms: Date.now() - frame.startedAt,
      member_id: frame.memberId || '',
      services: frame.services,
      detail: frame.detail,
    };
    const failedServices = Object.keys(frame.services).filter(function (name) {
      return frame.services[name].errors > 0;
    });
    record.service = failedServices.join(',');
    monitorLog_(record, frame.stack);
    // A quiet call (a reminder dry run) leaves no count and no row, even when it fails; the log line above stays.
    const quiet = frame.quiet === true;
    if (!quiet) monitorAggregate_(frame, record, Date.now()); // counts every call, polls included, in the cache only
    if (!quiet && monitorShouldPersist_(record)) monitorPersist_(record, frame.monitorId);
  } catch (error) {
    monitorState_.current = frame ? frame.previous : null; // never leave a stale frame behind
  }
}

function monitorIsFault_(code) {
  if (MONITOR_CLIENT_CODES.indexOf(code) !== -1) return false;
  if (!Object.prototype.hasOwnProperty.call(PUBLIC_ERROR_MESSAGES, code)) return true;
  return MONITOR_FAULT_CODES.indexOf(code) !== -1;
}

/** Faults, probing, and what the household may need to audit; never a plain success or a user's mistake. */
function monitorShouldPersist_(record) {
  if (record.outcome === 'ok') return MONITOR_IMPORTANT_OPERATIONS.indexOf(record.operation) !== -1;
  if (record.severity === 'error' || MONITOR_SECURITY_CODES.indexOf(record.error_code) !== -1) return true;
  return MONITOR_IMPORTANT_OPERATIONS.indexOf(record.operation) !== -1 && ['UNAUTHENTICATED', 'INVALID_REQUEST', 'NOT_A_TRIGGER'].indexOf(record.error_code) === -1;
}

// ---------- important events ----------

/**
 * Records an operational event with fixed fields only (outcome, error_code, member_id, service, detail): written to the
 * log and kept in the monitoring spreadsheet. Never throws.
 */
function monitorEvent_(name, fields) {
  try {
    const frame = monitorState_.current;
    const record = {
      event: String(name).slice(0, 60),
      request_id: frame ? frame.requestId : '',
      environment: frame ? frame.environment : monitorEnvironment_(),
      operation: frame ? frame.operation : '',
      outcome: 'ok',
      severity: 'info',
      error_code: '',
      duration_ms: '',
      member_id: '',
      service: '',
      detail: '',
    };
    const given = fields || {};
    Object.keys(MONITOR_EVENT_FIELDS).forEach(function (key) {
      if (typeof given[key] === 'string' && MONITOR_EVENT_FIELDS[key].test(given[key])) record[key] = given[key];
    });
    if (given.detail !== undefined && given.detail !== null) record.detail = monitorText_(given.detail, MONITOR_DETAIL_LIMIT);
    if (record.outcome === 'error') record.severity = given.severity === 'error' ? 'error' : 'warn';
    monitorLog_(record, '');
    if (!(frame && frame.quiet === true)) monitorPersist_(record, frame ? frame.monitorId : monitorConfigured_());
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

function monitorEnvironment_() {
  try {
    return getEnvironment_();
  } catch (error) {
    return 'UNKNOWN';
  }
}

// ---------- services: Sheets, Drive, Telegram ----------

/** Counts one call of a service in the current request. Never throws. `errorCode` is '' or null when it succeeded. */
function monitorService_(service, durationMs, errorCode) {
  try {
    const frame = monitorState_.current;
    if (!frame) return;
    const entry = frame.services[service] || (frame.services[service] = { calls: 0, errors: 0, ms: 0, last_error: '' });
    entry.calls += 1;
    entry.ms += Math.max(0, durationMs);
    if (errorCode) {
      entry.errors += 1;
      entry.last_error = String(errorCode).slice(0, 60);
    }
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/** The short code of a failed service call: its own `code`, or the HTTP status the message names, or UNEXPECTED. */
function monitorServiceCode_(error) {
  try {
    if (error && typeof error.code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(error.code)) return error.code;
    const status = /answered (\d{3})/.exec(String(error && error.message));
    return status ? 'HTTP_' + status[1] : 'UNEXPECTED';
  } catch (failure) {
    return 'UNEXPECTED';
  }
}

/** Runs `work`, counting it as one call of `service`. Its result and exceptions pass through unchanged. */
function monitorTimed_(service, work) {
  const started = Date.now();
  let code = '';
  try {
    return work();
  } catch (error) {
    code = monitorServiceCode_(error);
    throw error;
  } finally {
    monitorService_(service, Date.now() - started, code);
  }
}

// ---------- redaction ----------

/**
 * A short plain description that is safe to store: no e-mail addresses, no query strings, no tokens or IDs (any
 * long run of letters, digits, "_" or "-"), no "Bearer ..." or "token=..." values.
 */
function monitorText_(value, limit) {
  let text = value === undefined || value === null ? '' : String(value);
  text = text
    .replace(/[^\s@/]+@[^\s@/]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\bbearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(token|secret|password|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\?[^\s)]*/g, '')
    .replace(/\bbot\S+/gi, 'bot[redacted]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[id]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

// ---------- the native log ----------

/** One structured log record. The severity picks console.info / warn / error. Never throws. */
function monitorLog_(record, stack) {
  try {
    const entry = {
      event: record.event,
      request_id: record.request_id,
      environment: record.environment,
      operation: record.operation,
      outcome: record.outcome,
      error_code: record.error_code,
      duration_ms: record.duration_ms,
      member_id: record.member_id,
    };
    if (record.services && Object.keys(record.services).length) entry.services = record.services;
    if (record.service) entry.service = record.service;
    if (record.detail) entry.detail = record.detail;
    if (stack) entry.stack = stack;
    const method = record.severity === 'error' ? 'error' : record.severity === 'warn' ? 'warn' : 'info';
    const write = console[method] || console.log;
    write.call(console, entry);
  } catch (error) {
    // monitoring must not interrupt the call
  }
}

/** console.error for a caught error: one sanitized line (code and message), never the raw error, its stack or values. Never throws. */
function logError_(error) {
  try {
    console.error((error && typeof error.code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(error.code) ? error.code + ': ' : '') + monitorText_(error && error.message !== undefined ? error.message : error, MONITOR_DETAIL_LIMIT));
  } catch (failure) {
    // monitoring must not interrupt the call
  }
}
