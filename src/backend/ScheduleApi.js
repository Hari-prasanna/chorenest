const UPCOMING_TURN_COUNT = 3;
const ROTATION_SHEETS = ['ROOMMATES', 'ROTATION', 'CLEANING_LOGS', 'SWAPS', 'VACATIONS'];

// What the browser may learn about a failure. Details (sheet names, IDs, columns) stay in the server log.
const SETUP_PROBLEM = 'ChoreNest isn’t set up correctly.';
const PUBLIC_ERROR_MESSAGES = {
  CONFIG_INVALID: SETUP_PROBLEM,
  SPREADSHEET_UNAVAILABLE: SETUP_PROBLEM,
  DATABASE_NOT_SET_UP: SETUP_PROBLEM,
  DATABASE_ENVIRONMENT_MISMATCH: SETUP_PROBLEM,
  TIMEZONE_MISMATCH: SETUP_PROBLEM,
  SCHEMA_INVALID: SETUP_PROBLEM,
  UNAUTHENTICATED: 'Please sign in again.',
  PASSWORD_CHANGE_REQUIRED: 'Please choose a new password first.',
  FORBIDDEN: 'You don’t have access to that.',
  // One message for unknown usernames, wrong passwords and locked accounts, so none can be told apart.
  LOGIN_FAILED: 'Sign-in failed. Check your username and password. After several failed attempts, wait 15 minutes.',
  PASSWORD_WEAK: 'Choose a password of at least 10 characters that isn’t easy to guess.',
  PASSWORD_REUSED: 'Choose a password different from the current one.',
  TEMP_PASSWORD_EXPIRED: 'This temporary password has expired. Ask the app owner for a new one.',
  // Password recovery: one answer for a wrong, expired, used or unknown code, so none can be told apart.
  RESET_CODE_INVALID: 'That code isn’t right or has expired. Check it, or ask for a new one.',
  RESET_RATE_LIMITED: 'Too many reset requests. Try again in an hour.',
  RESET_UNAVAILABLE: 'Password recovery isn’t available. Ask an admin for a temporary password.',
  // Registration: one answer for a wrong, expired, used or unknown invitation and a wrong email, so none can be told apart.
  INVITATION_INVALID: 'That invitation code or email isn’t right, or the invitation has expired. Check both, or ask an admin for a new invitation.',
  REGISTRATION_RATE_LIMITED: 'Too many sign-up attempts. Try again in an hour.',
  SWAP_SELF: 'Pick another roommate’s turn to swap with.',
  SWAP_TURN_NOT_FOUND: 'One of those turns isn’t on the schedule any more.',
  SWAP_TURN_STARTED: 'That weekend has already started, so the turn can’t be swapped.',
  SWAP_TURN_TAKEN: 'One of those turns is already part of another swap.',
  SWAP_PARTNER_UNAVAILABLE: 'One of you is away or inactive that weekend.',
  SWAP_NOT_FOUND: 'That swap request isn’t there any more.',
  SWAP_NOT_YOURS: 'That swap request isn’t yours to change.',
  SWAP_NOT_PENDING: 'That swap request was already answered or cancelled.',
  SWAP_STALE: 'The schedule changed, so this swap no longer fits. It stays open until it is declined or cancelled.',
  // Admin section: fixed explanations; the details stay in the server log.
  ROOMMATE_INVALID: 'Check the name, email and Telegram name: one of them isn’t valid.',
  ONBOARDING_INVALID: 'Check the details: something isn’t valid.',
  ONBOARDING_DUPLICATE: 'That email already belongs to a roommate in the rotation.',
  ONBOARDING_INCOMPLETE: 'The roommate was added, but without a rotation position. Ask the app owner to check the Sheet.',
  ACCOUNT_INVALID: 'Check the username: 3-32 lower-case letters, digits, dots, dashes or underscores, starting with a letter.',
  ACCOUNT_EXISTS: 'This roommate already has an account. Issue a new temporary password instead.',
  ACCOUNT_MISSING: 'This roommate has no account yet. Create one first.',
  USERNAME_TAKEN: 'That username is already taken. Choose another one.',
  SELF_CHANGE: 'You can’t do that to your own account here. Use Sign out in your profile instead.',
  LAST_ADMIN: 'ChoreNest always needs at least one admin who can sign in.',
  PASSWORD_CHANGE_FAILED: 'Your current password is wrong, or there were too many attempts. Wait 15 minutes and try again.',
  ROTATION_EMPTY: 'There is no rotation yet.',
  ROTATION_DATA_INVALID: 'The rotation data needs attention.',
  INVALID_REQUEST: 'That request wasn’t valid, so nothing was saved.',
  BUSY: 'Someone else is saving right now. Please try again in a moment.',
  NOT_YOUR_TURN: 'It isn’t your turn to clean right now.',
  STALE_TURN: 'The schedule changed since you loaded it.',
  ALREADY_RECORDED: 'This turn was already marked as done.',
  TURN_NOT_OPEN: 'This turn isn’t open yet.',
  WRITE_FAILED: 'We couldn’t save that. Nothing was recorded, so you can try again.',
  UNKNOWN_ROOMMATE: 'That roommate isn’t on the list.',
  VACATION_DATES_INVALID: 'Pick a first day away and a first day back that are real dates.',
  VACATION_IN_PAST: 'The first day away can’t be in the past.',
  VACATION_ORDER: 'The first day back must be after the first day away.',
  VACATION_TOO_LONG: 'A vacation can last at most 120 days. Please split longer ones.',
  VACATION_TOO_FAR: 'A vacation can start at most a year ahead.',
  VACATION_OVERLAP: 'There is already a vacation on those dates.',
  VACATION_LIMIT: 'Too many vacations are planned. Delete one first.',
  VACATION_NOT_FOUND: 'That vacation isn’t there any more.',
  RECORD_NOT_FOUND: 'That vacation isn’t there any more.',
  NOT_YOUR_VACATION: 'That vacation belongs to someone else.',
  VACATION_STARTED: 'A vacation that has started can’t be cancelled here.',
  VACATION_IN_USE: 'This vacation already skipped a turn, so it stays on record and can’t be deleted.',
  VACATION_DELETE_CONFLICT: 'Deleting this vacation would change the current cleaning turn, so it stays. Ask the app owner if it must go.',
  VACATION_CHANGED: 'This vacation changed since you loaded it. Here’s the latest.',
  VACATION_ENDED: 'This vacation is over, so it can’t be changed.',
  VACATION_START_LOCKED: 'A vacation that has started keeps its first day away.',
  VACATION_BACK_IN_PAST: 'The first day back can’t be in the past.',
  VACATION_NOT_STARTED: 'This vacation hasn’t started yet. Edit or delete it instead.',
  VACATION_JUST_STARTED: 'This vacation started today, so it can’t end today. Ask the app owner to remove it.',
  VACATION_SKIP_RECORDED: 'A turn was already skipped for this vacation, and the new dates no longer cover it. Ask the app owner to change it.',
  VACATION_TURN_CONFLICT: 'This change would affect the current cleaning turn, so it can’t be made here. Ask the app owner to sort it out.',
  MESSAGE_EMPTY: 'Write something first.',
  MESSAGE_TOO_LONG: 'That message is too long. Keep it under 1000 characters.',
  RENT_MONTH_INVALID: 'Choose a rent month that is not too far in the past or the future.',
  RENT_AMOUNT_INVALID: 'Enter an amount from 0.01 to 10,000.00 euros.',
  RENT_RATE_LIMITED: 'You’ve sent a lot of payments just now. Wait a few minutes, then try again.',
  RENT_NOT_FOUND: 'That payment isn’t there any more.',
  RENT_STATUS_INVALID: 'Choose one of the rent statuses.',
  RENT_PAUSE_INVALID: 'Choose a pause date after today and within a year. A month that needs an update has no pause date.',
  RENT_RECENTLY_CANCELLED: 'You cancelled that payment a moment ago. Wait a minute, then press Send to send it as a new payment.',
  RENT_ALREADY_ACKNOWLEDGED: 'That payment was acknowledged, so it can’t be cancelled.',
  RENT_CANCEL_EXPIRED: 'A payment can only be cancelled within 24 hours of sending it.',
  RENT_SUBMISSION_USED: 'Your earlier payment was saved, so this one wasn’t sent. Check the list, then send it again.',
  FEEDBACK_RATE_LIMITED: 'You’ve sent a lot of feedback just now. Wait a few minutes, then try again.',
  FEEDBACK_NOT_FOUND: 'That feedback isn’t there any more.',
  CLEANING_NOT_FOUND: 'That cleaning isn’t on record.',
  NOT_YOUR_CLEANING: 'Only the roommate who did this cleaning can add its photo.',
  PHOTO_INVALID: 'Choose a JPEG photo of at most 500 KB.',
  PHOTO_EXISTS: 'This cleaning already has a photo. Delete it first to add another.',
  PHOTO_NOT_FOUND: 'There’s no photo for this cleaning.',
  PHOTO_NOT_YOURS: 'Only the roommate who added this photo, or an admin, can delete it.',
  PHOTO_NOT_CONFIGURED: 'Photos aren’t set up yet. Ask the app owner.',
  PHOTO_UPLOAD_FAILED: 'The photo couldn’t be saved. Your cleaning is still recorded, so you can try the photo again.',
  PHOTO_STORAGE_FAILED: 'Photos are unavailable right now. Try again later.',
  TELEGRAM_NOT_CONFIGURED: 'Telegram isn’t set up for this app yet. Ask the app owner.',
  TELEGRAM_UNAVAILABLE: 'We couldn’t reach Telegram. Try again in a moment.',
  TELEGRAM_CHAT_IN_USE: 'That Telegram chat is already connected to another roommate.',
  TELEGRAM_CODE_INVALID: 'That code isn’t right. Check the message from the bot and try again.',
  TELEGRAM_CODE_EXPIRED: 'That code has expired or was used up. Start the connection again to get a new one.',
  TELEGRAM_CHAT_INVALID: 'Telegram doesn’t know that private chat. The person must open the ChoreNest bot and press Start first.',
  INTERNAL_ERROR: 'Something went wrong. Try again later.',
};

/**
 * Browser API (google.script.run): the current cleaning turn and the next few, read-only.
 * Request: { token }. Returns { ok: true, viewer, generated_at, current, upcoming, roommates, vacations? } or
 * { ok: false, error: { code, message } } (with `viewer` when only the rotation data is the problem).
 * `viewer` is the signed-in roommate from the session; `roommates` lists active roommates' names and chosen avatars for display.
 * `vacations` is the listVacations list, left out when it cannot be worked out.
 * Dates are ISO strings because google.script.run cannot return Date objects.
 */
function getRotationSchedule_(request) {
  let records;
  let viewer;
  try {
    authRequest_(request, ['token']);
    records = SheetDb.listMany(ROTATION_SHEETS);
    viewer = viewerOf_(sessionOf_(request, records.ROOMMATES));
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }

  try {
    let data = toRotationData_(records);
    const ignored = ignoredVacationRows_(data);
    if (ignored.length) console.error('Ignoring vacation rows that are not dates or return before they start: ' + ignored.join(', '));
    // Ordinary loads stay lock-free; only a due vacation skip takes the lock, then the page shows the result.
    if (planVacationSkip_(data, new Date())) {
      applyVacationSkips_();
      records = SheetDb.listMany(ROTATION_SHEETS);
      data = toRotationData_(records);
    }
    const now = new Date();
    const current = getCurrentTurn_(data, now);
    const upcoming = previewTurns_(data, now, UPCOMING_TURN_COUNT + 1).slice(1);
    const names = {};
    data.roommates.forEach(function (roommate) {
      names[roommate.roommate_id] = String(roommate.name);
    });

    const roommates = data.roommates
      .filter(function (roommate) {
        return roommate.active === true;
      })
      .map(function (roommate) {
        return { roommate_id: roommate.roommate_id, name: names[roommate.roommate_id], avatar: avatarOf_(roommate) };
      })
      .sort(function (a, b) {
        return a.name.localeCompare(b.name);
      });

    const currentJson = turnToJson_(current, names);
    currentJson.status = current.status;
    // Who's away comes with the schedule, from the same reading and after any skip, so startup needs one request.
    // If it cannot be worked out, the field is left out and the page calls listVacations itself.
    let vacations;
    try {
      vacations = vacationList_(records, now);
    } catch (error) {
      logError_(error);
    }
    const result = {
      ok: true,
      viewer: viewer,
      generated_at: now.toISOString(),
      current: currentJson,
      upcoming: upcoming.map(function (turn) {
        return turnToJson_(turn, names);
      }),
      roommates: roommates,
    };
    if (vacations) result.vacations = vacations;
    return result;
  } catch (error) {
    // The engine only throws because of the data it was given.
    return Object.assign(apiError_(error, 'ROTATION_DATA_INVALID'), { viewer: viewer });
  }
}

/** The engine's input, from the records of ROTATION_SHEETS. */
function toRotationData_(records) {
  return {
    roommates: records.ROOMMATES,
    rotation: records.ROTATION,
    logs: records.CLEANING_LOGS,
    swaps: records.SWAPS,
    vacations: records.VACATIONS.filter(function (row) {
      return !isCancelled_(row);
    }),
  };
}

/** A turn with names instead of emails and ISO strings instead of Dates. */
function turnToJson_(turn, names) {
  const person = function (roommateId) {
    return { roommate_id: roommateId, name: names[roommateId] || null };
  };
  return {
    rotation_id: turn.rotation_id,
    owner: person(turn.owner_id),
    assignee: person(turn.assignee_id),
    swap_id: turn.swap_id,
    skipped: turn.skipped_ids.map(person),
    vacation_conflict_id: turn.vacation_conflict_id,
    opens_at: turn.opens_at.toISOString(),
    weekend_starts_at: turn.weekend_starts_at.toISOString(),
    due_at: turn.due_at.toISOString(),
  };
}

/**
 * TEMPORARY, DEV only (remove with frontend/Diagnostics.html): why a session was refused, from the fixed list in
 * unauthenticated_ ("expired", "inactive", "revoked", ...). Never set in PROD, never anything but that list.
 */
function devRefusalReason_(error, code) {
  try {
    if (code !== 'UNAUTHENTICATED' || getEnvironment_() !== 'DEV') return '';
    const reason = String((error && error.message) || '').replace(/^Session rejected: /, '').replace(/\.$/, '');
    return /^[a-z ]{1,30}$/.test(reason.toLowerCase()) ? reason.toLowerCase() : 'other';
  } catch (failure) {
    return '';
  }
}

/** An error response with a fixed public message. Unknown codes become the fallback code, so nothing leaks. */
function apiError_(error, fallbackCode) {
  const known = Boolean(error) && Object.prototype.hasOwnProperty.call(PUBLIC_ERROR_MESSAGES, error.code);
  const code = known ? error.code : fallbackCode;
  monitorError_(error, code, known);
  // The code first, so the log can be searched by it; the request ID ties this line to the API's structured record.
  try {
    console.error('API error ' + code + (known ? '' : ' (unexpected)') + ': request ' + monitorRequestId_() + ' ' + monitorText_(error && error.message, MONITOR_DETAIL_LIMIT));
  } catch (loggingFailure) {
    // a log that cannot be written must not change the answer
  }
  const failure = { ok: false, error: { code: code, message: PUBLIC_ERROR_MESSAGES[code] } };
  // A server fault carries the request's reference, so a visitor can quote it and the log can be searched by it.
  const reference = monitorFaultReference_(code);
  if (reference) failure.error.request_id = reference;
  const reason = devRefusalReason_(error, code);
  if (reason) failure.error.reason = reason;
  return failure;
}
