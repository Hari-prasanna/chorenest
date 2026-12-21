/**
 * Every browser-callable function (google.script.run, the web app and the reminder trigger) in one place. Each is a
 * thin wrapper that runs its implementation (the same name with a trailing "_", in the file that owns the feature)
 * through observe_, which records the request ID, operation, outcome, error code and duration (Monitor.js).
 * The wrapper adds nothing else: arguments, results and exceptions pass through unchanged. (changePasswordApi_
 * and signOutApi_ avoid the names of Auth.js functions that already exist.)
 *
 * A new browser-callable function belongs here, and in the authorization table (test/authorization.test.js).
 */
function acceptSwap(request) {
  return observe_('acceptSwap', acceptSwap_, request);
}

function adminAddRoommate(request) {
  return observe_('adminAddRoommate', adminAddRoommate_, request);
}

function adminChangeRole(request) {
  return observe_('adminChangeRole', adminChangeRole_, request);
}

function adminCreateInvitation(request) {
  return observe_('adminCreateInvitation', adminCreateInvitation_, request);
}

function adminDisableSignIn(request) {
  return observe_('adminDisableSignIn', adminDisableSignIn_, request);
}

function adminEndSessions(request) {
  return observe_('adminEndSessions', adminEndSessions_, request);
}

function adminHealthCheck(request) {
  return observe_('adminHealthCheck', adminHealthCheck_, request);
}

function adminLinkTelegramChat(request) {
  return observe_('adminLinkTelegramChat', adminLinkTelegramChat_, request);
}

function adminListFeedback(request) {
  return observe_('adminListFeedback', adminListFeedback_, request);
}

function adminListAccounts(request) {
  return observe_('adminListAccounts', adminListAccounts_, request);
}

function adminMonitoringSummary(request) {
  return observe_('adminMonitoringSummary', adminMonitoringSummary_, request);
}

function adminProvisionAccount(request) {
  return observe_('adminProvisionAccount', adminProvisionAccount_, request);
}

function adminResetSignIn(request) {
  return observe_('adminResetSignIn', adminResetSignIn_, request);
}

function adminSetFeedbackStatus(request) {
  return observe_('adminSetFeedbackStatus', adminSetFeedbackStatus_, request);
}

function attachCleaningPhoto(request) {
  return observe_('attachCleaningPhoto', attachCleaningPhoto_, request);
}

function checkTelegramPairing(request) {
  return observe_('checkTelegramPairing', checkTelegramPairing_, request);
}

function confirmTelegramPairing(request) {
  return observe_('confirmTelegramPairing', confirmTelegramPairing_, request);
}

function cancelRentPayment(request) {
  return observe_('cancelRentPayment', cancelRentPayment_, request);
}

function cancelSwap(request) {
  return observe_('cancelSwap', cancelSwap_, request);
}

function cancelVacation(request) {
  return observe_('cancelVacation', cancelVacation_, request);
}

function changePassword(request) {
  return observe_('changePassword', changePasswordApi_, request);
}

function declineSwap(request) {
  return observe_('declineSwap', declineSwap_, request);
}

function deleteCleaningPhoto(request) {
  return observe_('deleteCleaningPhoto', deleteCleaningPhoto_, request);
}

function doGet(event) {
  return observe_('doGet', doGet_, event);
}

function endVacation(request) {
  return observe_('endVacation', endVacation_, request);
}

function exportCleaningHistory(request) {
  return observe_('exportCleaningHistory', exportCleaningHistory_, request);
}

function getCleaningPhoto(request) {
  return observe_('getCleaningPhoto', getCleaningPhoto_, request);
}

function getLeaderboard(request) {
  return observe_('getLeaderboard', getLeaderboard_, request);
}

function getMemberProfile(request) {
  return observe_('getMemberProfile', getMemberProfile_, request);
}

function getRentOverview(request) {
  return observe_('getRentOverview', getRentOverview_, request);
}

function getRotationSchedule(request) {
  return observe_('getRotationSchedule', getRotationSchedule_, request);
}

function listCleaningHistory(request) {
  return observe_('listCleaningHistory', listCleaningHistory_, request);
}

function listRentPayments(request) {
  return observe_('listRentPayments', listRentPayments_, request);
}

function listSwaps(request) {
  return observe_('listSwaps', listSwaps_, request);
}

function listVacations(request) {
  return observe_('listVacations', listVacations_, request);
}

function markCleaned(request) {
  return observe_('markCleaned', markCleaned_, request);
}

function requestSwap(request) {
  return observe_('requestSwap', requestSwap_, request);
}

function runFridayReminder(event) {
  return observe_('runFridayReminder', runFridayReminder_, event);
}

function runRentReminder(event) {
  return observe_('runRentReminder', runRentReminder_, event);
}

function saveVacation(request) {
  return observe_('saveVacation', saveVacation_, request);
}

function listRentStatuses(request) {
  return observe_('listRentStatuses', listRentStatuses_, request);
}

function dismissWelcome(request) {
  return observe_('dismissWelcome', dismissWelcome_, request);
}

function setMyAvatar(request) {
  return observe_('setMyAvatar', setMyAvatar_, request);
}

function setRentStatus(request) {
  return observe_('setRentStatus', setRentStatus_, request);
}

function signIn(request) {
  return observe_('signIn', signIn_, request);
}

function registerWithInvitation(request) {
  return observe_('registerWithInvitation', registerWithInvitation_, request);
}

function requestPasswordReset(request) {
  return observe_('requestPasswordReset', requestPasswordReset_, request);
}

function verifyPasswordReset(request) {
  return observe_('verifyPasswordReset', verifyPasswordReset_, request);
}

function completePasswordReset(request) {
  return observe_('completePasswordReset', completePasswordReset_, request);
}

function signOut(request) {
  return observe_('signOut', signOutApi_, request);
}

function startTelegramPairing(request) {
  return observe_('startTelegramPairing', startTelegramPairing_, request);
}

function submitFeedback(request) {
  return observe_('submitFeedback', submitFeedback_, request);
}

function submitRentPayment(request) {
  return observe_('submitRentPayment', submitRentPayment_, request);
}

function updateVacation(request) {
  return observe_('updateVacation', updateVacation_, request);
}
