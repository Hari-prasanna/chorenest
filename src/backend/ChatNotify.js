/**
 * Telegram notifications for new House Talk messages. Opt-in: nothing happens unless the Script Property
 * CHAT_NOTIFICATIONS_ENABLED is "true". It reuses the reminder's Telegram configuration and send (Telegram.js), so
 * TELEGRAM_DRY_RUN and the DEV/PROD defaults apply unchanged: DEV only builds the message unless TELEGRAM_DRY_RUN is
 * "false", PROD sends unless it is "true".
 *
 * sendMessage_ (Messages.js) calls notifyChatMessage_ only after the new message was stored and the script lock was
 * released, and never for a duplicate. Nothing here throws or changes what the sender gets back: a Telegram problem
 * is recorded as a monitoring event with a fixed code and nothing else. A failed notification is not retried, because
 * it may have been delivered and a repeat would post it twice.
 *
 * The message is plain text: no parse_mode is sent, so Telegram does not read Markdown or HTML in a name or a message.
 * The preview is one short line, and an "@" that would start a Telegram mention is broken with a zero-width space so
 * a chat message cannot ping people in the Telegram group.
 */
const CHAT_NOTIFICATION_PROPERTY = 'CHAT_NOTIFICATIONS_ENABLED';
const CHAT_PREVIEW_CHARS = 140;
const CHAT_NAME_CHARS = 40;

function chatNotificationsEnabled_() {
  return String(PropertiesService.getScriptProperties().getProperty(CHAT_NOTIFICATION_PROPERTY) || '').trim().toLowerCase() === 'true';
}

/** One line of at most `limit` characters (counted as Unicode characters), with mention-starting "@" neutralised. */
function telegramLine_(value, limit) {
  const flat = String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(flat);
  const short = characters.length > limit ? characters.slice(0, limit - 1).join('').trim() + '…' : flat;
  return short.replace(/@(?=[A-Za-z0-9_])/g, '@\u200b');
}

/** "💬 Sam: Who has the vacuum?" then the app link. Plain text. */
function buildChatNotification_(senderName, text, appUrl) {
  const name = telegramLine_(senderName, CHAT_NAME_CHARS) || 'A roommate';
  const preview = telegramLine_(text, CHAT_PREVIEW_CHARS);
  return '💬 ' + name + (preview ? ': ' + preview : ' sent a message') + '\nOpen House Talk: ' + appUrl;
}

/**
 * Sends the notification for a message that was just stored: { message_id, text, author: { name } } (messageToJson_).
 * Returns the outcome ('off', 'dry_run', 'not_configured', 'sent' or 'failed') for tests; callers ignore it.
 */
function notifyChatMessage_(message) {
  try {
    if (!chatNotificationsEnabled_()) return 'off';
    const config = readTelegramConfig_();
    if (config.missing.length) {
      monitorEvent_('chat_notification_skipped', { outcome: 'error', error_code: 'TELEGRAM_NOT_CONFIGURED', service: 'telegram', detail: 'Missing or malformed: ' + config.missing.join(', ') });
      return 'not_configured';
    }
    const text = buildChatNotification_(message.author && message.author.name, message.text, config.appUrl);
    if (config.dryRun) {
      monitorDetail_('chat_notification dry_run');
      return 'dry_run';
    }
    const sent = sendTelegramMessage_(config, text); // records the service timing and, on failure, telegram_send_failed
    if (sent.ok) {
      monitorDetail_('chat_notification sent');
      return 'sent';
    }
    monitorEvent_('chat_notification_failed', { outcome: 'error', error_code: sent.error, service: 'telegram', detail: 'delivered=' + sent.delivered });
    return 'failed';
  } catch (error) {
    try {
      monitorEvent_('chat_notification_failed', { outcome: 'error', error_code: 'CHAT_NOTIFICATION_ERROR', service: 'telegram' });
    } catch (ignored) {
      // a notification problem must never reach the sender
    }
    return 'failed';
  }
}
