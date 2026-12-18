/**
 * Invitation-based registration. An admin invites one active roommate who has no account yet; the roommate then picks a
 * username and password on the sign-in page.
 *   adminCreateInvitation   { token, roommate_id }                  -> { ok, account, invitation_code, invitation_link, expires_at }  (ADMIN)
 *   registerWithInvitation  { code, email, username, password }     -> { ok, session, viewer }                       (public)
 *
 * The code: 16 characters from the temporary-password alphabet (about 92 random bits from randomBytes_). The admin sees
 * it once; it is never stored or logged. INVITATIONS keeps one row per roommate with a keyed hash of the code
 * (HMAC-SHA256, key derived from PASSWORD_PEPPER, covering the environment, the roommate and the expiry), the expiry and
 * a count of wrong emails. A new invitation replaces the old one in the same row, and registering blanks the hash.
 *
 * The admin hands over the link (APP_URL?invite=<code>) or the bare code. The page opened from the link has the code filled
 * in; the person still enters their email, a username and a password, so the link alone creates nothing.
 *
 * Registering needs a live code, the email already registered for that roommate in ROOMMATES, and a free username. The
 * account is always ROOMMATE, with the same password policy and hashing as everywhere else. Every invitation problem
 * (unknown, expired, used or replaced code, wrong email, deactivated roommate, an account already there) gets the one
 * answer INVITATION_INVALID; a taken username is reported only once the code and email are right. Five wrong emails use
 * the code up, and registration attempts are limited per hour for the whole household.
 *
 * Races: the checks run under the script lock, the password is hashed without it, then under the lock again the very
 * same stored hash must still be there before the account is written and the hash blanked. Of two requests with one
 * code, only the first succeeds.
 */
const INVITATION_SETTINGS = {
  hours: 72,
  maxEmailAttempts: 5,
  perHour: 20, // registration attempts for the whole household, cached like the password-reset limits
};

function invitationInvalid_() {
  return appError_('INVITATION_INVALID', 'Invitation rejected.');
}

function invitationKey_() {
  return hmacSha256_(utf8Bytes_('chorenest-invitation-v1'), utf8Bytes_(getAuthSecrets_().pepper));
}

function invitationHash_(roommateId, expiresSeconds, code) {
  const input = ['invitation', getEnvironment_(), roommateId, expiresSeconds, code].join('|');
  // The prefix keeps a hash that starts with "-" from looking like a formula to Sheets.
  return 'i1.' + base64Url_(hmacSha256_(utf8Bytes_(input), invitationKey_()));
}

function isInvitationCodeFormat_(code) {
  return new RegExp('^[' + TEMP_PASSWORD_ALPHABET + ']{' + TEMP_PASSWORD_LENGTH + '}$').test(code);
}

function invitationAttempts_(row) {
  return typeof row.attempts === 'number' && row.attempts >= 0 ? Math.floor(row.attempts) : INVITATION_SETTINGS.maxEmailAttempts;
}

/**
 * Under the lock: { row, roommate, emailMatches } for the live invitation with this code, or null when there is none
 * or its roommate can no longer register (moved out, or got an account another way).
 */
function invitationTarget_(records, code, email, now) {
  const row = records.INVITATIONS.filter(function (candidate) {
    const expires = resetSeconds_(candidate.expires_at);
    return typeof candidate.token_hash === 'string' && candidate.token_hash !== '' && expires * 1000 > now.getTime() &&
      constantTimeEqual_(invitationHash_(candidate.roommate_id, expires, code), candidate.token_hash);
  })[0];
  const roommate = row ? findById_(records.ROOMMATES, row.roommate_id) : null;
  if (!roommate || roommate.active !== true || hasAccount_(roommate)) return null;
  return { row: row, roommate: roommate, emailMatches: String(roommate.email).toLowerCase() === email };
}

function assertUsernameFree_(roommates, username, roommateId) {
  if (usernameTaken_(roommates, username, roommateId)) throw appError_('USERNAME_TAKEN', 'Username taken. Nothing was changed.');
}

/** The personal sign-up link: this environment's APP_URL with the code. null without a valid APP_URL; the code still works by hand. */
function invitationLink_(code) {
  const appUrl = readTelegramConfig_().appUrl;
  return appUrl ? appUrl + (appUrl.indexOf('?') === -1 ? '?' : '&') + 'invite=' + code : null;
}

/** Browser API, ADMIN only. Replaces any earlier invitation of this roommate; nothing slow, so all of it runs under the lock. */
function adminCreateInvitation_(request) {
  return adminCall_(request, { roommate_id: 'id' }, function () {
    const code = generateTemporaryPassword_();
    return withAuthLock_(function () {
      const now = new Date();
      const records = SheetDb.listMany(['ROOMMATES', 'INVITATIONS']);
      const session = requireAdmin_(request, records.ROOMMATES);
      const roommate = accountTarget_(records.ROOMMATES, { roommateId: request.roommate_id }, 'create');
      const expiresSeconds = Math.round(now.getTime() / 1000) + INVITATION_SETTINGS.hours * 3600;
      const fields = {
        roommate_id: roommate.roommate_id,
        token_hash: invitationHash_(roommate.roommate_id, expiresSeconds, code),
        expires_at: new Date(expiresSeconds * 1000),
        attempts: 0,
      };
      const row = records.INVITATIONS.filter(function (candidate) {
        return candidate.roommate_id === roommate.roommate_id;
      })[0];
      if (row) SheetDb.update('INVITATIONS', row.invitation_id, fields);
      else SheetDb.insert('INVITATIONS', fields);
      console.log('Admin invited ' + roommate.member_code + '.');
      return {
        ok: true,
        account: viewOf_(roommate.roommate_id, session.roommateId),
        invitation_code: code,
        invitation_link: invitationLink_(code),
        expires_at: fields.expires_at.toISOString(),
      };
    });
  });
}

/** Browser API, no session. Signs the new roommate in on success. */
function registerWithInvitation_(request) {
  try {
    authRequest_(request, ['code', 'email', 'username', 'password']);
    const code = request.code.trim();
    const email = resetEmail_(request.email);
    const username = normalizeUsername_(request.username);
    if (!USERNAME_PATTERN.test(username)) throw invalidAccount_('The username must be 3-32 lower-case letters, digits, . _ or -, starting with a letter.');
    if (!isPlausiblePassword_(request.password)) throw appError_('PASSWORD_WEAK', 'Missing password.');
    assertPasswordPolicy_(request.password, username);
    const now = new Date();
    if (!resetCount_('register', INVITATION_SETTINGS.perHour, now)) throw appError_('REGISTRATION_RATE_LIMITED', 'Too many registration attempts.');
    if (!isInvitationCodeFormat_(code)) throw invitationInvalid_();

    // Expiry is judged by the clock at each locked step, not by the time the request arrived: waiting for the lock and
    // hashing the password can take long enough for the invitation to run out in between.
    const checked = withAuthLock_(function () {
      const records = SheetDb.listMany(['ROOMMATES', 'INVITATIONS']);
      const target = invitationTarget_(records, code, email, new Date());
      if (!target) return null;
      monitorMember_(target.roommate.roommate_id);
      if (!target.emailMatches) {
        const attempts = invitationAttempts_(target.row) + 1;
        const exhausted = attempts >= INVITATION_SETTINGS.maxEmailAttempts;
        SheetDb.update('INVITATIONS', target.row.invitation_id, exhausted ? { attempts: attempts, token_hash: '', expires_at: '' } : { attempts: attempts });
        return { exhausted: exhausted ? target.roommate.roommate_id : null };
      }
      assertUsernameFree_(records.ROOMMATES, username, target.roommate.roommate_id);
      return { roommateId: target.roommate.roommate_id, invitationId: target.row.invitation_id, tokenHash: target.row.token_hash };
    });
    // Outside the lock: recording writes to another spreadsheet.
    if (checked && checked.exhausted) monitorEvent_('invitation_attempts_exhausted', { outcome: 'error', error_code: 'INVITATION_INVALID', member_id: checked.exhausted });
    if (!checked || !checked.roommateId) throw invitationInvalid_();
    const passwordHash = hashPassword_(request.password); // slow, so outside the lock

    const result = withAuthLock_(function () {
      const signedUpAt = new Date();
      const records = SheetDb.listMany(['ROOMMATES', 'INVITATIONS']);
      const target = invitationTarget_(records, code, email, signedUpAt);
      // The very invitation checked above, still unused, for a roommate who still has no account.
      if (!target || !target.emailMatches || target.row.invitation_id !== checked.invitationId || target.row.token_hash !== checked.tokenHash) {
        throw invitationInvalid_();
      }
      assertUsernameFree_(records.ROOMMATES, username, target.roommate.roommate_id);
      const changes = Object.assign({ username: username, role: 'ROOMMATE', last_active_at: new Date(signedUpAt.getTime()) }, newPasswordChanges_(target.roommate, passwordHash));
      // The account first: if blanking the code then failed, the account already makes the code useless.
      writeAuthChanges_(target.roommate.roommate_id, changes);
      SheetDb.update('INVITATIONS', target.row.invitation_id, { token_hash: '', expires_at: '' });
      const account = Object.assign({}, target.roommate, changes);
      return {
        token: issueSessionToken_(account, signedUpAt),
        roommateId: account.roommate_id,
        name: account.name,
        role: account.role,
        mustChangePassword: false,
        expiresAt: new Date(signedUpAt.getTime() + AUTH_SETTINGS.sessionMaxDays * 24 * 60 * 60 * 1000),
      };
    });
    monitorEvent_('registration_completed', { member_id: result.roommateId });
    return sessionResponse_(result);
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}
