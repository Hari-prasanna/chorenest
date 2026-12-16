/**
 * Household feedback kept in the FEEDBACK sheet. Three browser APIs, all behind a session. Who writes is always the
 * signed-in roommate from the session, never a value from the page.
 *
 * What is stored: the roommate ID, a category, the message, the page it was sent from, the app version, a status and
 * times. Never a token, a password, a user agent, a URL or any other diagnostic: the page and the version are checked
 * against fixed words and a plain label. The message follows the text rules in TextRules.js: cleaned, 1-1000
 * characters, stored behind MESSAGE_PREFIX so Sheets never reads it as a formula, and always shown as text.
 *
 * Anyone signed in may submit. Only an ADMIN may list feedback or change its status, checked again under the script
 * lock before anything is written. Rows are never deleted.
 */
const FEEDBACK_DUPLICATE_WINDOW_MS = 60 * 1000; // the same text, category and page from the same roommate within this time is one report
const FEEDBACK_RATE_LIMIT = 5; // new reports per roommate ...
const FEEDBACK_RATE_WINDOW_MS = 10 * 60 * 1000; // ... in any ten minutes
const FEEDBACK_LIST_LIMIT = 200; // the newest this many are listed

/**
 * Browser API: { token, category, message, page, app_version } -> { ok: true, duplicate }. A second identical report
 * within FEEDBACK_DUPLICATE_WINDOW_MS (a double tap, or a retry after a lost answer) is not stored again and answers
 * duplicate: true. More than FEEDBACK_RATE_LIMIT new reports in FEEDBACK_RATE_WINDOW_MS are refused with
 * FEEDBACK_RATE_LIMITED; both are counted from the Sheet under the lock, so they hold across devices.
 */
function submitFeedback_(request) {
  return withVacationLock_(function () {
    feedbackShape_(request, { category: 'word', message: 'text', page: 'word', app_version: 'text' });
    const entry = {
      category: request.category,
      page: request.page,
      app_version: MESSAGE_PREFIX + request.app_version, // prefixed so Sheets keeps "1.2" or "1.1.0" as text, not a number or date
      message: MESSAGE_PREFIX + normalizeMessage_(request.message),
    };
    if (FEEDBACK_CATEGORIES.indexOf(entry.category) === -1 || FEEDBACK_PAGES.indexOf(entry.page) === -1 || !APP_VERSION_PATTERN.test(request.app_version)) {
      throw appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
    }
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'FEEDBACK']);
      const session = sessionOf_(request, records.ROOMMATES);
      const now = Date.now();
      const mine = records.FEEDBACK.filter(function (row) {
        return isFeedbackRow_(row) && row.roommate_id === session.roommateId && row.created_at.getTime() <= now;
      });
      const twin = mine.some(function (row) {
        return now - row.created_at.getTime() < FEEDBACK_DUPLICATE_WINDOW_MS && row.message === entry.message && row.category === entry.category && row.page === entry.page;
      });
      if (twin) return { ok: true, duplicate: true };
      const recent = mine.filter(function (row) {
        return now - row.created_at.getTime() < FEEDBACK_RATE_WINDOW_MS;
      }).length;
      if (recent >= FEEDBACK_RATE_LIMIT) throw appError_('FEEDBACK_RATE_LIMITED', 'Too much feedback in a short time.');
      try {
        SheetDb.insert('FEEDBACK', Object.assign({ roommate_id: session.roommateId, status: 'open' }, entry));
      } catch (error) {
        logError_(error);
        throw appError_('WRITE_FAILED', 'Could not save the feedback.');
      }
      return { ok: true, duplicate: false };
    };
  });
}

/**
 * Browser API, ADMIN only: { token } -> { ok: true, feedback }. The newest FEEDBACK_LIST_LIMIT reports, newest first:
 * { feedback_id, category, message, page, app_version, status, created_at, resolved_at, author: { roommate_id, name, avatar } }.
 * Never an email or anything else about the author.
 */
function adminListFeedback_(request) {
  return adminCall_(request, {}, function () {
    const records = SheetDb.listMany(['ROOMMATES', 'FEEDBACK']);
    requireAdmin_(request, records.ROOMMATES);
    const rows = records.FEEDBACK.filter(isFeedbackRow_).map(function (row, index) {
      return { row: row, index: index };
    }).sort(function (a, b) {
      return b.row.created_at.getTime() - a.row.created_at.getTime() || b.index - a.index;
    }).slice(0, FEEDBACK_LIST_LIMIT);
    return {
      ok: true,
      feedback: rows.map(function (item) {
        return feedbackToJson_(item.row, records.ROOMMATES);
      }),
    };
  });
}

/**
 * Browser API, ADMIN only: { token, feedback_id, status } -> { ok: true, feedback }. Sets a report to open or resolved
 * (resolved_at is set with the time, and cleared again on open). Setting the status it already has changes nothing.
 */
function adminSetFeedbackStatus_(request) {
  return withVacationLock_(function () {
    feedbackShape_(request, { feedback_id: 'id', status: 'word' });
    if (FEEDBACK_STATUSES.indexOf(request.status) === -1) throw appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'FEEDBACK']);
      requireAdmin_(request, records.ROOMMATES);
      const row = records.FEEDBACK.filter(function (candidate) {
        return isFeedbackRow_(candidate) && candidate.feedback_id === request.feedback_id;
      })[0];
      if (!row) throw appError_('FEEDBACK_NOT_FOUND', 'No such feedback.');
      let current = row;
      if (row.status !== request.status) {
        const changes = { status: request.status, resolved_at: request.status === 'resolved' ? new Date() : '' };
        try {
          SheetDb.update('FEEDBACK', row.feedback_id, changes);
        } catch (error) {
          logError_(error);
          throw appError_('WRITE_FAILED', 'Could not change the feedback.');
        }
        current = Object.assign({}, row, changes);
        console.log('Admin set feedback to ' + request.status + '.');
      }
      return { ok: true, feedback: feedbackToJson_(current, records.ROOMMATES) };
    };
  });
}

// ---------- helpers ----------

/**
 * Throws INVALID_REQUEST unless `request` is a plain object with a token and exactly these fields: 'text' (any string,
 * its own checks follow), 'word' (a short string) or 'id' (a row ID).
 */
function feedbackShape_(request, fields) {
  const names = Object.keys(fields);
  const valid = Boolean(request) && typeof request === 'object' && !Array.isArray(request) &&
    typeof request.token === 'string' && request.token.length <= MAX_TOKEN_LENGTH &&
    Object.keys(request).every(function (field) {
      return field === 'token' || names.indexOf(field) !== -1;
    }) && names.every(function (field) {
      const value = request[field];
      if (typeof value !== 'string') return false;
      if (fields[field] === 'id') return ID_PATTERN.test(value);
      if (fields[field] === 'word') return value.length <= 32;
      return true;
    });
  if (!valid) throw appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
}

/** A well-formed row: IDs, fixed words, text and a real creation time. Anything hand-edited into nonsense is ignored.
 * The version is metadata, not a gate: an unreadable one must not hide the report or take it out of the duplicate and rate checks. */
function isFeedbackRow_(row) {
  return typeof row.feedback_id === 'string' && row.feedback_id !== '' && typeof row.roommate_id === 'string' && row.roommate_id !== '' &&
    FEEDBACK_CATEGORIES.indexOf(row.category) !== -1 && FEEDBACK_PAGES.indexOf(row.page) !== -1 && FEEDBACK_STATUSES.indexOf(row.status) !== -1 &&
    typeof row.message === 'string' && row.message !== '' && isHistoryDate_(row.created_at);
}

/** The stored version, or '' when Sheets turned it into a number or date (or it was hand-edited): shown as unknown, never guessed. */
function feedbackVersion_(stored) {
  const version = typeof stored === 'string' ? decodeMessage_(stored) : '';
  return APP_VERSION_PATTERN.test(version) ? version : '';
}

function feedbackToJson_(row, roommates) {
  const author = roommates.filter(function (roommate) {
    return roommate.roommate_id === row.roommate_id;
  })[0];
  return {
    feedback_id: String(row.feedback_id),
    category: row.category,
    message: decodeMessage_(row.message),
    page: row.page,
    app_version: feedbackVersion_(row.app_version),
    status: row.status,
    created_at: row.created_at.toISOString(),
    resolved_at: isHistoryDate_(row.resolved_at) ? row.resolved_at.toISOString() : null,
    author: { roommate_id: row.roommate_id, name: author ? String(author.name) : null, avatar: author ? avatarOf_(author) : null },
  };
}
