/**
 * Telegram messages through this environment's own bot (DEV and PROD each have one). Everything here is private (trailing "_"): nothing is
 * browser-callable. Reminder.js runs the cleaning reminder from the daily trigger, RentNotify.js the rent messages.
 *
 * Every message goes to one person's private chat, never to a group. The chat IDs are the verified per-member list in
 * RENT_TELEGRAM_CHATS (see RentNotify.js). A person without a chat is not messaged: there is no fallback.
 *
 * Messages are Telegram HTML: a bold heading, a few short lines and one URL button that opens ChoreNest. Dynamic text is
 * escaped (telegramEscape_), and no message holds an amount or a comment. All actions happen inside ChoreNest.
 *
 * Script Properties:
 *   TELEGRAM_BOT_TOKEN  the bot token (never logged, never returned, never put in an error)
 *   APP_URL             the https address of this environment's web app: the target of the button
 *   TELEGRAM_DRY_RUN    "true" or "false". DEV defaults to dry-run (nothing is sent unless it is "false");
 *                       PROD sends unless it is "true".
 *
 * TELEGRAM_DRY_RUN covers reminders and rent messages only. The pairing code (TelegramLink.js) is an authentication message the
 * roommate asked for, so it is always sent.
 *
 * A dry run builds the real message from the real rotation engine and returns it without any network call. Sending
 * never throws and never takes the script lock: a Telegram problem is reported as a short code and cannot affect
 * cleaning, vacations or swaps. Only fixed codes are logged.
 */
const TELEGRAM_API = 'https://api.telegram.org/bot';
const TELEGRAM_TOKEN_PATTERN = /^\d{6,}:[A-Za-z0-9_-]{30,}$/;
const APP_URL_PATTERN = /^https:\/\/[^\s<>"']{4,200}$/;
const TELEGRAM_NAME_MAX_CHARS = 30; // a longer name is cut before it is escaped, so no entity or tag is ever split
const TELEGRAM_BUTTON_LABEL = 'Open ChoreNest';
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- configuration ----------

/** Dry run unless the property says otherwise: DEV needs an explicit "false" to send, PROD an explicit "true" to stay quiet. */
function telegramDryRun_(environment, value) {
  const setting = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (environment === 'PROD') return setting === 'true';
  return setting !== 'false';
}

/** True when this deployment's reminders are a dry run. An unreadable configuration is not known to be one: false. */
function reminderDryRun_() {
  try {
    return readTelegramConfig_().dryRun === true;
  } catch (error) {
    return false;
  }
}

/**
 * Reads and checks the configuration. Returns { dryRun, token, appUrl, missing }, where `missing` names the
 * properties that are absent or malformed (names only, never values).
 */
function readTelegramConfig_() {
  const properties = PropertiesService.getScriptProperties();
  const read = function (key) {
    return String(properties.getProperty(key) || '').trim();
  };
  const token = read('TELEGRAM_BOT_TOKEN');
  const appUrl = read('APP_URL');
  const missing = [];
  if (!TELEGRAM_TOKEN_PATTERN.test(token)) missing.push('TELEGRAM_BOT_TOKEN');
  if (!APP_URL_PATTERN.test(appUrl)) missing.push('APP_URL');
  return {
    dryRun: telegramDryRun_(getEnvironment_(), properties.getProperty('TELEGRAM_DRY_RUN')),
    token: token,
    appUrl: APP_URL_PATTERN.test(appUrl) ? appUrl : '',
    missing: missing,
  };
}

// ---------- the message ----------

function berlinDateParts_(ms) {
  const date = new Date(berlinDay_(ms) * CALENDAR_DAY_MS);
  return { weekday: WEEKDAY_NAMES[date.getUTCDay()], day: date.getUTCDate(), month: MONTH_NAMES[date.getUTCMonth()] };
}

/** "Sat 24 – Sun 25 Jan", in Berlin time, from a turn's weekend start and due time (Monday 00:00, exclusive). */
function weekendLabel_(turn) {
  const saturday = berlinDateParts_(turn.weekend_starts_at.getTime());
  const sunday = berlinDateParts_(turn.due_at.getTime() - 1);
  return saturday.weekday + ' ' + saturday.day + (saturday.month === sunday.month ? '' : ' ' + saturday.month) + ' – ' + sunday.weekday + ' ' + sunday.day + ' ' + sunday.month;
}

/**
 * The turns a reminder is about, as the schedule page would show them: the current turn (overdue if its weekend has
 * passed without a log) and the one after it. A current turn that a vacation will skip is left out, because the next
 * page load records that skip; nothing is written here.
 */
function reminderTurns_(data, now) {
  // Add the skips applyVacationSkips_ would record (in memory only), so the turns match the page after that load.
  let planned = data;
  for (let i = 0; i < MAX_SKIPS_PER_RUN; i++) {
    const plan = planVacationSkip_(planned, now);
    if (!plan) break;
    planned = Object.assign({}, planned, { logs: planned.logs.concat([plan]) });
  }
  const turns = previewTurns_(planned, now, 2);
  const time = now.getTime();
  const current = turns[0];
  const status = time < current.opens_at.getTime() ? 'waiting' : time < current.due_at.getTime() ? 'pending' : 'overdue';
  return { current: current, next: turns[1] || null, status: status };
}

/** Telegram HTML: the three characters that start a tag or an entity. */
function telegramEscape_(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A name for a message: cut to a safe length, then escaped. */
function telegramName_(name) {
  return telegramEscape_(String(name || '').trim().slice(0, TELEGRAM_NAME_MAX_CHARS));
}

/** The first word of a name, for a greeting. */
function telegramFirstName_(name) {
  return telegramName_(String(name || '').trim().split(/\s+/)[0]) || 'there';
}

/**
 * One message: a bold heading, then the lines, and the button that opens this environment's ChoreNest (none without a
 * valid APP_URL). `heading` is fixed text; every dynamic part of `lines` must already be escaped.
 */
function telegramMessage_(heading, lines, appUrl) {
  return { text: '<b>' + heading + '</b>\n' + lines.join('\n'), button: appUrl ? { text: TELEGRAM_BUTTON_LABEL, url: appUrl } : null };
}

/**
 * The private cleaning reminder, for whoever holds the current turn once swaps, vacation skips and the rotation have
 * been applied (reminderTurns_). Returns { recipient: the roommate row or null, message }.
 */
function buildFridayReminder_(records, now, appUrl) {
  const picked = reminderTurns_(toRotationData_(records), now);
  const turn = picked.current;
  const byId = function (id) {
    return records.ROOMMATES.filter(function (roommate) {
      return roommate.roommate_id === id;
    })[0] || null;
  };
  const recipient = byId(turn.assignee_id);
  const weekend = weekendLabel_(turn);
  const lines = [
    'Hi ' + telegramFirstName_(recipient && recipient.name) + ', ' +
      (picked.status === 'overdue' ? 'your turn for ' + weekend + ' is overdue.' : 'it’s your turn to clean: ' + weekend + '.'),
  ];
  if (turn.assignee_id !== turn.owner_id) {
    const owner = byId(turn.owner_id);
    lines.push('You’re covering ' + (owner ? telegramName_(owner.name) + '’s' : 'a swapped') + ' turn.');
  }
  lines.push('Mark it as cleaned in ChoreNest when you’re done.');
  return {
    recipient: recipient,
    status: picked.status,
    // Whole Berlin days since the Monday the turn was due (0 until then).
    overdueDays: Math.max(0, berlinDay_(now.getTime()) - berlinDay_(turn.due_at.getTime())),
    key: berlinDay_(turn.due_at.getTime()) + '|' + turn.owner_id, // the turn, whoever holds it
    message: telegramMessage_(picked.status === 'overdue' ? 'Cleaning turn overdue' : 'Your cleaning turn', lines, appUrl),
  };
}

/** True when an overdue reminder is due: the turn is overdue and today is its second, fourth, sixth ... day past the deadline. */
function overdueReminderDue_(built) {
  return built.status === 'overdue' && built.overdueDays >= OVERDUE_FIRST_DAY && built.overdueDays % 2 === 0;
}

// ---------- sending ----------

/**
 * Sends one message ({ text, button } from telegramMessage_) to config.chatId, a private chat. Never throws.
 * Returns { ok, delivered, error? }:
 *   delivered 'yes'      Telegram confirmed it.
 *   delivered 'no'       certainly not delivered: TELEGRAM_NOT_CONFIGURED, TELEGRAM_RATE_LIMITED, TELEGRAM_REJECTED
 *                        (Telegram answered ok: false) or TELEGRAM_HTTP_<4xx>. Safe to try again.
 *   delivered 'unknown'  the request may have arrived: TELEGRAM_UNREACHABLE (no answer, for example a timeout),
 *                        TELEGRAM_HTTP_<5xx> or TELEGRAM_UNCONFIRMED (an answer that cannot be read). Retrying could
 *                        send the message twice, so callers must not retry blindly.
 * The token only ever appears in the request URL; no message, log line or result contains it.
 */
function sendTelegramMessage_(config, message) {
  const started = Date.now();
  const result = deliverTelegramMessage_(config, message);
  // Fixed codes only, never the token, the chat or the text.
  monitorService_('telegram', Date.now() - started, result.ok ? '' : result.error);
  if (!result.ok) monitorEvent_('telegram_send_failed', { outcome: 'error', error_code: result.error, service: 'telegram', detail: 'delivered=' + result.delivered });
  return result;
}

function deliverTelegramMessage_(config, message) {
  if (config.missing.length || !config.token || !config.chatId) return { ok: false, delivered: 'no', error: 'TELEGRAM_NOT_CONFIGURED' };
  const payload = { chat_id: config.chatId, text: message.text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (message.button) payload.reply_markup = { inline_keyboard: [[{ text: message.button.text, url: message.button.url }]] };
  let response;
  try {
    response = UrlFetchApp.fetch(TELEGRAM_API + config.token + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
  } catch (error) {
    // The error text can contain the request URL, and with it the token: it is dropped, only the code is kept.
    // The request may have reached Telegram before the failure (a timeout, say), so delivery is unknown.
    return { ok: false, delivered: 'unknown', error: 'TELEGRAM_UNREACHABLE' };
  }
  let status = 0;
  let body = null;
  try {
    status = response.getResponseCode();
  } catch (error) {
    status = 0;
  }
  try {
    body = JSON.parse(response.getContentText());
  } catch (error) {
    body = null; // an unreadable answer is judged by its status alone
  }
  if (status === 200 && body && body.ok === true) return { ok: true, delivered: 'yes' };
  if (status === 200 && body && body.ok === false) return { ok: false, delivered: 'no', error: 'TELEGRAM_REJECTED' };
  if (status === 429) return { ok: false, delivered: 'no', error: 'TELEGRAM_RATE_LIMITED' };
  if (status >= 400 && status < 500) return { ok: false, delivered: 'no', error: 'TELEGRAM_HTTP_' + status };
  if (status >= 500 && status < 600) return { ok: false, delivered: 'unknown', error: 'TELEGRAM_HTTP_' + status };
  return { ok: false, delivered: 'unknown', error: 'TELEGRAM_UNCONFIRMED' };
}

/** The sender's target: one private chat. A bot token that is absent or malformed is reported by deliverTelegramMessage_. */
function telegramTarget_(token, chatId) {
  return { token: token, chatId: chatId, missing: TELEGRAM_TOKEN_PATTERN.test(token) ? [] : ['TELEGRAM_BOT_TOKEN'] };
}

/** The private chat of the reminder's recipient from the shared list, or '' (nothing is sent then, and never to a group). */
function reminderChatOf_(recipient) {
  return telegramChatOf_(recipient);
}

/**
 * Builds the cleaning reminder from the Sheet and sends it once, to the private chat of whoever holds the current turn
 * (or, in a dry run, returns it). Never throws and never writes to the Sheet. It does not deduplicate: the scheduled run
 * (Reminder.js) does that around it.
 * Returns { ok, dryRun, delivered?, text?, button?, error?, missing? }:
 *   dry run  -> { ok: true, dryRun: true, text, button, missing } (missing: properties a real send would need)
 *   sent     -> { ok: true, dryRun: false, delivered: 'yes', text }
 *   failed   -> { ok: false, dryRun, delivered: 'no' | 'unknown', error: <fixed code>, missing? }
 *              NO_RECIPIENT_CHAT: the person whose turn it is has no private chat in RENT_TELEGRAM_CHATS.
 */
function sendFridayReminder_(options) {
  let config;
  let built;
  let chatId;
  try {
    config = readTelegramConfig_();
    built = buildFridayReminder_(SheetDb.listMany(ROTATION_SHEETS), new Date(), config.appUrl);
    chatId = reminderChatOf_(built.recipient);
    // The turn was completed or is not on its reminder day any more since the run decided: say nothing.
    if (options && options.overdueOnly && !overdueReminderDue_(built)) return { ok: false, dryRun: config.dryRun, delivered: 'no', error: 'NOT_OVERDUE' };
    // Another turn or another holder since the run claimed this one (a swap, a skip): send nothing; the claim is released.
    if (options && options.turn && (built.key !== options.turn || (built.recipient ? built.recipient.roommate_id : '') !== options.recipientId)) {
      return { ok: false, dryRun: config.dryRun, delivered: 'no', error: 'TURN_CHANGED' };
    }
  } catch (error) {
    console.error(error.code || 'REMINDER_NOT_BUILT');
    return { ok: false, dryRun: config ? config.dryRun : true, delivered: 'no', error: 'REMINDER_NOT_BUILT' };
  }
  const missing = chatId ? config.missing : config.missing.concat(['TELEGRAM_CHAT']);
  if (config.dryRun) {
    console.log('Telegram dry run: nothing sent.');
    return { ok: true, dryRun: true, text: built.message.text, button: built.message.button, missing: missing };
  }
  if (!chatId) {
    console.log('Telegram reminder skipped: NO_RECIPIENT_CHAT');
    return { ok: false, dryRun: false, delivered: 'no', error: 'NO_RECIPIENT_CHAT', missing: missing };
  }
  const sent = sendTelegramMessage_(telegramTarget_(config.token, chatId), built.message);
  console.log(sent.ok ? 'Telegram reminder sent.' : 'Telegram reminder failed: ' + sent.error);
  return sent.ok
    ? { ok: true, dryRun: false, delivered: 'yes', text: built.message.text }
    : { ok: false, dryRun: false, delivered: sent.delivered, error: sent.error, missing: missing };
}

/** Owner-only preview for the editor: the message exactly as it would be sent, never sent. No chat ID is shown. */
function previewFridayReminder_() {
  assertMaintenanceAllowed_();
  const config = readTelegramConfig_();
  const built = buildFridayReminder_(SheetDb.listMany(ROTATION_SHEETS), new Date(), config.appUrl);
  const hasChat = reminderChatOf_(built.recipient) !== '';
  const missing = hasChat ? config.missing : config.missing.concat(['TELEGRAM_CHAT']);
  console.log(built.message.text);
  return { text: built.message.text, button: built.message.button, hasChat: hasChat, wouldSend: !config.dryRun && hasChat && config.missing.indexOf('TELEGRAM_BOT_TOKEN') === -1, missing: missing };
}
