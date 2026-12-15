/**
 * Free text that roommates type (feedback today) and the rules it is stored under.
 *
 * Text rules. Plain text of 1-1000 characters (counted as Unicode characters). It is normalised first: line breaks
 * are unified, tabs become spaces, control, zero-width and bidirectional-override characters are removed, and
 * surrounding whitespace is trimmed. The API returns it verbatim as a JSON string, never as HTML: the page must show
 * it as text (escapeHtml), which is what makes it safe against script injection.
 *
 * Storage. Text is stored with a leading MESSAGE_PREFIX (a zero-width space, Schema.js) and the prefix is removed on
 * read. Sheets would otherwise read "=1+1" as a formula and "007" or "1/2" as a number or a date; a text that starts
 * with the prefix is none of those, so the Sheet always keeps exactly what was typed. Input never contains the prefix
 * itself, so the encoding is unambiguous.
 */
const MESSAGE_MAX_CHARS = 1000;
const MESSAGE_MAX_INPUT_LENGTH = 8000; // anything longer is refused before it is even processed
// Characters that never belong in stored text: C0/C1 controls (except the line break), zero-width and joiner marks,
// bidirectional embeddings, overrides and isolates (used to disguise text), and the byte order mark. The one exception is
// the zero-width joiner (U+200D) that glues emoji into one picture (a family, a profession, a rainbow flag): it is kept
// only straight after an emoji (with its optional variation selector or skin tone) and straight before another emoji, so
// it cannot hide anywhere else. Variation selectors (U+FE0F) and skin tones are ordinary characters and stay.
const MESSAGE_CLEANER = /(\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]*\u200d)(?=\p{Extended_Pictographic})|[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;

/** The cleaned text, or MESSAGE_EMPTY / MESSAGE_TOO_LONG. Anything that is not text is an invalid request. */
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

function decodeMessage_(stored) {
  return stored.charAt(0) === MESSAGE_PREFIX ? stored.slice(1) : stored; // a row typed by hand has no prefix
}
