// Column order is used only when creating headers; reads and writes map by header name.
const SCHEMAS = {
  ROOMMATES: {
    idColumn: 'roommate_id',
    // The eight columns after created_at are authentication fields (see Auth.js); they stay blank until an account is
    // provisioned. avatar is the roommate's own pick from AVATAR_IDS (blank: the initial is shown). telegram_chat_id is the
    // verified private chat (see TelegramLink.js), a positive whole number. last_active_at is the last recorded use (Auth.js).
    columns: ['roommate_id', 'member_code', 'name', 'email', 'telegram_username', 'active', 'welcome_sent_at', 'created_at',
      'username', 'role', 'password_hash', 'must_change_password', 'session_version', 'failed_logins', 'locked_until', 'password_expires_at', 'avatar', 'telegram_chat_id', 'last_active_at'],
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
  // House Talk, retired in V1.2: nothing reads or writes this sheet any more. It stays so existing rows survive and
  // setupDatabaseLogged still finds it. message_text carries a leading MESSAGE_PREFIX; a deleted row has deleted_at set.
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
  // Household feedback (see Feedback.js). message and app_version are stored with MESSAGE_PREFIX (see TextRules.js; older rows may lack it on app_version). Rows are never deleted:
  // an admin sets status to resolved (and back to open), which sets or clears resolved_at.
  FEEDBACK: {
    idColumn: 'feedback_id',
    columns: ['feedback_id', 'roommate_id', 'category', 'message', 'page', 'app_version', 'status', 'created_at', 'resolved_at'],
    required: ['roommate_id', 'category', 'message', 'page', 'app_version', 'status'],
  },
  // Rent payments (see RentApi.js). month and comment are stored with MESSAGE_PREFIX; amount_cents is a whole number of
  // euro cents. A reported payment is stored as 'pending'; its payer may cancel it within a day. 'acknowledged' rows come
  // from the retired approval step. Rows are never deleted, and acknowledged and cancelled rows never change (SheetDb refuses it).
  RENT_PAYMENTS: {
    idColumn: 'payment_id',
    columns: ['payment_id', 'roommate_id', 'month', 'amount_cents', 'comment', 'status', 'created_at', 'acknowledged_by', 'acknowledged_at', 'cancelled_at'],
    required: ['roommate_id', 'month', 'amount_cents', 'status'],
  },
  // Monthly rent status (see RentApi.js): at most one row per roommate and month, rewritten on every change; a month with
  // no row means "update needed". month and comment are stored with MESSAGE_PREFIX. pause_until is a Berlin midnight or
  // blank (blank with a state other than update_needed: reminders are stopped for that month). Rows are never deleted.
  RENT_STATUS: {
    idColumn: 'status_id',
    columns: ['status_id', 'roommate_id', 'month', 'status', 'pause_until', 'comment', 'created_at', 'updated_at'],
    required: ['roommate_id', 'month', 'status', 'updated_at'],
  },
  // Registration invitations (see Invitations.js): at most one row per roommate, rewritten for each new invitation.
  // token_hash is a keyed hash (never the code), blank once the code is used, replaced or exhausted by wrong emails.
  INVITATIONS: {
    idColumn: 'invitation_id',
    columns: ['invitation_id', 'roommate_id', 'token_hash', 'expires_at', 'attempts', 'created_at'],
    required: ['roommate_id'],
  },
  // Telegram pairing (see TelegramLink.js): at most one row per roommate, rewritten for each new link. token_hash is a keyed
  // hash (never the token), blank once the pairing is used or replaced; expires_at is a few minutes ahead. After the link
  // is used, chat_id is the candidate chat, code_hash the keyed hash of the code sent to it, code_expires_at its expiry
  // and attempts the wrong guesses so far; all four are blank again once the code is used or given up.
  TELEGRAM_PAIRINGS: {
    idColumn: 'pairing_id',
    columns: ['pairing_id', 'roommate_id', 'token_hash', 'expires_at', 'created_at', 'chat_id', 'code_hash', 'code_expires_at', 'attempts'],
    required: ['roommate_id'],
  },
};

const CREATED_AT_COLUMN = 'created_at';
// What a feedback row may hold: fixed words for the choices, so nothing free-form besides the message itself.
const FEEDBACK_CATEGORIES = ['bug', 'performance', 'suggestion', 'other'];
const FEEDBACK_PAGES = ['schedule', 'plans', 'history', 'chat', 'rent', 'admin']; // 'chat' stays for reports sent before House Talk was removed
const FEEDBACK_STATUSES = ['open', 'resolved'];
const RENT_STATUSES = ['pending', 'acknowledged', 'cancelled'];
// What a member can say about a month's rent. update_needed is the default; the rest are reasons not to remind.
// 'paid' is the member's explicit confirmation that the whole month's rent is settled; a partial payment never sets it.
const RENT_STATUS_STATES = ['update_needed', 'later_arrangement', 'personal_circumstances', 'landlord_direct', 'rent_handled', 'paid'];
const RENT_TERMINAL_STATUSES = ['acknowledged', 'cancelled']; // final: the storage layer refuses any later change
const RENT_MONTH_PATTERN = /^20\d\d-(0[1-9]|1[0-2])$/;
const RENT_MAX_CENTS = 1000000; // EUR 10,000.00 in one payment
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
// Stored free text starts with this zero-width space, so Sheets never reads it as a formula, number or date.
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
  if (sheetName === 'RENT_PAYMENTS') assertRent_(record);
  if (sheetName === 'RENT_STATUS') assertRentStatus_(record);
  if (sheetName === 'PASSWORD_RESETS') assertPasswordReset_(record);
  if (sheetName === 'INVITATIONS') assertInvitation_(record);
  if (sheetName === 'TELEGRAM_PAIRINGS') assertTelegramPairing_(record);
}

/** A pairing row holds a roommate ID, a keyed hash (or blank) and an expiry; never the token. */
function assertTelegramPairing_(pairing) {
  if (typeof pairing.roommate_id !== 'string' || pairing.roommate_id === '') throw new Error('TELEGRAM_PAIRINGS: roommate_id must be a roommate ID.');
  if (!isBlank_(pairing.token_hash) && !/^t1\.[A-Za-z0-9_-]{43}$/.test(String(pairing.token_hash))) throw new Error('TELEGRAM_PAIRINGS: token_hash must be a keyed hash.');
  if (!isBlank_(pairing.expires_at) && !(Object.prototype.toString.call(pairing.expires_at) === '[object Date]' && !isNaN(pairing.expires_at.getTime()))) {
    throw new Error('TELEGRAM_PAIRINGS: expires_at must be a date.');
  }
  if (!isBlank_(pairing.code_hash) && !/^t2\.[A-Za-z0-9_-]{43}$/.test(String(pairing.code_hash))) throw new Error('TELEGRAM_PAIRINGS: code_hash must be a keyed hash.');
  if (!isBlank_(pairing.code_expires_at) && !(Object.prototype.toString.call(pairing.code_expires_at) === '[object Date]' && !isNaN(pairing.code_expires_at.getTime()))) {
    throw new Error('TELEGRAM_PAIRINGS: code_expires_at must be a date.');
  }
  if (!isBlank_(pairing.chat_id) && !(Number.isSafeInteger(pairing.chat_id) && pairing.chat_id > 0)) throw new Error('TELEGRAM_PAIRINGS: chat_id must be a chat ID.');
  if (!isBlank_(pairing.attempts) && !(Number.isSafeInteger(pairing.attempts) && pairing.attempts >= 0)) throw new Error('TELEGRAM_PAIRINGS: attempts must be a count.');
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

/** An invitation row holds a roommate ID, a keyed hash (or blank), a wrong-email count and an expiry; never a code. */
function assertInvitation_(invitation) {
  if (typeof invitation.roommate_id !== 'string' || invitation.roommate_id === '') throw new Error('INVITATIONS: roommate_id must be a roommate ID.');
  if (!isBlank_(invitation.token_hash) && !/^i1\.[A-Za-z0-9_-]{43}$/.test(String(invitation.token_hash))) throw new Error('INVITATIONS: token_hash must be a keyed hash.');
  if (!isBlank_(invitation.attempts) && !(typeof invitation.attempts === 'number' && invitation.attempts >= 0 && invitation.attempts === Math.floor(invitation.attempts))) {
    throw new Error('INVITATIONS: attempts must be a whole number.');
  }
  if (!isBlank_(invitation.expires_at) && !(Object.prototype.toString.call(invitation.expires_at) === '[object Date]' && !isNaN(invitation.expires_at.getTime()))) {
    throw new Error('INVITATIONS: expires_at must be a date.');
  }
}

/** A retired House Talk row: its text is stored as MESSAGE_PREFIX + 1-1000 characters of text, and a deletion time is a date. */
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
  if (typeof feedback.app_version !== 'string' || feedback.app_version.charAt(0) !== MESSAGE_PREFIX || !APP_VERSION_PATTERN.test(feedback.app_version.slice(1))) fail('app_version must be a plain version label stored after the text prefix.');
  if (FEEDBACK_STATUSES.indexOf(feedback.status) === -1) fail('status must be open or resolved.');
  if (!isBlank_(feedback.resolved_at) && !(Object.prototype.toString.call(feedback.resolved_at) === '[object Date]' && !isNaN(feedback.resolved_at.getTime()))) fail('resolved_at must be a date.');
}

/** A rent row: a roommate ID, a prefixed month, a whole-cent amount in range, a fixed status and an optional prefixed comment. */
function assertRent_(payment) {
  const fail = function (message) {
    throw new Error('RENT_PAYMENTS: ' + message);
  };
  const isDate = function (value) {
    return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
  };
  if (typeof payment.roommate_id !== 'string' || payment.roommate_id === '') fail('roommate_id must be a roommate ID.');
  if (typeof payment.month !== 'string' || payment.month.charAt(0) !== MESSAGE_PREFIX || !RENT_MONTH_PATTERN.test(payment.month.slice(1))) fail('month must be YYYY-MM stored after the text prefix.');
  if (typeof payment.amount_cents !== 'number' || !Number.isInteger(payment.amount_cents) || payment.amount_cents < 1 || payment.amount_cents > RENT_MAX_CENTS) fail('amount_cents must be a whole number of cents from 1 to ' + RENT_MAX_CENTS + '.');
  if (!isStoredComment_(payment.comment)) fail('comment must be 1-1000 characters stored after the text prefix.');
  if (RENT_STATUSES.indexOf(payment.status) === -1) fail('status must be pending, acknowledged or cancelled.');
  if (!isBlank_(payment.acknowledged_by) && (typeof payment.acknowledged_by !== 'string')) fail('acknowledged_by must be a roommate ID.');
  if ((!isBlank_(payment.acknowledged_at) && !isDate(payment.acknowledged_at)) || (!isBlank_(payment.cancelled_at) && !isDate(payment.cancelled_at))) fail('acknowledged_at and cancelled_at must be dates.');
  // The status and its metadata always agree: who and when for a receipt, when for a cancellation, neither while pending.
  const acknowledged = !isBlank_(payment.acknowledged_by) || !isBlank_(payment.acknowledged_at);
  const cancelled = !isBlank_(payment.cancelled_at);
  if (payment.status === 'pending' && (acknowledged || cancelled)) fail('a pending payment has no acknowledgement or cancellation details.');
  if (payment.status === 'acknowledged' && (isBlank_(payment.acknowledged_by) || isBlank_(payment.acknowledged_at) || cancelled)) fail('an acknowledged payment needs acknowledged_by and acknowledged_at, and no cancelled_at.');
  if (payment.status === 'cancelled' && (isBlank_(payment.cancelled_at) || acknowledged)) fail('a cancelled payment needs cancelled_at, and no acknowledgement details.');
}

/** A blank comment, or text stored after MESSAGE_PREFIX within the message limit. */
function isStoredComment_(comment) {
  return isBlank_(comment) || (typeof comment === 'string' && comment.charAt(0) === MESSAGE_PREFIX && comment.length >= 2 && Array.from(comment).length <= MESSAGE_MAX_CHARS + 1);
}

/** A rent status row: a roommate ID, a prefixed month, a known state, an optional pause date and prefixed comment. */
function assertRentStatus_(row) {
  const fail = function (message) {
    throw new Error('RENT_STATUS: ' + message);
  };
  const isDate = function (value) {
    return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
  };
  if (typeof row.roommate_id !== 'string' || row.roommate_id === '') fail('roommate_id must be a roommate ID.');
  if (typeof row.month !== 'string' || row.month.charAt(0) !== MESSAGE_PREFIX || !RENT_MONTH_PATTERN.test(row.month.slice(1))) fail('month must be YYYY-MM stored after the text prefix.');
  if (RENT_STATUS_STATES.indexOf(row.status) === -1) fail('status is not a known rent status.');
  if (!isBlank_(row.pause_until) && !isDate(row.pause_until)) fail('pause_until must be a date.');
  if (row.status === 'update_needed' && !isBlank_(row.pause_until)) fail('an update_needed month has no pause date.');
  if (!isStoredComment_(row.comment)) fail('comment must be 1-' + MESSAGE_MAX_CHARS + ' characters stored after the text prefix.');
  if (!isDate(row.updated_at)) fail('updated_at must be a date.');
}

/**
 * Checks an update on the row as it will be stored, where `current` and `merged` are plain objects by column name.
 * An acknowledged or cancelled rent payment is final. A rent status keeps its roommate and month for good.
 */
function assertRowUpdate_(sheetName, current, merged) {
  if (sheetName === 'RENT_PAYMENTS') {
    if (RENT_TERMINAL_STATUSES.indexOf(current.status) !== -1) throw new Error('RENT_PAYMENTS: ' + (current.status === 'acknowledged' ? 'an acknowledged' : 'a cancelled') + ' payment cannot be changed.');
    assertRent_(merged);
  } else if (sheetName === 'RENT_STATUS') {
    if (merged.roommate_id !== current.roommate_id || merged.month !== current.month) throw new Error('RENT_STATUS: roommate_id and month cannot change.');
    assertRentStatus_(merged);
  } else if (sheetName === 'INVITATIONS') {
    assertInvitation_(merged);
  } else if (sheetName === 'TELEGRAM_PAIRINGS') {
    assertTelegramPairing_(merged);
  }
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
  if (!isBlank_(roommate.telegram_chat_id) && !(Number.isSafeInteger(roommate.telegram_chat_id) && roommate.telegram_chat_id > 0)) fail('telegram_chat_id must be a positive whole number.');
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
  ['locked_until', 'password_expires_at', 'last_active_at'].forEach(function (field) {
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
