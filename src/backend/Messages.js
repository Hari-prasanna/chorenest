/**
 * House Talk: a plain-text household chat kept in the MESSAGES sheet. Three browser APIs, all behind a session.
 * Who writes or deletes is always the signed-in roommate from the session, never a value from the page.
 *
 * Text rules. A message is plain text of 1-1000 characters (counted as Unicode characters). It is normalised first:
 * line breaks become \n, tabs become spaces, control, zero-width and bidirectional-override characters are removed,
 * and surrounding whitespace is trimmed. The API returns it verbatim as a JSON string, never as HTML: the page must
 * show it as text (escapeHtml), which is what makes it safe against script injection.
 *
 * Storage. Every message is stored with a leading MESSAGE_PREFIX (a zero-width space) and the prefix is removed on
 * read. Sheets would otherwise read "=1+1" as a formula and "007" or "1/2" as a number or a date; a text that starts with
 * the prefix is none of those, so the Sheet always keeps exactly what was typed. Input never contains the prefix itself,
 * so the encoding is unambiguous.
 */
const MESSAGE_PAGE_SIZE = 30;
const MESSAGE_MAX_CHARS = 1000;
const MESSAGE_MAX_INPUT_LENGTH = 8000; // anything longer is refused before it is even processed
const MESSAGE_DUPLICATE_WINDOW_MS = 15 * 1000; // the same text from the same roommate within this time is one message
const MESSAGE_RATE_LIMIT = 10; // new messages per roommate ...
const MESSAGE_RATE_WINDOW_MS = 60 * 1000; // ... in any one minute (deleted messages still count)
// Characters that never belong in a chat message: C0/C1 controls (except the line break), zero-width and joiner marks,
// bidirectional embeddings, overrides and isolates (used to disguise text), and the byte order mark. The one exception is
// the zero-width joiner (U+200D) that glues emoji into one picture (a family, a profession, a rainbow flag): it is kept
// only straight after an emoji (with its optional variation selector or skin tone) and straight before another emoji, so
// it cannot hide anywhere else. Variation selectors (U+FE0F) and skin tones are ordinary characters and stay.
const MESSAGE_CLEANER = /(\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]*\u200d)(?=\p{Extended_Pictographic})|[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;

/**
 * Browser API: { token, text } -> { ok: true, duplicate, message }. Sends one message as the signed-in roommate. A
 * second identical message from the same roommate within MESSAGE_DUPLICATE_WINDOW_MS (a double tap, or a retry after a
 * lost answer) is not stored again: the answer is the first message with duplicate: true. A roommate can store at most
 * MESSAGE_RATE_LIMIT new messages per MESSAGE_RATE_WINDOW_MS; the next is refused with MESSAGE_RATE_LIMITED and writes
 * nothing. The limit is counted from the Sheet under the lock, so it holds across devices and simultaneous requests.
 * message: { message_id, text, created_at, author: { roommate_id, name, avatar, active }, is_yours, can_delete }.
 * A new message may be announced in Telegram (ChatNotify.js, opt-in); that never changes this answer.
 */
function sendMessage_(request) {
  const result = withMessageLock_(function () {
    messageRequest_(request, ['token', 'text']);
    const text = normalizeMessage_(request.text);
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'MESSAGES']);
      const session = sessionOf_(request, records.ROOMMATES);
      const now = new Date();
      const stored = MESSAGE_PREFIX + text;
      const twin = records.MESSAGES.filter(function (row) {
        return isMessageRow_(row) && row.roommate_id === session.roommateId && !isMessageDeleted_(row) && row.message_text === stored &&
          now.getTime() - row.created_at.getTime() >= 0 && now.getTime() - row.created_at.getTime() < MESSAGE_DUPLICATE_WINDOW_MS;
      })[0];
      if (twin) return { ok: true, duplicate: true, message: messageToJson_(twin, records.ROOMMATES, session.roommateId) };
      const recent = records.MESSAGES.filter(function (row) {
        return isMessageRow_(row) && row.roommate_id === session.roommateId && now.getTime() - row.created_at.getTime() < MESSAGE_RATE_WINDOW_MS &&
          row.created_at.getTime() <= now.getTime();
      }).length;
      if (recent >= MESSAGE_RATE_LIMIT) throw appError_('MESSAGE_RATE_LIMITED', 'Too many messages in a minute.');

      let row;
      try {
        row = SheetDb.insert('MESSAGES', { roommate_id: session.roommateId, message_text: stored });
      } catch (error) {
        logError_(error);
        throw appError_('WRITE_FAILED', 'Could not save the message.');
      }
      return { ok: true, duplicate: false, message: messageToJson_(row, records.ROOMMATES, session.roommateId) };
    };
  });
  // Stored and the lock is released: only now may Telegram be told, and never for a duplicate or a refusal.
  if (result && result.ok === true && result.duplicate === false) notifyChatMessage_(result.message);
  return result;
}

/**
 * Browser API, read-only: { token, before? } -> { ok, messages, next_cursor }. Without `before`, the latest
 * MESSAGE_PAGE_SIZE messages; with `before` (a next_cursor from an earlier answer), the MESSAGE_PAGE_SIZE messages
 * older than that one. `messages` is oldest first, deleted messages are left out, and next_cursor is null when nothing
 * older remains. A cursor is a message_id, so new messages arriving meanwhile never shift a page.
 */
function listMessages_(request) {
  try {
    messageRequest_(request, ['token'], ['before']);
    if (request.before !== undefined && !ID_PATTERN.test(asText_(request.before))) throw appError_('INVALID_REQUEST', 'That request wasn’t valid.');
    const records = SheetDb.listMany(['ROOMMATES', 'MESSAGES']);
    const session = sessionOf_(request, records.ROOMMATES);
    const ordered = orderedMessages_(records.MESSAGES);
    let older = ordered;
    if (request.before !== undefined) {
      const position = ordered.findIndex(function (row) {
        return row.message_id === request.before;
      });
      if (position === -1) throw appError_('INVALID_REQUEST', 'Unknown cursor.');
      older = ordered.slice(0, position);
    }
    older = older.filter(function (row) {
      return !isMessageDeleted_(row);
    });
    const page = older.slice(-MESSAGE_PAGE_SIZE);
    return {
      ok: true,
      messages: page.map(function (row) {
        return messageToJson_(row, records.ROOMMATES, session.roommateId);
      }),
      next_cursor: older.length > page.length ? page[0].message_id : null,
    };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/**
 * Browser API: { token, message_id } -> { ok: true }. Soft-deletes your own message: the row keeps its text and gets a
 * deleted_at time, and the message disappears from every list. Deleting one that is already deleted is fine (a double
 * tap). Nobody can delete someone else's message, admins included.
 */
function deleteMessage_(request) {
  return withMessageLock_(function () {
    messageRequest_(request, ['token', 'message_id']);
    if (!ID_PATTERN.test(asText_(request.message_id))) throw appError_('INVALID_REQUEST', 'That request wasn’t valid.');
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'MESSAGES']);
      const session = sessionOf_(request, records.ROOMMATES);
      const row = records.MESSAGES.filter(function (candidate) {
        return isMessageRow_(candidate) && candidate.message_id === request.message_id;
      })[0];
      if (!row) throw appError_('MESSAGE_NOT_FOUND', 'No such message.');
      if (row.roommate_id !== session.roommateId) throw appError_('MESSAGE_NOT_YOURS', 'Only the author can delete a message.');
      if (isMessageDeleted_(row)) return { ok: true };
      try {
        SheetDb.update('MESSAGES', row.message_id, { deleted_at: new Date() });
      } catch (error) {
        logError_(error);
        throw appError_('WRITE_FAILED', 'Could not delete the message.');
      }
      return { ok: true };
    };
  });
}

// ---------- helpers ----------

/** Parses before locking, then runs the returned function under the script lock (same pattern as vacations). */
function withMessageLock_(prepare) {
  return withVacationLock_(prepare);
}

/** A plain object with exactly the required fields (and optionally the optional ones); the token must be text. */
function messageRequest_(request, required, optional) {
  const allowed = required.concat(optional || []);
  const valid = Boolean(request) && typeof request === 'object' && !Array.isArray(request) &&
    Object.keys(request).every(function (field) {
      return allowed.indexOf(field) !== -1;
    }) && required.every(function (field) {
      return Object.prototype.hasOwnProperty.call(request, field);
    }) && typeof request.token === 'string' && request.token.length <= MAX_TOKEN_LENGTH;
  if (!valid) throw appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
}

/** The cleaned message text, or MESSAGE_EMPTY / MESSAGE_TOO_LONG. Anything that is not text is an invalid request. */
function normalizeMessage_(value) {
  if (typeof value !== 'string' || value.length > MESSAGE_MAX_INPUT_LENGTH) {
    throw appError_(typeof value === 'string' ? 'MESSAGE_TOO_LONG' : 'INVALID_REQUEST', 'Not usable message text.');
  }
  const text = value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(MESSAGE_CLEANER, function (match, joinedEmoji) {
    return joinedEmoji || '';
  }).trim();
  if (!text) throw appError_('MESSAGE_EMPTY', 'The message is empty.');
  if (Array.from(text).length > MESSAGE_MAX_CHARS) throw appError_('MESSAGE_TOO_LONG', 'The message is too long.');
  return text;
}

function isMessageDeleted_(row) {
  return row.deleted_at !== '' && row.deleted_at !== null && row.deleted_at !== undefined;
}

/** A well-formed row: IDs, text and a real creation time. Anything hand-edited into nonsense is ignored. */
function isMessageRow_(row) {
  return typeof row.message_id === 'string' && row.message_id !== '' && typeof row.roommate_id === 'string' && row.roommate_id !== '' &&
    typeof row.message_text === 'string' && row.message_text !== '' && isHistoryDate_(row.created_at);
}

/** Well-formed rows, oldest first: by creation time, then by position in the sheet. */
function orderedMessages_(rows) {
  return rows.map(function (row, index) {
    return { row: row, index: index };
  }).filter(function (item) {
    return isMessageRow_(item.row);
  }).sort(function (a, b) {
    return a.row.created_at.getTime() - b.row.created_at.getTime() || a.index - b.index;
  }).map(function (item) {
    return item.row;
  });
}

function decodeMessage_(stored) {
  return stored.charAt(0) === MESSAGE_PREFIX ? stored.slice(1) : stored; // a row typed by hand has no prefix
}

function messageToJson_(row, roommates, viewerId) {
  const author = roommates.filter(function (roommate) {
    return roommate.roommate_id === row.roommate_id;
  })[0];
  const yours = row.roommate_id === viewerId;
  return {
    message_id: String(row.message_id),
    text: decodeMessage_(row.message_text),
    created_at: row.created_at.toISOString(),
    author: { roommate_id: row.roommate_id, name: author ? String(author.name) : null, avatar: author ? avatarOf_(author) : null, active: Boolean(author) && author.active === true },
    is_yours: yours,
    can_delete: yours,
  };
}
