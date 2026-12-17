// TEMPORARY editor tools. The one maintained template: "npm run maintenance:<dev|prod>:start" copies it to
// src/backend/EditorTools.js and "npm run maintenance:<dev|prod>:end" removes it. Never commit or deploy the copy.
//
// Every top-level function of a web app can be called from the browser, so the copy exists only while the manifest's
// web app access is MYSELF (scripts/clasp-env.js enforces this and never deploys it). Each helper below also refuses
// unless the script owner runs it from the editor inside the MAINTENANCE_UNTIL window.

function setupDatabaseLogged() {
  const result = setupDatabase_();
  console.log(JSON.stringify(result));
  return result;
}

// DEV only: the helper refuses in any other environment.
function diagnoseDatabaseLogged() {
  const result = diagnoseDatabase_();
  console.log(JSON.stringify({ ok: result.ok }));
  return { ok: result.ok };
}

function setupPhotoFolderLogged() {
  const result = setupPhotoFolder_();
  console.log(JSON.stringify(result));
  return result;
}

// Needs ONBOARD_NAME and ONBOARD_EMAIL (optional ONBOARD_TELEGRAM, ONBOARD_POSITION). Logs its own summary.
function onboardRoommateLogged() {
  return onboardRoommate_();
}

// Needs ACCOUNT_MEMBER_CODE, ACCOUNT_USERNAME and ACCOUNT_TEMP_PASSWORD (optional ACCOUNT_ROLE). The password is never logged.
function createAccountLogged() {
  return createAccount_();
}

// Needs ACCOUNT_MEMBER_CODE and ACCOUNT_TEMP_PASSWORD; both are deleted afterwards.
function resetAccountPasswordLogged() {
  return resetAccountPassword_();
}

// Needs RESOLVE_DUE_DAY (the Sunday, YYYY-MM-DD) and RESOLVE_REASON.
function resolveOverdueTurnLogged() {
  return resolveOverdueTurn_();
}

// Logs the cleaning reminder text (for whoever holds the current turn), whether that person has a private chat and
// whether a real send would happen. Never sends.
function previewFridayReminderLogged() {
  const result = previewFridayReminder_();
  console.log(JSON.stringify({ hasChat: result.hasChat, wouldSend: result.wouldSend, missing: result.missing }));
  return result;
}

// Replaces any cleaning reminder trigger with exactly one (Friday, 09:00-10:00 Berlin). Sends nothing.
function installFridayReminderLogged() {
  return installFridayReminder_();
}

function removeFridayReminderLogged() {
  return removeFridayReminder_();
}

// Logs counts only: whether rent notifications are on, how many private chats are set and how many reminders a run today would send. Never sends.
function previewRentReminderLogged() {
  const result = previewRentReminder_();
  console.log(JSON.stringify(result));
  return result;
}

// Replaces any rent reminder trigger with exactly one (daily, 09:00-10:00 Berlin; it sends only on the 10th, 15th, 20th, 25th and 30th). Sends nothing.
function installRentReminderLogged() {
  return installRentReminder_();
}

function removeRentReminderLogged() {
  return removeRentReminder_();
}

// Read-only: authorizes the mail scope and logs the remaining daily quota (a number, no address).
function mailCheckLogged() {
  assertMaintenanceAllowed_();
  const result = { remainingDailyQuota: MailApp.getRemainingDailyQuota() };
  console.log(JSON.stringify(result));
  return result;
}
