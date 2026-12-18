/**
 * Telegram onboarding: connects a roommate's verified private chat to their account. Rules: docs/BUSINESS_RULES.md#telegram.
 *   startTelegramPairing   { token }                    -> { ok, link, expires_at }                  (any signed-in roommate)
 *   checkTelegramPairing   { token }                    -> { ok, status: connected|waiting|code|expired|none }   (background call)
 *   confirmTelegramPairing { token, code }              -> { ok, status: 'connected' }               (any signed-in roommate)
 *   adminLinkTelegramChat  { token, roommate_id, chat_id } -> { ok, account }                         (ADMIN)
 *
 * Pairing: the page asks for a link https://t.me/<bot>?start=<token>. The token is 16 random characters from the
 * temporary-password alphabet, shown only inside that link and never stored: TELEGRAM_PAIRINGS keeps one row per roommate
 * with a keyed hash (HMAC-SHA256, key derived from PASSWORD_PEPPER, covering the environment, the roommate and the expiry)
 * and a 15-minute expiry. The roommate taps Start in Telegram; the page then asks the server to check. The server reads the
 * bot's pending updates with getUpdates and takes a "/start <token>" whose hash matches this roommate's live row, sent in a
 * private chat by the chat's own user. It never passes an offset, so it confirms no update and cannot starve another
 * environment that reads the same bot. A webhook on the bot makes getUpdates fail, so none must be set. Still, use one bot
 * per environment (docs/SETUP.md). A matching Start does not connect anything yet: under the script lock the link is used
 * up (blanked and flushed) and the bot sends a six-digit code to that chat, so whoever holds the chat, not whoever
 * forwarded the link, is the one who can finish. The signed-in roommate types the code into the page
 * (confirmTelegramPairing). The code lives 10 minutes, allows 5 wrong guesses, and its keyed hash covers the environment,
 * the roommate and the chat. Under the script lock a correct code is used up and flushed first; only then is the chat
 * stored in ROOMMATES.telegram_chat_id, after the session and the chat's other owners are checked again. If that save
 * fails the roommate starts over with a new link.
 *
 * Nothing here reads a phone number, a message other than the pairing text, or anything from a group. The bot token only
 * appears in the request URL and never in a result, a log line or an error.
 *
 * Script Properties: TELEGRAM_BOT_TOKEN (Telegram.js) and TELEGRAM_BOT_USERNAME (the bot's public name, no @).
 * Pairing is off, and nobody is asked to connect, unless both are valid.
 */
const TELEGRAM_BOT_USERNAME_PROPERTY = 'TELEGRAM_BOT_USERNAME';
const TELEGRAM_BOT_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{3,28}[Bb][Oo][Tt]$/;
const TELEGRAM_PAIRING_MINUTES = 15;
const TELEGRAM_CODE_MINUTES = 10;
const TELEGRAM_CODE_ATTEMPTS = 5;
const TELEGRAM_CODE_PATTERN = /^\d{6}$/;
const TELEGRAM_START_PATTERN = /^\/start(?:@\w+)? ([A-Za-z0-9_-]{16})$/;
const TELEGRAM_CHAT_INPUT_PATTERN = /^[1-9]\d{0,14}$/;

/** A stored chat ID (a positive whole number cell) as text, or ''. */
function storedChatId_(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

/**
 * The roommate's private chat: the verified one in the Sheet, else the one a hand-kept RENT_TELEGRAM_CHATS entry gives
 * them (the way chats were linked before pairing existed). '' when neither exists.
 */
function telegramChatOf_(roommate) {
  if (!roommate) return '';
  const own = storedChatId_(roommate.telegram_chat_id);
  if (own) return own;
  return readRentChats_(PropertiesService.getScriptProperties().getProperty(RENT_CHATS_PROPERTY)).get(String(roommate.member_code)) || '';
}

/** { token, botName } when this environment can pair, else null. Never throws. */
function telegramPairingConfig_() {
  try {
    const properties = PropertiesService.getScriptProperties();
    const token = String(properties.getProperty('TELEGRAM_BOT_TOKEN') || '').trim();
    const botName = String(properties.getProperty(TELEGRAM_BOT_USERNAME_PROPERTY) || '').trim().replace(/^@/, '');
    return TELEGRAM_TOKEN_PATTERN.test(token) && TELEGRAM_BOT_USERNAME_PATTERN.test(botName) ? { token: token, botName: botName } : null;
  } catch (error) {
    return null;
  }
}

function telegramPairingConfigured_() {
  return telegramPairingConfig_() !== null;
}

function telegramNotConfigured_() {
  return appError_('TELEGRAM_NOT_CONFIGURED', 'Telegram pairing is not configured.');
}

function telegramPairingKey_() {
  return hmacSha256_(utf8Bytes_('chorenest-telegram-pairing-v1'), utf8Bytes_(getAuthSecrets_().pepper));
}

function telegramPairingHash_(roommateId, expiresSeconds, token) {
  const input = ['telegram-pairing', getEnvironment_(), roommateId, expiresSeconds, token].join('|');
  return 't1.' + base64Url_(hmacSha256_(utf8Bytes_(input), telegramPairingKey_()));
}

function telegramCodeHash_(roommateId, chatId, expiresSeconds, code) {
  const input = ['telegram-code', getEnvironment_(), roommateId, chatId, expiresSeconds, code].join('|');
  return 't2.' + base64Url_(hmacSha256_(utf8Bytes_(input), telegramPairingKey_()));
}

/** True when this row holds a code that can still be tried. */
function codePendingOf_(row, nowMs) {
  return Boolean(row) && !isBlank_(row.code_hash) && !isBlank_(row.code_expires_at) && resetSeconds_(row.code_expires_at) * 1000 > nowMs &&
    (Number(row.attempts) || 0) < TELEGRAM_CODE_ATTEMPTS;
}

const NO_CODE = { chat_id: '', code_hash: '', code_expires_at: '', attempts: '' };

/** Writes now, so the change is stored before the script lock is released. */
function pairingWrite_(rowId, fields) {
  SheetDb.update('TELEGRAM_PAIRINGS', rowId, fields);
  SpreadsheetApp.flush();
}

function pairingRowOf_(rows, roommateId) {
  return rows.filter(function (row) {
    return row.roommate_id === roommateId;
  })[0] || null;
}

/** 'waiting' for a live row, 'expired' for one past its time, 'none' for a used, replaced or missing one. */
function pairingStateOf_(row, nowMs) {
  if (!row || isBlank_(row.token_hash) || isBlank_(row.expires_at)) return 'none';
  return resetSeconds_(row.expires_at) * 1000 > nowMs ? 'waiting' : 'expired';
}

/** Browser API. Replaces any earlier pairing of this roommate; nothing slow, so it all runs under the lock. */
function startTelegramPairing_(request) {
  try {
    authRequest_(request, ['token']);
    const token = generateTemporaryPassword_();
    return withAuthLock_(function () {
      const now = new Date();
      const records = SheetDb.listMany(['ROOMMATES', 'TELEGRAM_PAIRINGS']);
      const session = sessionOf_(request, records.ROOMMATES);
      const config = telegramPairingConfig_();
      if (!config) throw telegramNotConfigured_();
      const expiresSeconds = Math.round(now.getTime() / 1000) + TELEGRAM_PAIRING_MINUTES * 60;
      const fields = {
        roommate_id: session.roommateId,
        token_hash: telegramPairingHash_(session.roommateId, expiresSeconds, token),
        expires_at: new Date(expiresSeconds * 1000),
      };
      Object.assign(fields, NO_CODE);
      const row = pairingRowOf_(records.TELEGRAM_PAIRINGS, session.roommateId);
      if (row) SheetDb.update('TELEGRAM_PAIRINGS', row.pairing_id, fields);
      else SheetDb.insert('TELEGRAM_PAIRINGS', fields);
      return { ok: true, link: 'https://t.me/' + config.botName + '?start=' + token, expires_at: fields.expires_at.toISOString() };
    });
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/**
 * The bot's pending messages, or throws TELEGRAM_UNAVAILABLE. No offset is sent: reading never confirms an update.
 * The URL holds the token, so no error text from the fetch is kept.
 */
function readTelegramUpdates_(token) {
  const started = Date.now();
  let status = 0;
  let body = null;
  try {
    const response = UrlFetchApp.fetch(TELEGRAM_API + token + '/getUpdates?limit=100&timeout=0&allowed_updates=' + encodeURIComponent('["message"]'), { muteHttpExceptions: true });
    status = response.getResponseCode();
    body = JSON.parse(response.getContentText());
  } catch (error) {
    body = null;
  }
  const ok = status === 200 && body && body.ok === true && Array.isArray(body.result);
  monitorService_('telegram', Date.now() - started, ok ? '' : 'TELEGRAM_UNAVAILABLE');
  if (!ok) throw appError_('TELEGRAM_UNAVAILABLE', 'Telegram did not answer.');
  return body.result;
}

function isStartUpdate_(update) {
  return Boolean(update && update.message) && typeof update.message.text === 'string' && update.message.text.indexOf('/start') === 0;
}

/** The private chat of the newest "/start <token>" whose token matches `row`, or null. */
function matchingPairingChat_(updates, row) {
  const expires = resetSeconds_(row.expires_at);
  const matches = updates.filter(function (update) {
    const message = update && update.message;
    if (!message || !message.chat || !message.from || message.chat.type !== 'private' || typeof message.text !== 'string') return false;
    if (!Number.isSafeInteger(message.chat.id) || message.chat.id <= 0 || message.chat.id !== message.from.id || message.from.is_bot === true) return false;
    const found = TELEGRAM_START_PATTERN.exec(message.text.trim()); // a pasted command often carries a trailing space or line break
    return found !== null && constantTimeEqual_(telegramPairingHash_(row.roommate_id, expires, found[1]), row.token_hash);
  });
  return matches.length ? matches[matches.length - 1].message.chat.id : null;
}

/** True when another roommate already uses this chat, in the Sheet or in the hand-kept list. */
function chatInUse_(roommates, chatId, roommateId) {
  return roommates.some(function (roommate) {
    return roommate.roommate_id !== roommateId && telegramChatOf_(roommate) === String(chatId);
  });
}

/** Browser API, a background call: it never renews the session's inactivity clock. */
function checkTelegramPairing_(request) {
  try {
    authRequest_(request, ['token']);
    const first = SheetDb.listMany(['ROOMMATES', 'TELEGRAM_PAIRINGS']);
    const session = sessionOf_(request, first.ROOMMATES, { background: true });
    const config = telegramPairingConfig_();
    if (!config) throw telegramNotConfigured_();
    const row = pairingRowOf_(first.TELEGRAM_PAIRINGS, session.roommateId);
    const state = pairingStateOf_(row, Date.now());
    if (state !== 'waiting') {
      if (codePendingOf_(row, Date.now())) return { ok: true, status: 'code' };
      return { ok: true, status: state === 'none' && session.telegramConnected ? 'connected' : state };
    }

    const updates = readTelegramUpdates_(config.token); // slow: outside the lock
    const chatId = matchingPairingChat_(updates, row);
    // Counts only, so the log shows whether Telegram returned nothing (a second reader, the wrong bot) or Starts that do not match.
    console.log('Telegram pairing check: ' + updates.length + ' pending updates, ' + updates.filter(isStartUpdate_).length + ' start commands, ' + (chatId === null ? 'no match' : 'match') + '.');
    if (chatId === null) return { ok: true, status: 'waiting' };

    const code = generateResetCode_();
    const issued = withAuthLock_(function () {
      const now = Date.now();
      const records = SheetDb.listMany(['ROOMMATES', 'TELEGRAM_PAIRINGS']);
      const fresh = sessionOf_(request, records.ROOMMATES, { background: true });
      const current = pairingRowOf_(records.TELEGRAM_PAIRINGS, fresh.roommateId);
      // The very pairing that matched, still live: a newer link, a use or an expiry during the fetch wins.
      if (pairingStateOf_(current, now) !== 'waiting' || current.token_hash !== row.token_hash) return { status: pairingStateOf_(current, now) === 'expired' ? 'expired' : 'none' };
      if (chatInUse_(records.ROOMMATES, chatId, fresh.roommateId)) throw appError_('TELEGRAM_CHAT_IN_USE', 'That Telegram chat belongs to another roommate.');
      const codeExpires = Math.round(now / 1000) + TELEGRAM_CODE_MINUTES * 60;
      // The link is used up and the code stored before anything is sent; nothing is connected yet.
      pairingWrite_(current.pairing_id, {
        token_hash: '',
        expires_at: '',
        chat_id: chatId,
        code_hash: telegramCodeHash_(fresh.roommateId, chatId, codeExpires, code),
        code_expires_at: new Date(codeExpires * 1000),
        attempts: 0,
      });
      return { status: 'code', roommateId: fresh.roommateId, pairingId: current.pairing_id };
    });
    if (issued.status !== 'code') return { ok: true, status: issued.status };

    // Slow: outside the lock. The code goes only to the chat that pressed Start.
    const message = telegramMessage_('ChoreNest connection code', ['Your code is <code>' + code + '</code>.', 'Enter it in ChoreNest within ' + TELEGRAM_CODE_MINUTES + ' minutes. If you did not ask for this, ignore this message.'], '');
    const sent = sendTelegramMessage_(telegramTarget_(config.token, chatId), message);
    if (!sent.ok) {
      withAuthLock_(function () {
        pairingWrite_(issued.pairingId, NO_CODE); // nobody holds the code: a new link is needed
      });
      throw appError_('TELEGRAM_UNAVAILABLE', 'Telegram did not take the code.');
    }
    console.log('Telegram pairing code sent.');
    return { ok: true, status: 'code' };
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/**
 * Browser API: the code the bot sent to the candidate chat. A wrong code costs one of TELEGRAM_CODE_ATTEMPTS; the last
 * wrong one, an old code and a code for another roommate or environment all give up the pairing (TELEGRAM_CODE_EXPIRED).
 * Everything is checked and written under the lock, with no slow call.
 */
function confirmTelegramPairing_(request) {
  try {
    authRequest_(request, ['token', 'code']);
    return withAuthLock_(function () {
      const now = Date.now();
      const records = SheetDb.listMany(['ROOMMATES', 'TELEGRAM_PAIRINGS']);
      const session = sessionOf_(request, records.ROOMMATES);
      const row = pairingRowOf_(records.TELEGRAM_PAIRINGS, session.roommateId);
      if (!codePendingOf_(row, now)) {
        if (row && !isBlank_(row.code_hash)) pairingWrite_(row.pairing_id, NO_CODE);
        throw appError_('TELEGRAM_CODE_EXPIRED', 'No live connection code.');
      }
      const expected = telegramCodeHash_(session.roommateId, row.chat_id, resetSeconds_(row.code_expires_at), String(request.code).trim());
      if (!TELEGRAM_CODE_PATTERN.test(String(request.code).trim()) || !constantTimeEqual_(expected, row.code_hash)) {
        const attempts = (Number(row.attempts) || 0) + 1;
        if (attempts >= TELEGRAM_CODE_ATTEMPTS) {
          pairingWrite_(row.pairing_id, NO_CODE);
          throw appError_('TELEGRAM_CODE_EXPIRED', 'Too many wrong codes.');
        }
        pairingWrite_(row.pairing_id, { attempts: attempts });
        throw appError_('TELEGRAM_CODE_INVALID', 'Wrong code.');
      }
      const chatId = row.chat_id;
      pairingWrite_(row.pairing_id, NO_CODE); // the code is used up before the chat is saved
      if (chatInUse_(records.ROOMMATES, chatId, session.roommateId)) throw appError_('TELEGRAM_CHAT_IN_USE', 'That Telegram chat belongs to another roommate.');
      try {
        SheetDb.update('ROOMMATES', session.roommateId, { telegram_chat_id: chatId });
        SpreadsheetApp.flush();
      } catch (error) {
        logError_(error);
        throw appError_('TELEGRAM_CODE_EXPIRED', 'The chat could not be saved; a new link is needed.');
      }
      monitorEvent_('telegram_connected', { member_id: session.roommateId });
      return { ok: true, status: 'connected' };
    });
  } catch (error) {
    return apiError_(error, 'INTERNAL_ERROR');
  }
}

/** True when Telegram says `chatId` is a one-to-one chat with a person (not a group, a channel or a missing chat). */
function isVerifiedPrivateChat_(token, chatId) {
  const started = Date.now();
  let status = 0;
  let body = null;
  try {
    const response = UrlFetchApp.fetch(TELEGRAM_API + token + '/getChat?chat_id=' + encodeURIComponent(chatId), { muteHttpExceptions: true });
    status = response.getResponseCode();
    body = JSON.parse(response.getContentText());
  } catch (error) {
    body = null;
  }
  const verified = status === 200 && Boolean(body) && body.ok === true && Boolean(body.result) && body.result.type === 'private' && String(body.result.id) === String(chatId);
  monitorService_('telegram', Date.now() - started, status === 200 || status === 400 ? '' : 'TELEGRAM_UNAVAILABLE');
  if (!verified && status !== 200 && status !== 400) throw appError_('TELEGRAM_UNAVAILABLE', 'Telegram did not answer.');
  return verified;
}

/**
 * Browser API, ADMIN only: links a chat ID the admin already knows to a roommate. Telegram must confirm it is a private
 * chat with a person who has started the bot (getChat); the ID is stored under the lock if no one else uses it.
 */
function adminLinkTelegramChat_(request) {
  return adminCall_(request, { roommate_id: 'id', chat_id: 'text' }, function () {
    requireAdmin_(request, SheetDb.list('ROOMMATES'));
    const config = telegramPairingConfig_();
    if (!config) throw telegramNotConfigured_();
    if (!TELEGRAM_CHAT_INPUT_PATTERN.test(request.chat_id.trim())) throw appError_('TELEGRAM_CHAT_INVALID', 'Not a private chat ID.');
    const chatId = Number(request.chat_id.trim());
    if (!isVerifiedPrivateChat_(config.token, chatId)) throw appError_('TELEGRAM_CHAT_INVALID', 'Telegram does not know that private chat.');
    return withAuthLock_(function () {
      const records = SheetDb.listMany(['ROOMMATES', 'ROTATION']);
      const session = requireAdmin_(request, records.ROOMMATES);
      const roommate = findById_(records.ROOMMATES, request.roommate_id);
      if (!roommate || roommate.active !== true) throw appError_('UNKNOWN_ROOMMATE', 'No such active roommate.');
      if (chatInUse_(records.ROOMMATES, chatId, roommate.roommate_id)) throw appError_('TELEGRAM_CHAT_IN_USE', 'That Telegram chat belongs to another roommate.');
      SheetDb.update('ROOMMATES', roommate.roommate_id, { telegram_chat_id: chatId });
      console.log('Admin linked a Telegram chat for ' + roommate.member_code + '.');
      return { ok: true, account: viewOf_(roommate.roommate_id, session.roommateId) };
    });
  });
}
