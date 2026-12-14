// Column order is used only when creating headers; reads and writes map by header name.
const SCHEMAS = {
  ROOMMATES: {
    idColumn: 'roommate_id',
    // The eight columns after created_at are authentication fields (see Auth.js); they stay blank until an account is
    // provisioned. The last, avatar, is the roommate's own pick from AVATAR_IDS (blank: the initial is shown).
    columns: ['roommate_id', 'member_code', 'name', 'email', 'telegram_username', 'active', 'welcome_sent_at', 'created_at',
      'username', 'role', 'password_hash', 'must_change_password', 'session_version', 'failed_logins', 'locked_until', 'password_expires_at', 'avatar'],
    required: ['member_code', 'name', 'email', 'active'],
  },
  ROTATION: {
    idColumn: 'rotation_id',
    columns: ['rotation_id', 'position', 'roommate_id', 'created_at'],
    required: ['position', 'roommate_id'],
  },
  CLEANING_LOGS: {
    idColumn: 'log_id',
    // photo_file_id: optional, the Drive file of the cleaner's photo (see Photos.js). Rotation and points never read it.
    columns: ['log_id', 'rotation_id', 'roommate_id', 'swap_id', 'due_date', 'outcome', 'resolved_at', 'completed_at', 'notes', 'created_at', 'photo_file_id'],
    required: ['rotation_id', 'roommate_id', 'due_date', 'outcome', 'resolved_at'],
  },
  SWAPS: {
    idColumn: 'swap_id',
    columns: ['swap_id', 'from_roommate_id', 'to_roommate_id', 'from_due_date', 'to_due_date', 'status', 'created_at'],
    required: ['from_roommate_id', 'to_roommate_id', 'from_due_date', 'to_due_date', 'status'],
  },
  VACATIONS: {
    idColumn: 'vacation_id',
    columns: ['vacation_id', 'roommate_id', 'start_date', 'return_date', 'created_at', 'cancelled_at'],
    required: ['roommate_id', 'start_date', 'return_date'],
  },
  // House Talk (see Messages.js). message_text is stored with a leading MESSAGE_PREFIX; rows are never deleted, only
  // given a deleted_at time.
  MESSAGES: {
    idColumn: 'message_id',
    columns: ['message_id', 'roommate_id', 'message_text', 'created_at', 'deleted_at'],
    required: ['roommate_id', 'message_text'],
  },
  // Password recovery (see PasswordRecovery.js): at most one row per roommate, rewritten for each new code. code_hash is
  // a keyed hash (never the code), blank once the code is used, replaced or exhausted; sent_at drives the resend cooldown.
  PASSWORD_RESETS: {
    idColumn: 'reset_id',
    columns: ['reset_id', 'roommate_id', 'code_hash', 'expires_at', 'attempts', 'sent_at', 'created_at'],
    required: ['roommate_id', 'sent_at'],
  },
  // Household feedback (see Feedback.js). message is stored with MESSAGE_PREFIX like a chat message. Rows are never deleted:
  // an admin sets status to resolved (and back to open), which sets or clears resolved_at.
  FEEDBACK: {
    idColumn: 'feedback_id',
    columns: ['feedback_id', 'roommate_id', 'category', 'message', 'page', 'app_version', 'status', 'created_at', 'resolved_at'],
    required: ['roommate_id', 'category', 'message', 'page', 'app_version', 'status'],
  },
};

const CREATED_AT_COLUMN = 'created_at';
// What a feedback row may hold: fixed words for the choices, so nothing free-form besides the message itself.
const FEEDBACK_CATEGORIES = ['bug', 'performance', 'suggestion', 'other'];
const FEEDBACK_PAGES = ['schedule', 'plans', 'history', 'chat', 'admin'];
const FEEDBACK_STATUSES = ['open', 'resolved'];
const APP_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
// The bundled avatars. The page draws them (frontend/ScheduleView.html AVATARS); only these IDs can be stored.
const AVATAR_IDS = ['sun', 'moon', 'bolt', 'flame', 'wave', 'peak', 'star', 'drop',
  'ana', 'ben', 'chen', 'dara', 'eli', 'fatima', 'gus', 'hana', 'ivo', 'jules', 'kofi', 'lena', 'miro', 'noor'];
const CLEANING_OUTCOMES = ['completed', 'admin_resolved', 'vacation_skipped'];
const MEMBER_CODE_PATTERN = /^[A-Z]{3}-\d{3,}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Sheets reads a text cell that starts with one of these as a formula (or a number or command). Dates, IDs, counts and
// password hashes never start with them, so every stored text is checked.
const FORMULA_START_PATTERN = /^[=+\-@\t\r]/;
const TELEGRAM_PATTERN = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
// A stored chat message starts with this zero-width space, so Sheets never reads it as a formula, number or date.
const MESSAGE_PREFIX = '\u200b';
// A Drive file or folder ID: letters, digits, - and _ only, so it can never be read as a formula or a path.
const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

function getSchema_(sheetName) {
  if (!Object.prototype.hasOwnProperty.call(SCHEMAS, sheetName)) {
    throw new Error('Unknown sheet: ' + sheetName);
  }
  return SCHEMAS[sheetName];
}

/** Compares a header row with the schema. Missing columns can be appended; errors cannot be fixed automatically. */
function checkHeaders_(sheetName, headers) {
  const schema = getSchema_(sheetName);
  const errors = [];
  const seen = {};
  headers.forEach(function (header, index) {
    if (header === '') errors.push('blank header in column ' + (index + 1));
    else if (schema.columns.indexOf(header) === -1) errors.push('unknown column: ' + header);
    else if (seen[header]) errors.push('duplicate column: ' + header);
    seen[header] = true;
  });
  const missing = schema.columns.filter(function (column) {
    return !seen[column];
  });
  return { missing: missing, errors: errors };
}

/** Throws unless the record contains only known, writable fields and every required field. */
function validateRecord_(sheetName, record) {
  const schema = getSchema_(sheetName);
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error(sheetName + ': record must be an object.');
  }

  Object.keys(record).forEach(function (field) {
    if (field === schema.idColumn || field === CREATED_AT_COLUMN) {
      throw new Error(sheetName + ': ' + field + ' is set automatically.');
    }
    if (schema.columns.indexOf(field) === -1) {
      throw new Error(sheetName + ': unknown field ' + field + '.');
    }
    const value = record[field];
    if (!isBlank_(value) && !isCellValue_(value)) {
      throw new Error(sheetName + ': ' + field + ' must be a string, number, boolean or date.');
    }
    // A roommate's name gets the same rule with its own error code in assertRoommate_.
    if (typeof value === 'string' && FORMULA_START_PATTERN.test(value) && !(sheetName === 'ROOMMATES' && field === 'name')) {
      throw new Error(sheetName + ': ' + field + ' must not start with = + - @ or a tab.');
    }
  });

  schema.required.forEach(function (field) {
    if (isBlank_(record[field])) throw new Error(sheetName + ': ' + field + ' is required.');
  });
  if (sheetName === 'CLEANING_LOGS') assertLogOutcome_(record);
  if (sheetName === 'ROOMMATES') assertRoommate_(record);
  if (sheetName === 'MESSAGES') assertMessage_(record);
  if (sheetName === 'FEEDBACK') assertFeedback_(record);
  if (sheetName === 'PASSWORD_RESETS') assertPasswordReset_(record);
}

/** A reset row holds a roommate ID, a keyed hash (or blank), an attempt count and dates; never a code or an email. */
function assertPasswordReset_(reset) {
  const isDate = function (value) {
    return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
  };
  if (typeof reset.roommate_id !== 'string' || reset.roommate_id === '') throw new Error('PASSWORD_RESETS: roommate_id must be a roommate ID.');
  if (!isBlank_(reset.code_hash) && !/^r1\.[A-Za-z0-9_-]{43}$/.test(String(reset.code_hash))) throw new Error('PASSWORD_RESETS: code_hash must be a keyed hash.');
  if (!isBlank_(reset.attempts) && !(typeof reset.attempts === 'number' && reset.attempts >= 0 && reset.attempts === Math.floor(reset.attempts))) {
    throw new Error('PASSWORD_RESETS: attempts must be a whole number.');
  }
  if (!isBlank_(reset.expires_at) && !isDate(reset.expires_at)) throw new Error('PASSWORD_RESETS: expires_at must be a date.');
  if (!isDate(reset.sent_at)) throw new Error('PASSWORD_RESETS: sent_at must be a date.');
}

/** A chat message is stored as MESSAGE_PREFIX + 1-1000 characters of text, and a deletion time is a date. */
function assertMessage_(message) {
  const text = message.message_text;
  if (typeof text !== 'string' || text.charAt(0) !== MESSAGE_PREFIX || text.length < 2 || Array.from(text).length > MESSAGE_MAX_CHARS + 1) {
    throw new Error('MESSAGES: message_text must be 1-1000 characters stored after the text prefix.');
  }
  if (typeof message.roommate_id !== 'string' || message.roommate_id === '') throw new Error('MESSAGES: roommate_id must be a roommate ID.');
  if (!isBlank_(message.deleted_at) && !(Object.prototype.toString.call(message.deleted_at) === '[object Date]' && !isNaN(message.deleted_at.getTime()))) {
    throw new Error('MESSAGES: deleted_at must be a date.');
  }
}

/** A feedback row: a roommate ID, fixed words for category, page and status, a version, and the prefixed message text. */
function assertFeedback_(feedback) {
  const fail = function (message) {
    throw new Error('FEEDBACK: ' + message);
  };
  const text = feedback.message;
  if (typeof text !== 'string' || text.charAt(0) !== MESSAGE_PREFIX || text.length < 2 || Array.from(text).length > MESSAGE_MAX_CHARS + 1) fail('message must be 1-1000 characters stored after the text prefix.');
  if (typeof feedback.roommate_id !== 'string' || feedback.roommate_id === '') fail('roommate_id must be a roommate ID.');
  if (FEEDBACK_CATEGORIES.indexOf(feedback.category) === -1) fail('category is not one of the known categories.');
  if (FEEDBACK_PAGES.indexOf(feedback.page) === -1) fail('page is not one of the known pages.');
  if (typeof feedback.app_version !== 'string' || !APP_VERSION_PATTERN.test(feedback.app_version)) fail('app_version is not a plain version label.');
  if (FEEDBACK_STATUSES.indexOf(feedback.status) === -1) fail('status must be open or resolved.');
  if (!isBlank_(feedback.resolved_at) && !(Object.prototype.toString.call(feedback.resolved_at) === '[object Date]' && !isNaN(feedback.resolved_at.getTime()))) fail('resolved_at must be a date.');
}

/** Roommate fields are checked on every write, so no code path can store a malformed member. */
function assertRoommate_(roommate) {
  const fail = function (message) {
    throw appError_('ROOMMATE_INVALID', 'ROOMMATES: ' + message);
  };
  const name = roommate.name;
  if (name !== name.trim() || name.length > 40 || !/\p{L}/u.test(name) || /[\u0000-\u001f\u007f]/.test(name)) {
    fail('name must be 1-40 characters with a letter, no line breaks and no surrounding spaces.');
  }
  // Sheets would read these as formulas or numbers.
  if (FORMULA_START_PATTERN.test(name)) fail('name must not start with = + - @ or a tab.');
  if (roommate.email.length > 254 || roommate.email !== roommate.email.toLowerCase() || !EMAIL_PATTERN.test(roommate.email) || FORMULA_START_PATTERN.test(roommate.email)) {
    fail('email must be a valid address in lower case.');
  }
  if (!MEMBER_CODE_PATTERN.test(roommate.member_code)) fail('member_code must look like ABC-001.');
  if (!isBlank_(roommate.telegram_username) && !TELEGRAM_PATTERN.test(roommate.telegram_username)) {
    fail('telegram_username must be 5-32 letters, digits or underscores, without @.');
  }
  if (typeof roommate.active !== 'boolean') fail('active must be true or false.');
  if (!isBlank_(roommate.avatar) && AVATAR_IDS.indexOf(roommate.avatar) === -1) fail('avatar must be one of the bundled avatars.');
  assertAuthFields_(roommate);
}

/** Authentication fields are optional, but when present they must be exactly the shapes Auth.js writes. */
function assertAuthFields_(record) {
  const fail = function (message) {
    throw appError_('ROOMMATE_INVALID', 'ROOMMATES: ' + message);
  };
  const isCount = function (value) {
    return typeof value === 'number' && value >= 0 && value === Math.floor(value) && value <= 1e9;
  };
  if (!isBlank_(record.username) && !USERNAME_PATTERN.test(record.username)) fail('username must be 3-32 lower-case letters, digits, . _ or -, starting with a letter.');
  if (!isBlank_(record.role) && AUTH_ROLES.indexOf(record.role) === -1) fail('role must be ADMIN or ROOMMATE.');
  if (!isBlank_(record.password_hash) && parsePasswordHash_(record.password_hash) === null) fail('password_hash is not a valid password hash.');
  if (!isBlank_(record.must_change_password) && typeof record.must_change_password !== 'boolean') fail('must_change_password must be true or false.');
  if (!isBlank_(record.session_version) && !isCount(record.session_version)) fail('session_version must be a whole number.');
  if (!isBlank_(record.failed_logins) && !isCount(record.failed_logins)) fail('failed_logins must be a whole number.');
  ['locked_until', 'password_expires_at'].forEach(function (field) {
    const value = record[field];
    if (!isBlank_(value) && !(Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime()))) fail(field + ' must be a date.');
  });
}

/** Only a performed cleaning may carry completed_at; any other outcome must explain itself in notes. */
function assertLogOutcome_(log) {
  if (CLEANING_OUTCOMES.indexOf(log.outcome) === -1) {
    throw new Error('CLEANING_LOGS: outcome must be one of ' + CLEANING_OUTCOMES.join(', ') + '.');
  }
  if (!isBlank_(log.photo_file_id) && (log.outcome !== 'completed' || !DRIVE_ID_PATTERN.test(String(log.photo_file_id)))) {
    throw new Error('CLEANING_LOGS: photo_file_id must be a Drive file ID, and only on a completed cleaning.');
  }
  if (log.outcome === 'completed') {
    if (isBlank_(log.completed_at)) throw new Error('CLEANING_LOGS: completed_at is required when outcome is completed.');
  } else {
    if (!isBlank_(log.completed_at)) throw new Error('CLEANING_LOGS: completed_at must be blank unless the cleaning was performed.');
    if (isBlank_(log.notes)) throw new Error('CLEANING_LOGS: notes must give the reason for ' + log.outcome + '.');
  }
}

function recordToRow_(headers, record) {
  return headers.map(function (header) {
    return isBlank_(record[header]) ? '' : record[header];
  });
}

function rowToRecord_(headers, row) {
  const record = {};
  headers.forEach(function (header, index) {
    record[header] = row[index];
  });
  return record;
}

function isBlankRow_(row) {
  return row.every(function (value) {
    return value === '';
  });
}

function isBlank_(value) {
  return value === undefined || value === null || value === '';
}

function isCellValue_(value) {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return isFinite(value);
  // instanceof Date is unreliable across script contexts.
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
}
