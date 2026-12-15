/**
 * Rent payments kept in the RENT_PAYMENTS sheet. Four browser APIs, all behind a session. Who pays or acknowledges is
 * always the signed-in roommate from the session, never a value from the page (a request with a roommate field is
 * refused as invalid).
 *
 * A payment is one submission: a rent month (YYYY-MM), an amount in whole euro cents and an optional comment. A month can
 * have several partial payments. Status: pending -> acknowledged (only by the collecting admin) or pending -> cancelled
 * (only by the payer). An acknowledged payment never changes again, and rows are never deleted.
 *
 * The collecting admin is the ADMIN whose member code is in the RENT_COLLECTOR_MEMBER_CODE Script Property, checked
 * against the Sheet on every call. Payments are visible to their payer and to the collecting admin, nobody else.
 *
 * Stored text starts with MESSAGE_PREFIX (month and comment), so Sheets never reads it as a formula, number or date.
 * Comments follow the text rules in TextRules.js and are always shown as text.
 */
const RENT_COLLECTOR_PROPERTY = 'RENT_COLLECTOR_MEMBER_CODE';
const RENT_DUPLICATE_WINDOW_MS = 60 * 1000; // the same month, amount and comment from the same payer within this time is one payment
const RENT_RATE_LIMIT = 10; // new payments per roommate ...
const RENT_RATE_WINDOW_MS = 10 * 60 * 1000; // ... in any ten minutes (cancelled ones still count)
const RENT_MONTHS_BACK = 24; // a month may be at most this far before the current Berlin month ...
const RENT_MONTHS_AHEAD = 12; // ... and at most this far after it
const RENT_PAUSE_MAX_DAYS = 366; // a reminder pause may reach at most this many days ahead

/**
 * Browser API: { token, month, amount_cents, comment? } -> { ok: true, duplicate, payment }. month is "YYYY-MM",
 * amount_cents a whole number from 1 to RENT_MAX_CENTS, comment optional text. A second identical submission within
 * RENT_DUPLICATE_WINDOW_MS (a double tap, or a retry after a lost answer) is not stored again: the answer is the first
 * payment with duplicate: true, or RENT_RECENTLY_CANCELLED when that payment was cancelled in the meantime. More than RENT_RATE_LIMIT new payments in RENT_RATE_WINDOW_MS are refused with
 * RENT_RATE_LIMITED; both are counted from the Sheet under the lock. Refused with RENT_NOT_CONFIGURED while no collecting
 * admin is set, because nobody could acknowledge the payment.
 * payment: see rentToJson_.
 */
function submitRentPayment_(request) {
  let notice = null; // sent after the lock is released, and only for a payment that was just stored
  const result = withVacationLock_(function () {
    rentRequest_(request, { month: 'month', amount_cents: 'cents', comment: 'optionalText' });
    const comment = request.comment === undefined || request.comment.trim() === '' ? '' : normalizeMessage_(request.comment);
    const entry = {
      month: MESSAGE_PREFIX + request.month,
      amount_cents: request.amount_cents,
      comment: comment === '' ? '' : MESSAGE_PREFIX + comment,
    };
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'RENT_PAYMENTS']);
      const session = sessionOf_(request, records.ROOMMATES);
      const now = Date.now();
      assertRentMonthInRange_(request.month, now);
      if (!rentCollector_(records.ROOMMATES)) throw appError_('RENT_NOT_CONFIGURED', 'No collecting admin is set.');
      const mine = records.RENT_PAYMENTS.filter(function (row) {
        return isRentRow_(row) && row.roommate_id === session.roommateId && row.created_at.getTime() <= now;
      });
      const twins = mine.filter(function (row) {
        return now - row.created_at.getTime() < RENT_DUPLICATE_WINDOW_MS && row.month === entry.month &&
          row.amount_cents === entry.amount_cents && String(row.comment || '') === entry.comment;
      });
      const twin = twins.filter(function (row) {
        return row.status !== 'cancelled';
      })[0];
      if (twin) return { ok: true, duplicate: true, payment: rentToJson_(twin, records.ROOMMATES, session.roommateId, false) };
      // The same payment that was just cancelled is still a duplicate. It is not stored and not reported as a new payment.
      if (twins.length) throw appError_('RENT_RECENTLY_CANCELLED', 'The same payment was cancelled a moment ago.');
      const recent = mine.filter(function (row) {
        return now - row.created_at.getTime() < RENT_RATE_WINDOW_MS;
      }).length;
      if (recent >= RENT_RATE_LIMIT) throw appError_('RENT_RATE_LIMITED', 'Too many payments in a short time.');
      const stored = rentWrite_(function () {
        return SheetDb.insert('RENT_PAYMENTS', Object.assign({ roommate_id: session.roommateId, status: 'pending' }, entry));
      }, 'Could not save the payment.');
      notice = { payment: stored, roommates: records.ROOMMATES };
      return { ok: true, duplicate: false, payment: rentToJson_(stored, records.ROOMMATES, session.roommateId, false) };
    };
  });
  if (notice) notifyRentPayment_('reported', notice.payment, notice.roommates);
  return result;
}

/**
 * Browser API: { token, month? } -> { ok: true, is_collector, payments }. The signed-in roommate's own payments, or for
 * the collecting admin everyone's, newest first, optionally only one month ("YYYY-MM"). The list is never cut off: the
 * page adds up the monthly totals and the pending inbox from it, so a missing payment would show a wrong total.
 * is_collector tells the page whether acknowledging is on offer; the server checks it again on every acknowledgement.
 */
function listRentPayments_(request) {
  try {
    rentRequest_(request, { month: 'optionalMonth' });
    const records = SheetDb.listMany(['ROOMMATES', 'RENT_PAYMENTS']);
    const actor = rentActor_(request, records.ROOMMATES);
    const rows = records.RENT_PAYMENTS.filter(function (row) {
      return isRentRow_(row) && (actor.isCollector || row.roommate_id === actor.session.roommateId) &&
        (request.month === undefined || decodeMessage_(row.month) === request.month);
    }).map(function (row, index) {
      return { row: row, index: index };
    }).sort(function (a, b) {
      return b.row.created_at.getTime() - a.row.created_at.getTime() || b.index - a.index;
    });
    return {
      ok: true,
      is_collector: actor.isCollector,
      payments: rows.map(function (item) {
        return rentToJson_(item.row, records.ROOMMATES, actor.session.roommateId, actor.isCollector);
      }),
    };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/**
 * Browser API: { token, payment_id } -> { ok: true, payment }. The payer cancels their own pending payment. Cancelling
 * a cancelled payment changes nothing. An acknowledged payment is refused with RENT_ALREADY_ACKNOWLEDGED. Someone
 * else's payment looks like one that does not exist.
 */
function cancelRentPayment_(request) {
  return withVacationLock_(function () {
    rentRequest_(request, { payment_id: 'id' });
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'RENT_PAYMENTS']);
      const session = sessionOf_(request, records.ROOMMATES);
      const row = rentRowOf_(records, request.payment_id, session.roommateId);
      if (row.status === 'acknowledged') throw appError_('RENT_ALREADY_ACKNOWLEDGED', 'Already acknowledged.');
      let current = row;
      if (row.status === 'pending') {
        const changes = { status: 'cancelled', cancelled_at: new Date() };
        rentUpdate_(row.payment_id, changes);
        current = Object.assign({}, row, changes);
      }
      return { ok: true, payment: rentToJson_(current, records.ROOMMATES, session.roommateId, false) };
    };
  });
}

/**
 * Browser API, collecting admin only: { token, payment_id } -> { ok: true, payment }. Marks a pending payment as
 * received (acknowledged_by and acknowledged_at are set from the session and the clock). Acknowledging an acknowledged
 * payment changes nothing; a cancelled one is refused with RENT_CANCELLED. Any other roommate, an admin who is not the
 * collector included, is refused with FORBIDDEN.
 */
function adminAcknowledgeRentPayment_(request) {
  let notice = null; // sent after the lock is released, and only when this call changed the payment
  const result = withVacationLock_(function () {
    rentRequest_(request, { payment_id: 'id' });
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'RENT_PAYMENTS']);
      const session = requireAdmin_(request, records.ROOMMATES);
      const collector = rentCollector_(records.ROOMMATES);
      if (!collector || collector.roommate_id !== session.roommateId) throw appError_('FORBIDDEN', 'Not the collecting admin.');
      const row = rentRowOf_(records, request.payment_id, null);
      if (row.status === 'cancelled') throw appError_('RENT_CANCELLED', 'Already cancelled.');
      let current = row;
      if (row.status === 'pending') {
        const changes = { status: 'acknowledged', acknowledged_by: session.roommateId, acknowledged_at: new Date() };
        rentUpdate_(row.payment_id, changes);
        current = Object.assign({}, row, changes);
        console.log('Collecting admin acknowledged a rent payment.');
        notice = { payment: current, roommates: records.ROOMMATES };
      }
      return { ok: true, payment: rentToJson_(current, records.ROOMMATES, session.roommateId, true) };
    };
  });
  if (notice) notifyRentPayment_('acknowledged', notice.payment, notice.roommates);
  return result;
}

/**
 * Browser API: { token, month, status, pause_until?, comment? } -> { ok: true, rent_status }. The signed-in roommate says
 * how their rent for one month stands (any state in RENT_STATUS_STATES; update_needed is the default and means reminders
 * stay on). For any other state, pause_until ("YYYY-MM-DD", after today and at most RENT_PAUSE_MAX_DAYS ahead, Berlin)
 * pauses reminders until that day; without it reminders stop for the month. update_needed takes no pause_until.
 * There is at most one row per roommate and month, rewritten in place; repeating a request changes nothing, and update_needed
 * with no comment on a month without a row stores nothing. Each month starts independently. Only the roommate's own status
 * can be set (the session decides who), and no payment is created, acknowledged or changed here.
 * rent_status: see rentStatusToJson_.
 */
function setRentStatus_(request) {
  return withVacationLock_(function () {
    rentRequest_(request, { month: 'month', status: 'state', pause_until: 'optionalDay', comment: 'optionalText' });
    if (RENT_STATUS_STATES.indexOf(request.status) === -1) throw appError_('RENT_STATUS_INVALID', 'Not a rent status.');
    const pauseDay = request.pause_until === undefined ? null : parseDay_(request.pause_until);
    if (request.pause_until !== undefined && (pauseDay === null || request.status === 'update_needed')) throw appError_('RENT_PAUSE_INVALID', 'Not a usable pause date.');
    const comment = request.comment === undefined || request.comment.trim() === '' ? '' : normalizeMessage_(request.comment);
    const wanted = {
      status: request.status,
      pause_until: pauseDay === null ? '' : new Date(berlinMidnight_(pauseDay)),
      comment: comment === '' ? '' : MESSAGE_PREFIX + comment,
    };
    return function () {
      const records = SheetDb.listMany(['ROOMMATES', 'RENT_STATUS']);
      const session = sessionOf_(request, records.ROOMMATES);
      const now = Date.now();
      assertRentMonthInRange_(request.month, now);
      if (pauseDay !== null && (pauseDay <= berlinDay_(now) || pauseDay - berlinDay_(now) > RENT_PAUSE_MAX_DAYS)) throw appError_('RENT_PAUSE_INVALID', 'Not a usable pause date.');
      const row = rentStatusRowOf_(records.RENT_STATUS, session.roommateId, request.month);
      let current = row;
      if (!row && (wanted.status !== 'update_needed' || wanted.comment !== '')) {
        current = rentWrite_(function () {
          return SheetDb.insert('RENT_STATUS', Object.assign({ roommate_id: session.roommateId, month: MESSAGE_PREFIX + request.month, updated_at: new Date(now) }, wanted));
        }, 'Could not save the status.');
      } else if (row && (row.status !== wanted.status || String(row.comment || '') !== wanted.comment || rentTime_(row.pause_until) !== rentTime_(wanted.pause_until))) {
        const changes = Object.assign({ updated_at: new Date(now) }, wanted);
        rentWrite_(function () {
          SheetDb.update('RENT_STATUS', row.status_id, changes);
        }, 'Could not save the status.');
        current = Object.assign({}, row, changes);
      }
      const me = records.ROOMMATES.filter(function (roommate) {
        return roommate.roommate_id === session.roommateId;
      })[0];
      return { ok: true, rent_status: rentStatusToJson_(current, session.roommateId, request.month, me, session.roommateId) };
    };
  });
}

/**
 * Browser API: { token, month } -> { ok: true, is_collector, month, statuses }. A roommate gets their own status for the
 * month. The collecting admin gets one entry for every active roommate, in roster order. A month with no row reads as
 * update_needed with updated_at null. Nothing is written.
 */
function listRentStatuses_(request) {
  try {
    rentRequest_(request, { month: 'month' });
    const records = SheetDb.listMany(['ROOMMATES', 'RENT_STATUS']);
    const actor = rentActor_(request, records.ROOMMATES);
    const people = records.ROOMMATES.filter(function (roommate) {
      return roommate.active === true && (actor.isCollector || roommate.roommate_id === actor.session.roommateId);
    });
    return {
      ok: true,
      is_collector: actor.isCollector,
      month: request.month,
      statuses: people.map(function (roommate) {
        return rentStatusToJson_(rentStatusRowOf_(records.RENT_STATUS, roommate.roommate_id, request.month), roommate.roommate_id, request.month, roommate, actor.session.roommateId);
      }),
    };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

// ---------- helpers ----------

/**
 * Throws INVALID_REQUEST unless `request` is a plain object with a token and exactly these fields (optional kinds may be
 * absent): 'month' ("YYYY-MM"), 'cents' (a whole number), 'optionalText' (a string), 'optionalMonth', 'optionalDay' ("YYYY-MM-DD", checked by its caller), 'state' (a short string), 'id' (a row ID).
 * A month or an amount that is the right kind but not allowed has its own code, so the page can say what to fix.
 */
function rentRequest_(request, fields) {
  const names = Object.keys(fields);
  const valid = Boolean(request) && typeof request === 'object' && !Array.isArray(request) &&
    typeof request.token === 'string' && request.token.length <= MAX_TOKEN_LENGTH &&
    Object.keys(request).every(function (field) {
      return field === 'token' || names.indexOf(field) !== -1;
    }) && names.every(function (field) {
      const kind = fields[field];
      const value = request[field];
      if (value === undefined) return kind.indexOf('optional') === 0 ? !Object.prototype.hasOwnProperty.call(request, field) : false;
      if (kind === 'cents') return true; // any other kind of value is RENT_AMOUNT_INVALID below
      if (kind === 'id') return typeof value === 'string' && ID_PATTERN.test(value);
      return typeof value === 'string' && value.length <= (kind === 'optionalText' ? MESSAGE_MAX_INPUT_LENGTH : kind === 'state' ? 32 : 16);
    });
  if (!valid) throw appError_('INVALID_REQUEST', 'That request wasn’t valid, so nothing was saved.');
  names.forEach(function (field) {
    const kind = fields[field];
    const value = request[field];
    if ((kind === 'month' || kind === 'optionalMonth') && value !== undefined && !RENT_MONTH_PATTERN.test(value)) throw appError_('RENT_MONTH_INVALID', 'Not a rent month.');
    if (kind === 'cents' && !(Number.isInteger(value) && value >= 1 && value <= RENT_MAX_CENTS)) throw appError_('RENT_AMOUNT_INVALID', 'Not a usable amount.');
  });
}

/** The signed-in roommate and whether they are the collecting admin right now. */
function rentActor_(request, roommates) {
  const session = sessionOf_(request, roommates);
  const collector = rentCollector_(roommates);
  return { session: session, isCollector: Boolean(collector) && collector.roommate_id === session.roommateId && session.role === 'ADMIN' };
}

/** The active ADMIN whose member code is in the Script Property, or null when it is unset or does not match one. */
function rentCollector_(roommates) {
  const code = String(PropertiesService.getScriptProperties().getProperty(RENT_COLLECTOR_PROPERTY) || '').trim();
  if (!code) return null;
  return roommates.filter(function (roommate) {
    return roommate.active === true && roommate.role === 'ADMIN' && String(roommate.member_code) === code;
  })[0] || null;
}

/** The well-formed payment with this ID. With an owner ID it must be theirs; either way a miss is RENT_NOT_FOUND. */
function rentRowOf_(records, paymentId, ownerId) {
  const row = records.RENT_PAYMENTS.filter(function (candidate) {
    return isRentRow_(candidate) && candidate.payment_id === paymentId && (ownerId === null || candidate.roommate_id === ownerId);
  })[0];
  if (!row) throw appError_('RENT_NOT_FOUND', 'No such payment.');
  return row;
}

function rentUpdate_(paymentId, changes) {
  rentWrite_(function () {
    SheetDb.update('RENT_PAYMENTS', paymentId, changes);
  }, 'Could not change the payment.');
}

/**
 * Runs one Sheet write and flushes it before returning, so it is stored before the caller releases the script lock and
 * the next request reads it. A failure of either step is WRITE_FAILED: the page says the outcome is unconfirmed and the
 * payer may retry. A retry is safe: an identical submission within RENT_DUPLICATE_WINDOW_MS finds the stored payment, and
 * cancelling or acknowledging a payment that already changed answers with its current state.
 */
function rentWrite_(write, failureMessage) {
  try {
    const result = write();
    SpreadsheetApp.flush();
    return result;
  } catch (error) {
    logError_(error);
    throw appError_('WRITE_FAILED', failureMessage);
  }
}

/** The current Berlin month as "YYYY-MM". */
function berlinMonthText_(ms) {
  const date = new Date(berlinDay_(ms) * CALENDAR_DAY_MS);
  return date.getUTCFullYear() + '-' + (date.getUTCMonth() < 9 ? '0' : '') + (date.getUTCMonth() + 1);
}

function rentMonthNumber_(month) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

/** A well-formed row: IDs, a fixed status, a month, a whole-cent amount and a real creation time. Anything hand-edited into nonsense is ignored. */
function isRentRow_(row) {
  return typeof row.payment_id === 'string' && row.payment_id !== '' && typeof row.roommate_id === 'string' && row.roommate_id !== '' &&
    RENT_STATUSES.indexOf(row.status) !== -1 && typeof row.month === 'string' && RENT_MONTH_PATTERN.test(decodeMessage_(row.month)) &&
    Number.isInteger(row.amount_cents) && row.amount_cents >= 1 && row.amount_cents <= RENT_MAX_CENTS &&
    (isBlank_(row.comment) || typeof row.comment === 'string') && isHistoryDate_(row.created_at);
}

/**
 * { payment_id, month, amount_cents, comment, status, created_at, acknowledged_at, cancelled_at, is_yours, can_cancel,
 * can_acknowledge, payer: { roommate_id, name, avatar } }. Dates are ISO text or null. Nothing else about the payer.
 */
function rentToJson_(row, roommates, viewerId, isCollector) {
  const payer = roommates.filter(function (roommate) {
    return roommate.roommate_id === row.roommate_id;
  })[0];
  const yours = row.roommate_id === viewerId;
  return {
    payment_id: String(row.payment_id),
    month: decodeMessage_(row.month),
    amount_cents: row.amount_cents,
    comment: isBlank_(row.comment) ? '' : decodeMessage_(row.comment),
    status: row.status,
    created_at: row.created_at.toISOString(),
    acknowledged_at: isHistoryDate_(row.acknowledged_at) ? row.acknowledged_at.toISOString() : null,
    cancelled_at: isHistoryDate_(row.cancelled_at) ? row.cancelled_at.toISOString() : null,
    is_yours: yours,
    can_cancel: yours && row.status === 'pending',
    can_acknowledge: isCollector && row.status === 'pending',
    payer: { roommate_id: row.roommate_id, name: payer ? String(payer.name) : null, avatar: payer ? avatarOf_(payer) : null },
  };
}

/** The well-formed status row of this roommate and month (the newest, should hand editing ever leave two), or null. */
function rentStatusRowOf_(rows, roommateId, month) {
  return rows.filter(function (row) {
    return isRentStatusRow_(row) && row.roommate_id === roommateId && decodeMessage_(row.month) === month;
  }).sort(function (a, b) {
    return b.updated_at.getTime() - a.updated_at.getTime();
  })[0] || null;
}

function isRentStatusRow_(row) {
  return typeof row.status_id === 'string' && row.status_id !== '' && typeof row.roommate_id === 'string' && row.roommate_id !== '' &&
    typeof row.month === 'string' && RENT_MONTH_PATTERN.test(decodeMessage_(row.month)) && RENT_STATUS_STATES.indexOf(row.status) !== -1 &&
    (isBlank_(row.pause_until) || isHistoryDate_(row.pause_until)) && (isBlank_(row.comment) || typeof row.comment === 'string') && isHistoryDate_(row.updated_at);
}

function rentTime_(date) {
  return isHistoryDate_(date) ? date.getTime() : 0;
}

/**
 * { month, status, pause_until ("YYYY-MM-DD" or null), comment, updated_at (ISO or null when nothing is stored yet), is_yours,
 * member: { roommate_id, name, avatar } }. A missing row is the default, update_needed. Nothing else about the roommate.
 */
function rentStatusToJson_(row, roommateId, month, roommate, viewerId) {
  return {
    month: month,
    status: row ? row.status : 'update_needed',
    pause_until: row && isHistoryDate_(row.pause_until) ? new Date(berlinDay_(row.pause_until.getTime()) * CALENDAR_DAY_MS).toISOString().slice(0, 10) : null,
    comment: row && !isBlank_(row.comment) ? decodeMessage_(row.comment) : '',
    updated_at: row ? row.updated_at.toISOString() : null,
    is_yours: roommateId === viewerId,
    member: { roommate_id: roommateId, name: roommate ? roommate.name : null, avatar: roommate ? avatarOf_(roommate) : null },
  };
}

/** Throws RENT_MONTH_INVALID unless the month is within RENT_MONTHS_BACK before and RENT_MONTHS_AHEAD after the current Berlin month. */
function assertRentMonthInRange_(month, now) {
  const current = rentMonthNumber_(berlinMonthText_(now));
  const wanted = rentMonthNumber_(month);
  if (wanted < current - RENT_MONTHS_BACK || wanted > current + RENT_MONTHS_AHEAD) throw appError_('RENT_MONTH_INVALID', 'Month out of range.');
}
