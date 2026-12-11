/**
 * Self-service password recovery by email: three browser APIs (wrapped in Endpoints.js), no session needed.
 *   requestPasswordReset   { email }                      -> { ok, cooldown_seconds, expires_minutes }
 *   verifyPasswordReset    { email, code }                -> { ok }  (checks the code, does not use it up)
 *   completePasswordReset  { email, code, new_password }  -> { ok }  (sets the password, uses the code up)
 *
 * Off unless the Script Property PASSWORD_RESET_ENABLED is "true" (then RESET_UNAVAILABLE). Outside PROD an email
 * is only ever sent to an address listed in PASSWORD_RESET_DEV_RECIPIENTS (comma-separated), so DEV cannot mail the
 * real household by mistake.
 *
 * Who can recover: the one roommate whose registered email matches (case-insensitive), when that address belongs to
 * exactly one row and the account can sign in (active, role, username, password). Disabled accounts cannot.
 *
 * No enumeration: requestPasswordReset answers the same for every well-formed address, known or not, and pads its
 * running time to a fixed floor; a wrong, expired, used, replaced or unknown code is always RESET_CODE_INVALID.
 * Rate limits apply per address (hashed) whether or not it is known, and globally per hour.
 *
 * The code: 6 digits from the same CSPRNG as passwords (randomBytes_), valid RESET_SETTINGS.codeMinutes, at most
 * RESET_SETTINGS.maxAttempts wrong tries. Only a keyed hash is stored (HMAC-SHA256 with a key derived from
 * PASSWORD_PEPPER). The hash also covers the environment, the roommate, their email, session_version and password hash,
 * so a new code, a password change, an admin reset, a sign-out or disabling the account makes every earlier code
 * useless. A new code replaces the old one in the same row.
 *
 * Replay and races: completing runs the cheap checks under the script lock, hashes the new password without it, then
 * under the lock again requires the very same stored code hash before writing, and blanks it in the same step: of
 * two concurrent requests with one code, only the first succeeds.
 *
 * Never logged or stored: the email, the code, the new password. Monitoring gets fixed event names and codes and the
 * roommate ID when one is known.
 */
const RESET_SETTINGS = {
  codeMinutes: 10,
  maxAttempts: 5,
  cooldownSeconds: 60, // between two emails to one account (and one address)
  perAddressPerHour: 5, // reset requests per address, known or not
  globalPerHour: 30, // reset emails for the whole household
  minResponseMs: 2500, // requestPasswordReset never answers sooner, so a sent email cannot be timed
};
const RESET_CODE_PATTERN = /^\d{6}$/;
const RESET_ENABLED_PROPERTY = 'PASSWORD_RESET_ENABLED';
const RESET_DEV_RECIPIENTS_PROPERTY = 'PASSWORD_RESET_DEV_RECIPIENTS';

// ---------- configuration ----------

function resetConfig_() {
  const properties = PropertiesService.getScriptProperties();
  const environment = getEnvironment_();
  const recipients = String(properties.getProperty(RESET_DEV_RECIPIENTS_PROPERTY) || '').split(',').map(function (entry) {
    return entry.trim().toLowerCase();
  }).filter(function (entry) {
    return EMAIL_PATTERN.test(entry);
  });
  return {
    enabled: String(properties.getProperty(RESET_ENABLED_PROPERTY) || '').trim().toLowerCase() === 'true',
    environment: environment,
    mayEmail: function (email) {
      return environment === 'PROD' || recipients.indexOf(email) !== -1;
    },
  };
}

function resetUnavailable_() {
  return appError_('RESET_UNAVAILABLE', 'Password recovery is not enabled.');
}

function resetCodeInvalid_() {
  return appError_('RESET_CODE_INVALID', 'Reset code rejected.');
}

/** The address as stored in ROOMMATES (lower case), or INVALID_REQUEST. */
function resetEmail_(value) {
  const email = String(value).trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) throw appError_('INVALID_REQUEST', 'Not an email address.');
  return email;
}

// ---------- keyed hashing and codes ----------

function resetKey_() {
  return hmacSha256_(utf8Bytes_('chorenest-password-reset-v1'), utf8Bytes_(getAuthSecrets_().pepper));
}

/** Whole seconds: the Sheet keeps the expiry as a date, and the hash must match after the round trip. */
function resetSeconds_(value) {
  const ms = Object.prototype.toString.call(value) === '[object Date]' ? value.getTime() : NaN;
  return isNaN(ms) ? 0 : Math.round(ms / 1000);
}

function resetCodeHash_(account, code, expiresSeconds) {
  const input = ['code', getEnvironment_(), account.roommate_id, String(account.email).toLowerCase(), sessionVersionOf_(account),
    String(account.password_hash), expiresSeconds, code].join('|');
  // The prefix keeps a hash that starts with "-" from looking like a formula to Sheets.
  return 'r1.' + base64Url_(hmacSha256_(utf8Bytes_(input), resetKey_()));
}

/** A short keyed hash of an address, for rate-limit keys: the address itself is never stored. */
function resetAddressKey_(email) {
  return base64Url_(hmacSha256_(utf8Bytes_('address|' + getEnvironment_() + '|' + email), resetKey_())).slice(0, 32);
}

/** Six uniformly random digits: 24 random bits, rejecting values that would bias the result. */
function generateResetCode_() {
  for (;;) {
    const bytes = randomBytes_(3);
    const value = ((bytes[0] & 0xff) << 16) | ((bytes[1] & 0xff) << 8) | (bytes[2] & 0xff);
    if (value < 16000000) return String(value % 1000000).padStart(6, '0');
  }
}

// ---------- accounts and rows ----------

/** The one account that can recover with this address, or null (unknown, shared, inactive or without sign-in). */
function resetAccount_(roommates, email) {
  const matches = roommates.filter(function (roommate) {
    return String(roommate.email || '').toLowerCase() === email;
  });
  return matches.length === 1 && canSignIn_(matches[0]) ? matches[0] : null;
}

function resetRowOf_(resets, roommateId) {
  return resets.filter(function (row) {
    return row.roommate_id === roommateId;
  })[0] || null;
}

function resetAttempts_(row) {
  return typeof row.attempts === 'number' && row.attempts >= 0 ? Math.floor(row.attempts) : RESET_SETTINGS.maxAttempts;
}

// ---------- rate limits (script cache; a lost cache entry only loosens them, the Sheet keeps the cooldown) ----------

function resetCache_() {
  try {
    return CacheService.getScriptCache() || null;
  } catch (error) {
    return null;
  }
}

/** Counts one use of `key` in the current hour and says whether it stays within `limit`. */
function resetCount_(key, limit, now) {
  const cache = resetCache_();
  if (!cache) return true;
  const hour = Math.floor(now.getTime() / 3600000);
  const name = 'reset-' + key + '-' + hour;
  const used = Number(cache.get(name)) || 0;
  if (used >= limit) return false;
  cache.put(name, String(used + 1), 3600);
  return true;
}

// ---------- sending ----------

function resetEmailBody_(account, code) {
  return [
    'Hi ' + String(account.name) + ',',
    '',
    'Your ChoreNest password reset code is: ' + code,
    '',
    'It works for ' + RESET_SETTINGS.codeMinutes + ' minutes, once. Enter it on the ChoreNest sign-in page.',
    'If you didn’t ask for this, ignore this email: your password stays the same.',
  ].join('\n');
}

/** Outside the lock. Never throws; a failure is a monitoring event with a fixed code. */
function sendResetEmail_(account, email, code, environment) {
  const started = Date.now();
  const failed = function (code) {
    monitorService_('mail', Date.now() - started, code);
    monitorEvent_('password_reset_email_failed', { outcome: 'error', severity: 'error', error_code: code, member_id: account.roommate_id, service: 'mail' });
  };
  try {
    if (MailApp.getRemainingDailyQuota() < 1) {
      failed('MAIL_QUOTA_EXCEEDED');
      return;
    }
    MailApp.sendEmail({
      to: email,
      subject: (environment === 'PROD' ? '' : '[' + environment + '] ') + 'Your ChoreNest password reset code',
      body: resetEmailBody_(account, code),
      name: 'ChoreNest',
    });
    monitorService_('mail', Date.now() - started, '');
    monitorEvent_('password_reset_sent', { member_id: account.roommate_id, service: 'mail' });
  } catch (error) {
    // The error text can contain the address, so only a fixed category is logged.
    console.error('Reset email not sent: ' + mailFailureReason_(error));
    failed('MAIL_SEND_FAILED');
  }
}

/** A fixed category for a MailApp failure, never its text. */
function mailFailureReason_(error) {
  const text = String(error && error.message !== undefined ? error.message : error).toLowerCase();
  if (/permission|authori[sz]ation|scope/.test(text)) return 'permission (approve the Send email scope in the editor and redeploy)';
  if (/too many times|quota|limit/.test(text)) return 'quota';
  if (/invalid email|recipient/.test(text)) return 'invalid recipient';
  return 'other';
}

/** Waits until the request has taken at least `minimum` ms, whatever happened. */
function resetPad_(started, minimum) {
  const remaining = minimum - (Date.now() - started);
  if (remaining > 0) Utilities.sleep(Math.min(remaining, minimum));
}

// ---------- the three steps ----------

function requestPasswordReset_(request) {
  const started = Date.now();
  try {
    authRequest_(request, ['email']);
    const email = resetEmail_(request.email);
    const config = resetConfig_();
    if (!config.enabled) throw resetUnavailable_();
    const now = new Date();
    if (!resetCount_('address-' + resetAddressKey_(email), RESET_SETTINGS.perAddressPerHour, now)) {
      throw appError_('RESET_RATE_LIMITED', 'Too many reset requests for one address.');
    }
    const issued = withAuthLock_(function () {
      // Both sheets are read for every address, so a known and an unknown one fail (or not) the same way.
      const records = SheetDb.listMany(['ROOMMATES', 'PASSWORD_RESETS']);
      const account = resetAccount_(records.ROOMMATES, email);
      if (!account) return null;
      monitorMember_(account.roommate_id);
      if (!config.mayEmail(email)) return { account: account, skipped: 'RESET_DEV_RECIPIENT' };
      const row = resetRowOf_(records.PASSWORD_RESETS, account.roommate_id);
      const lastSent = row ? resetSeconds_(row.sent_at) * 1000 : 0;
      if (lastSent && now.getTime() - lastSent < RESET_SETTINGS.cooldownSeconds * 1000 && now.getTime() >= lastSent) return null;
      if (!resetCount_('global', RESET_SETTINGS.globalPerHour, now)) return { account: account, skipped: 'RESET_RATE_LIMITED' };
      const code = generateResetCode_();
      const expiresSeconds = Math.round(now.getTime() / 1000) + RESET_SETTINGS.codeMinutes * 60;
      const fields = {
        roommate_id: account.roommate_id,
        code_hash: resetCodeHash_(account, code, expiresSeconds),
        expires_at: new Date(expiresSeconds * 1000),
        attempts: 0,
        sent_at: now,
      };
      if (row) SheetDb.update('PASSWORD_RESETS', row.reset_id, fields);
      else SheetDb.insert('PASSWORD_RESETS', fields);
      return { account: account, code: code };
    });
    // Outside the lock: the email, and recording, which writes to another spreadsheet.
    if (issued && issued.code) sendResetEmail_(issued.account, email, issued.code, config.environment);
    if (issued && issued.skipped) monitorEvent_('password_reset_not_sent', { outcome: 'error', error_code: issued.skipped, member_id: issued.account.roommate_id });
    resetPad_(started, RESET_SETTINGS.minResponseMs);
    return { ok: true, cooldown_seconds: RESET_SETTINGS.cooldownSeconds, expires_minutes: RESET_SETTINGS.codeMinutes };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/**
 * Under the lock: { account, row } when `code` is the live code for `email`. Otherwise counts a wrong try against a
 * live code (the last allowed try blanks it) and returns { account: null, exhausted }; the caller then answers
 * RESET_CODE_INVALID, the same for every reason.
 */
function checkResetCode_(email, code, now) {
  const records = SheetDb.listMany(['ROOMMATES', 'PASSWORD_RESETS']);
  const account = resetAccount_(records.ROOMMATES, email);
  const row = account ? resetRowOf_(records.PASSWORD_RESETS, account.roommate_id) : null;
  const expiresSeconds = row ? resetSeconds_(row.expires_at) : 0;
  const live = Boolean(row) && typeof row.code_hash === 'string' && row.code_hash !== '' && expiresSeconds * 1000 > now.getTime() &&
    resetAttempts_(row) < RESET_SETTINGS.maxAttempts;
  const expected = resetCodeHash_(account || { roommate_id: '-', email: email, password_hash: '' }, code, expiresSeconds);
  if (live && constantTimeEqual_(expected, row.code_hash)) {
    monitorMember_(account.roommate_id);
    return { account: account, row: row };
  }
  if (!live) return { account: null, exhausted: null };
  monitorMember_(account.roommate_id);
  const attempts = resetAttempts_(row) + 1;
  const exhausted = attempts >= RESET_SETTINGS.maxAttempts;
  SheetDb.update('PASSWORD_RESETS', row.reset_id, exhausted ? { attempts: attempts, code_hash: '', expires_at: '' } : { attempts: attempts });
  return { account: null, exhausted: exhausted ? account.roommate_id : null };
}

/** Runs the check under the lock; a rejected code is recorded after the lock and answered with RESET_CODE_INVALID. */
function lockedResetCheck_(email, code, now) {
  const found = withAuthLock_(function () {
    return checkResetCode_(email, code, now);
  });
  if (found.account) return found;
  if (found.exhausted) monitorEvent_('password_reset_attempts_exhausted', { outcome: 'error', error_code: 'RESET_CODE_INVALID', member_id: found.exhausted });
  throw resetCodeInvalid_();
}

function resetCodeRequest_(request, fields) {
  authRequest_(request, fields);
  const email = resetEmail_(request.email);
  if (!resetConfig_().enabled) throw resetUnavailable_();
  if (!RESET_CODE_PATTERN.test(request.code)) throw resetCodeInvalid_();
  return email;
}

function verifyPasswordReset_(request) {
  try {
    const email = resetCodeRequest_(request, ['email', 'code']);
    const now = new Date();
    lockedResetCheck_(email, request.code, now);
    return { ok: true };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

function completePasswordReset_(request) {
  try {
    const email = resetCodeRequest_(request, ['email', 'code', 'new_password']);
    const now = new Date();
    if (typeof request.new_password !== 'string' || !isPlausiblePassword_(request.new_password)) throw appError_('PASSWORD_WEAK', 'Missing password.');
    const found = lockedResetCheck_(email, request.code, now);
    assertPasswordPolicy_(request.new_password, found.account.username); // after the code: a weak password costs no try
    const checked = { roommateId: found.account.roommate_id, codeHash: found.row.code_hash, resetId: found.row.reset_id };
    const newHash = hashPassword_(request.new_password); // slow, so outside the lock

    withAuthLock_(function () {
      const records = SheetDb.listMany(['ROOMMATES', 'PASSWORD_RESETS']);
      const account = resetAccount_(records.ROOMMATES, email);
      const row = account ? resetRowOf_(records.PASSWORD_RESETS, account.roommate_id) : null;
      // The very code checked above, still unused, for an account that did not change meanwhile.
      if (!account || account.roommate_id !== checked.roommateId || !row || row.reset_id !== checked.resetId || row.code_hash !== checked.codeHash ||
        resetSeconds_(row.expires_at) * 1000 <= now.getTime() ||
        !constantTimeEqual_(resetCodeHash_(account, request.code, resetSeconds_(row.expires_at)), row.code_hash)) {
        throw resetCodeInvalid_();
      }
      SheetDb.update('PASSWORD_RESETS', row.reset_id, { code_hash: '', expires_at: '', attempts: 0 });
      writeAuthChanges_(account.roommate_id, newPasswordChanges_(account, newHash)); // also ends every session
    });
    monitorEvent_('password_reset_completed', { member_id: checked.roommateId });
    return { ok: true };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}
