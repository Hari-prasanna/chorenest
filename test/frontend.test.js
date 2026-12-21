'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DEV_SPREADSHEET_ID, FIXTURES, FakeSpreadsheet, asSignedIn, fixtureSheet, loadProject, plain } = require('./support/appsScript');

const FRONTEND_DIR = path.join(__dirname, '..', 'src', 'frontend');
const read = (file) => fs.readFileSync(path.join(FRONTEND_DIR, file), 'utf8');
const scriptOf = (file) => read(file).match(/<script>([\s\S]*)<\/script>/)[1];

/**
 * Runs the real page scripts against a fake browser: document, theme toggle, localStorage, matchMedia and
 * google.script.run. `storage` can be shared between two loads to simulate a page reload.
 */
const SESSION_KEY = 'chorenest-session';
const FAR_FUTURE = '2099-01-01T00:00:00.000Z';
/** The signed-in roommate as the server reports it (Hari holds the ADMIN role in these tests). */
const viewerOf = (name, extra = {}) => ({ roommate_id: `id-${name}`, name, role: name === 'Hari' ? 'ADMIN' : 'ROOMMATE', must_change_password: false, welcome_dismissed: true, ...extra });

/**
 * Loads the real page scripts with a fake DOM. `as` signs the page in as that roommate: a stored session, and the
 * fake server adds them as `viewer` to good schedule answers. The default is Jijo, who is not the current assignee;
 * `as: null` starts signed out.
 */
function loadFrontend({ storage = new Map(), systemDark = false, storageBlocked = false, as = 'Jijo', welcome = false, environment = 'DEV', invite = '' } = {}) {
  // A first-time member (welcome: true) sees the welcome card; the other tests start as if it was dismissed on the server.
  if (as && !storageBlocked && !storage.has(SESSION_KEY)) storage.set(SESSION_KEY, JSON.stringify({ token: `token-${as}`, expires_at: FAR_FUTURE }));
  let viewer = as ? viewerOf(as, welcome ? { welcome_dismissed: false } : {}) : null;
  const element = () => ({
    innerHTML: '',
    attributes: {},
    listeners: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return name in this.attributes ? this.attributes[name] : null;
    },
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  });
  const app = element();
  const whoText = element();
  const markAction = element();
  const dialog = element();
  dialog.open = false;
  dialog.opened = 0;
  dialog.showModal = function () {
    this.open = true;
    this.opened++;
  };
  dialog.close = function () {
    this.open = false;
  };
  const root = element();
  const toggle = element();
  const buttons = ['light', 'dark', 'system'].map((choice) => {
    const button = element();
    button.attributes['data-choice'] = choice;
    return button;
  });
  toggle.querySelectorAll = () => buttons;

  const vacationDialog = element();
  vacationDialog.open = false;
  vacationDialog.showModal = function () {
    this.open = true;
  };
  vacationDialog.close = function () {
    this.open = false;
  };
  const profileDialog = element();
  profileDialog.open = false;
  profileDialog.showModal = function () {
    this.open = true;
  };
  profileDialog.close = function () {
    this.open = false;
  };
  const profileButton = element();
  const authScreen = Object.assign(element(), { hidden: false });
  const mainContent = Object.assign(element(), { hidden: true });
  const input = (type = 'text') => Object.assign(element(), { value: '', type, focused: 0, focus() { this.focused++; } });
  const adminDialog = element();
  adminDialog.open = false;
  adminDialog.showModal = function () {
    this.open = true;
  };
  adminDialog.close = function () {
    this.open = false;
  };
  const authInputs = {
    'sign-in-username': input(),
    'sign-in-password': input('password'),
    'current-password': input('password'),
    'new-password': input('password'),
    'repeat-password': input('password'),
    'reset-email': input(),
    'reset-code': input(),
    'telegram-code': input(),
  };
  const swapDialog = element();
  swapDialog.open = false;
  swapDialog.showModal = function () {
    this.open = true;
  };
  swapDialog.close = function () {
    this.open = false;
  };
  const feedbackDialog = element();
  feedbackDialog.open = false;
  feedbackDialog.showModal = function () {
    this.open = true;
  };
  feedbackDialog.close = function () {
    this.open = false;
  };
  const feedbackText = Object.assign(element(), { value: '' });
  const rentDialog = element();
  rentDialog.open = false;
  rentDialog.showModal = function () {
    this.open = true;
  };
  rentDialog.close = function () {
    this.open = false;
  };
  const pageElement = element();
  pageElement.attributes['data-app-version'] = '1.1.0-test';
  pageElement.attributes['data-environment'] = environment;
  pageElement.attributes['data-invite'] = invite;
  const helpDialog = element();
  helpDialog.open = false;
  helpDialog.showModal = function () {
    this.open = true;
  };
  helpDialog.close = function () {
    this.open = false;
  };
  const welcomeCard = Object.assign(element(), { hidden: true });
  const memberDialog = element();
  memberDialog.open = false;
  memberDialog.showModal = function () {
    this.open = true;
  };
  memberDialog.close = function () {
    this.open = false;
  };
  const photoDialog = element();
  photoDialog.open = false;
  photoDialog.showModal = function () {
    this.open = true;
  };
  photoDialog.close = function () {
    this.open = false;
  };
  const fileInput = () => {
    const input = element();
    input.files = [];
    input.value = '';
    input.clicks = 0;
    input.click = function () {
      this.clicks++;
    };
    return input;
  };
  const photoCamera = fileInput();
  const photoGallery = fileInput();
  const photoSlot = element();
  const swapInputs = {
    'swap-mine': input(),
    'swap-theirs': input(),
    'swap-preview-slot': element(),
  };
  const adminInputs = {
    'admin-name': input(),
    'admin-email': input(),
    'admin-telegram': input(),
    'admin-username': input(),
    'admin-role-admin': Object.assign(input('radio'), { checked: false }),
    'temp-password': Object.assign(element(), { textContent: '' }),
    'copy-status': Object.assign(element(), { textContent: '' }),
  };
  const tabs = element();
  const plansSections = element();
  const sectionButtons = ['vacation', 'swaps'].map((name) => {
    const button = element();
    button.setAttribute('data-section', name);
    return button;
  });
  plansSections.querySelectorAll = () => sectionButtons;
  const tabButtons = ['schedule', 'plans', 'history', 'rent'].map((name) => {
    const button = element();
    button.attributes['data-tab'] = name;
    button.attributes['aria-current'] = name === 'schedule' ? 'page' : 'false';
    return button;
  });
  tabs.querySelectorAll = () => tabButtons;
  const panels = {
    schedule: Object.assign(element(), { hidden: false }),
    plans: Object.assign(element(), { hidden: true }),
    vacation: Object.assign(element(), { hidden: true }), // sections of Plans
    swaps: Object.assign(element(), { hidden: true }),
    history: Object.assign(element(), { hidden: true }),
    rent: Object.assign(element(), { hidden: true }),
    admin: Object.assign(element(), { hidden: true }),
  };
  const scrollEl = element();
  const timers = [];
  const viewport = { height: 800, offsetTop: 0, listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; } };
  const windowStub = { localStorage: null, matchMedia: null, innerHeight: 800, visualViewport: viewport };
  const documentListeners = {};
  const awaySlot = element();
  const startInput = Object.assign(element(), { value: '' });
  const returnInput = Object.assign(element(), { value: '' });

  const media = {
    matches: systemDark,
    listener: null,
    addEventListener(type, listener) {
      this.listener = listener;
    },
  };
  const localStorage = {
    getItem(key) {
      if (storageBlocked) throw new Error('SecurityError');
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      if (storageBlocked) throw new Error('SecurityError');
      storage.set(key, value);
    },
    removeItem(key) {
      if (storageBlocked) throw new Error('SecurityError');
      storage.delete(key);
    },
  };

  const pending = [];
  const calls = [];
  const callArguments = [];
  const run = {
    withSuccessHandler(success) {
      this.success = success;
      return this;
    },
    withFailureHandler(failure) {
      this.failure = failure;
      return this;
    },
  };
  for (const name of ['getRotationSchedule', 'attachCleaningPhoto', 'getCleaningPhoto', 'deleteCleaningPhoto', 'requestPasswordReset', 'verifyPasswordReset', 'completePasswordReset', 'getLeaderboard', 'getMemberProfile', 'setMyAvatar', 'markCleaned', 'listVacations', 'saveVacation', 'cancelVacation', 'updateVacation', 'endVacation', 'signIn', 'changePassword', 'signOut', 'dismissWelcome',
    'confirmTelegramPairing', 'listCleaningHistory', 'exportCleaningHistory', 'listSwaps', 'requestSwap', 'acceptSwap', 'declineSwap', 'cancelSwap', 'adminListAccounts', 'adminAddRoommate', 'adminProvisionAccount', 'adminResetSignIn', 'adminDisableSignIn', 'adminEndSessions', 'adminChangeRole', 'adminMonitoringSummary', 'adminHealthCheck', 'submitFeedback', 'adminListFeedback', 'adminSetFeedbackStatus', 'listRentPayments', 'submitRentPayment', 'cancelRentPayment', 'listRentStatuses', 'setRentStatus', 'getRentOverview', 'startTelegramPairing', 'checkTelegramPairing', 'adminLinkTelegramChat', 'adminCreateInvitation']) {
    run[name] = function (...args) {
      calls.push(name);
      callArguments.push(JSON.parse(JSON.stringify(args))); // plain data, as google.script.run would send it
      pending.push({ name, success: this.success, failure: this.failure });
    };
  }
  // Like the server: a good schedule says who is signed in; a successful sign-in changes who that is.
  const answer = (entry, result) => {
    if ((entry.name === 'signIn' || entry.name === 'changePassword') && result && result.ok === true) viewer = result.viewer;
    entry.success(entry.name === 'getRotationSchedule' && result && result.ok === true && !result.viewer && viewer ? { ...result, viewer } : result);
  };
  const elements = {
    'theme-toggle': toggle,
    'who-text': whoText,
    'mark-action': markAction,
    'confirm-dialog': dialog,
    'vacation-dialog': vacationDialog,
    'profile-dialog': profileDialog,
    'profile-button': profileButton,
    'welcome-card': welcomeCard,
    'help-dialog': helpDialog,
    'auth-screen': authScreen,
    'admin-dialog': adminDialog,
    'swap-dialog': swapDialog,
    'feedback-dialog': feedbackDialog,
    'feedback-text': feedbackText,
    'rent-dialog': rentDialog,
    page: pageElement,
    'member-dialog': memberDialog,
    'photo-dialog': photoDialog,
    'photo-camera': photoCamera,
    'photo-gallery': photoGallery,
    'photo-prompt-slot': photoSlot,
    scroll: scrollEl,
    ...swapInputs,
    'panel-admin': panels.admin,
    ...adminInputs,
    'main-content': mainContent,
    ...authInputs,
    tabs,
    'panel-schedule': panels.schedule,
    'panel-plans': panels.plans,
    'plans-sections': plansSections,
    'panel-vacation': panels.vacation,
    'panel-swaps': panels.swaps,
    'panel-history': panels.history,
    'panel-rent': panels.rent,
    'vacation-start': startInput,
    'vacation-return': returnInput,
    'away-slot': awaySlot,
  };
  // Downloads: a temporary link plus a Blob URL, as the page makes them.
  const downloads = [];
  const blobs = new Map();
  const downloadFlags = { blocked: false };
  const properties = {};
  root.style = { setProperty: (name, value) => { properties[name] = value; }, removeProperty: (name) => { delete properties[name]; } };
  const document = {
    documentElement: root,
    hidden: false,
    addEventListener: (type, listener) => { documentListeners[type] = listener; },
    getElementById: (id) => elements[id] || app,
    querySelectorAll: () => buttons, // the Light / Dark / System buttons of the profile menu
    createElement: () => ({ click() { downloads.push({ href: this.href, download: this.download, text: blobs.get(this.href) }); } }),
    body: { appendChild() {}, removeChild() {} },
  };
  windowStub.localStorage = localStorage;
  windowStub.matchMedia = () => media;
  let timerId = 0;
  const context = vm.createContext({
    document,
    window: windowStub,
    setInterval: (callback, ms) => { timers.push({ id: ++timerId, callback, ms }); return timerId; },
    clearInterval: (id) => { const at = timers.findIndex((timer) => timer.id === id); if (at !== -1) timers.splice(at, 1); },
    google: { script: { run } },
    navigator: {},
    Blob: class { constructor(parts, options) { this.text = parts.join(''); this.type = options.type; } },
    URL: {
      createObjectURL: (blob) => {
        if (downloadFlags.blocked) throw new Error('blocked');
        const url = 'blob:test-' + (blobs.size + 1);
        blobs.set(url, blob.text);
        return url;
      },
      revokeObjectURL() {},
    },
  });
  // The page's clock is the real one, moved forward by page.advance(ms).
  vm.runInContext('(() => { const Real = Date; let offset = 0; globalThis.__advance = (ms) => { offset += ms; }; globalThis.Date = class extends Real { constructor(...args) { super(...(args.length ? args : [Real.now() + offset])); } static now() { return Real.now() + offset; } }; })();', context);
  vm.runInContext(scriptOf('Storage.html'), context);
  vm.runInContext(scriptOf('Theme.html'), context);
  const themeAtLoad = root.attributes['data-theme'];
  vm.runInContext(scriptOf('ScheduleView.html'), context);
  vm.runInContext(scriptOf('VacationView.html'), context);
  vm.runInContext(scriptOf('FeedbackView.html'), context);
  vm.runInContext(scriptOf('HelpView.html'), context);
  vm.runInContext(scriptOf('HistoryView.html'), context);
  vm.runInContext(scriptOf('RentView.html'), context);
  vm.runInContext(scriptOf('LeaderboardView.html'), context);
  vm.runInContext(scriptOf('SwapView.html'), context);
  vm.runInContext(scriptOf('MemberView.html'), context);
  vm.runInContext(scriptOf('PhotoView.html'), context);
  vm.runInContext(scriptOf('Session.html'), context);
  vm.runInContext(scriptOf('Diagnostics.html'), context);
  vm.runInContext(scriptOf('LoginView.html'), context);
  vm.runInContext(scriptOf('AdminView.html'), context);
  vm.runInContext(scriptOf('MonitoringView.html'), context);
  vm.runInContext(scriptOf('Shell.html'), context);
  vm.runInContext(scriptOf('App.html'), context);

  return {
    setClipboard: (writeText) => { context.navigator = { clipboard: { writeText } }; },
    app,
    awaySlot,
    whoText,
    markAction,
    dialog,
    vacationDialog,
    profileDialog,
    profileButton,
    welcomeCard,
    helpDialog,
    welcomeClick: (action) => welcomeCard.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    helpClick: (action) => helpDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    authScreen,
    mainContent,
    authInputs,
    adminDialog,
    adminInputs,
    swapDialog,
    feedbackDialog,
    feedbackText,
    feedbackClick: (action, attributes = {}) => feedbackDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    feedbackEscape: () => feedbackDialog.listeners.cancel({ preventDefault() {} }),
    openFeedback() {
      this.openProfile();
      this.profileClick('open-feedback');
    },
    swapInputs,
    memberDialog,
    photoDialog,
    photoCamera,
    photoGallery,
    photoSlot,
    scrollEl,
    viewport,
    timers,
    rootProperties: properties,
    rootAttribute: (name) => root.attributes[name],
    tickTimers: () => timers.slice().forEach((timer) => timer.callback()),
    setHidden: (hidden) => { document.hidden = hidden; if (documentListeners.visibilitychange) documentListeners.visibilitychange(); },
    keyboard: (height) => { viewport.height = height; viewport.listeners.resize(); },
    photoClick: (action, attributes = {}) => photoDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    photoEscape: () => photoDialog.listeners.cancel({ preventDefault() {} }),
    appClick: (action, attributes = {}) => app.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    memberClick: (action, attributes = {}) => memberDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    memberEscape: () => memberDialog.listeners.cancel({ preventDefault() {} }),
    cardClick: (id) => app.listeners.click({ target: { getAttribute: (name) => ({ 'data-action': 'open-member', 'data-roommate-id': id })[name] || null } }),
    swapPanelClick: (action, attributes = {}) => panels.swaps.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    swapDialogClick: (action) => swapDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    swapChange: () => swapDialog.listeners.change({ target: {} }),
    swapEscape: () => swapDialog.listeners.cancel({ preventDefault() {} }),
    adminPanelClick: (action, attributes = {}) => panels.admin.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    adminPanelChange: (filter, value) => panels.admin.listeners.change({ target: { getAttribute: (name) => (name === 'data-filter' ? filter : null), value } }),
    adminDialogClick: (action) => adminDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    adminEscape: () => adminDialog.listeners.cancel({ preventDefault() {} }),
    advance: (ms) => context.__advance(ms),
    authSubmit: (form) => authScreen.listeners.submit({ target: { getAttribute: (name) => (name === 'data-form' ? form : null) }, preventDefault() {} }),
    authClick: (action, attributes = {}) => authScreen.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    signedIn: () => !mainContent.hidden && !tabs.hidden && authScreen.hidden,
    panels,
    tabButtons,
    tabs,
    tabClick: (tab) => tabs.listeners.click({ target: tabButtons.find((b) => b.attributes['data-tab'] === tab) || { getAttribute: () => null } }),
    tabsClickElsewhere: () => tabs.listeners.click({ target: { getAttribute: () => null } }),
    shown: () => Object.keys(panels).filter((name) => !panels[name].hidden && name !== 'vacation' && name !== 'swaps'), // sections of Plans are in plansShown
    plansShown: () => ['vacation', 'swaps'].filter((name) => !panels[name].hidden),
    plansSections,
    sectionClick: (section) => plansSections.listeners.click({ target: { getAttribute: (name) => (name === 'data-section' ? section : null) } }),
    openPlans: (section) => {
      tabs.listeners.click({ target: tabButtons.find((b) => b.attributes['data-tab'] === 'plans') });
      if (section) plansSections.listeners.click({ target: { getAttribute: (name) => (name === 'data-section' ? section : null) } });
    },
    current: () => tabButtons.filter((b) => b.attributes['aria-current'] === 'page').map((b) => b.attributes['data-tab']),
    openProfile: () => profileButton.listeners.click({ target: profileButton }),
    profileClick: (action) => profileDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    setDates: (start, back) => {
      startInput.value = start;
      returnInput.value = back;
    },
    vacationClick: (action, attributes = {}) =>
      vacationDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    panelClick: (action, attributes = {}) =>
      panels.vacation.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    clickApp: (action) => app.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    clickMark: () => app.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? 'mark-cleaned' : null) } }),
    dialogClick: (action) => dialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    historyClick: (action, attributes = {}) =>
      panels.history.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    rentClick: (action, attributes = {}) =>
      panels.rent.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : attributes[name] || null) } }),
    rentDialog,
    rentType: (id, value) => (id.startsWith('rent-status') ? panels.rent : rentDialog).listeners.input({ target: { id, value } }),
    rentSubmit: () => (rentDialog.open ? rentDialog : panels.rent).listeners.submit({ preventDefault() {} }),
    rentDialogClick: (action) => rentDialog.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? action : null) } }),
    rentDialogEscape: () => rentDialog.listeners.cancel({ preventDefault() {} }),
    rentCheck: (checked) => rentDialog.listeners.change({ target: { id: 'rent-paid-full', checked } }),
    downloads,
    downloadFlags,
    calls,
    callArguments,
    storage,
    themeAtLoad,
    theme: () => root.attributes['data-theme'],
    pressed: () => Object.fromEntries(buttons.map((b) => [b.attributes['data-choice'], b.attributes['aria-pressed']])),
    // The menu's own buttons go through the profile menu's click handler; the header's sun/moon button flips Light and Dark.
    chooseTheme: (choice) => profileDialog.listeners.click({ target: buttons.find((b) => b.attributes['data-choice'] === choice) }),
    clickToggleElsewhere: () => profileDialog.listeners.click({ target: { getAttribute: () => null } }),
    flipTheme: () => toggle.listeners.click({ target: toggle }),
    toggleLabel: () => toggle.attributes['aria-label'],
    setSystemDark: (dark) => {
      media.matches = dark;
      media.listener();
    },
    view: (name) => vm.runInContext(name, context),
    succeed: (result) => answer(pending[pending.length - 1], result),
    succeedCall: (index, result) => answer(pending[index], result),
    failCall: (index) => pending[index].failure(new Error('network')),
    fail: (error = new Error('network')) => pending[pending.length - 1].failure(error),
    clickRetry: () => app.listeners.click({ target: { getAttribute: (name) => (name === 'data-action' ? 'retry' : null) } }),
    clickElsewhere: () => app.listeners.click({ target: { getAttribute: () => null } }),
  };
}

/** The text a visitor reads: tags and decorative (aria-hidden) avatars, glyphs and icons are dropped. */
const textOf = (html) =>
  html.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// Weekend n: Saturday 2026-01-17 + 7n, due Monday 00:00 Berlin (winter time, so 23:00Z the evening before).
const person = (name, id = `id-${name}`) => ({ roommate_id: id, name });
function turn(name, weekend = 0, extra = {}) {
  return {
    rotation_id: `slot-${name}`,
    owner: person(name),
    assignee: person(name),
    swap_id: null,
    skipped: [],
    vacation_conflict_id: null,
    opens_at: new Date(Date.UTC(2026, 0, 11 + 7 * weekend, 23)).toISOString(), // Monday 00:00 Berlin
    weekend_starts_at: new Date(Date.UTC(2026, 0, 16 + 7 * weekend, 23)).toISOString(),
    due_at: new Date(Date.UTC(2026, 0, 18 + 7 * weekend, 23)).toISOString(),
    ...extra,
  };
}

function schedule({ current = {}, upcoming, roommates, viewer } = {}) {
  return {
    ...(viewer ? { viewer } : {}),
    ok: true,
    environment: 'DEV',
    generated_at: '2026-01-13T12:00:00.000Z',
    current: { ...turn('Hari', 0), status: 'pending', ...current },
    upcoming: upcoming || [turn('Jijo', 1), turn('Arun', 2), turn('Hari', 3)],
    roommates: roommates || [person('Arun'), person('Hari'), person('Jijo')],
  };
}

// After the first schedule answer the page asks for the household vacations once.
const LOADED = ['getRotationSchedule', 'listVacations'];
const failure = (code) => ({ ok: false, error: { code, message: 'Server detail that visitors must not see' } });

// Loading and success

test('shows a loading state while waiting, then the schedule', () => {
  const page = loadFrontend();
  assert.deepEqual(page.calls, ['getRotationSchedule']);
  assert.match(page.app.innerHTML, /Loading schedule/);
  assert.equal(page.app.attributes['aria-busy'], 'true');

  page.succeed(schedule());
  assert.equal(page.app.attributes['aria-busy'], 'false');
  assert.doesNotMatch(page.app.innerHTML, /Loading schedule/);
});

test('shows the current cleaner, task, weekend, due date and status', () => {
  const page = loadFrontend(); // Jijo: someone else's turn is a plain card
  page.succeed(schedule());
  const html = page.app.innerHTML;
  assert.match(textOf(html), /Current turn Pending Hari’s turn Entire Home · Sat 17 – Sun 18 Jan · due end of Sun 18 Jan/);
  assert.match(html, /<section class="card current-card" id="current-turn"/);
  assert.match(html, /badge-pending/);
  assert.doesNotMatch(html, /is-overdue|class="card hero/, 'the yellow card is only for your own open turn');

  const own = loadFrontend({ as: 'Hari' });
  own.succeed(schedule());
  assert.match(textOf(own.app.innerHTML), /Your turn Pending 17–18 Jan Entire Home · due end of Sun 18 Jan Time to give the nest some love\. Mark as cleaned/);
  assert.match(own.app.innerHTML, /<section class="card hero" id="current-turn"/);
  assert.equal((own.app.innerHTML.match(/id="current-turn"/g) || []).length, 1, 'one current-turn card');
});

test('your next turn leads with explicit forecast dates and says they can move; a roommate off the roster gets none', () => {
  const page = loadFrontend(); // Jijo is next
  page.succeed(schedule());
  const html = page.app.innerHTML;
  assert.match(textOf(html), /^Schedule Your next turn Forecast Sat 24 – Sun 25 Jan Entire Home · due end of Sun 25 Jan This date can move if an earlier turn runs late, or with a new vacation or swap\. Current turn/);
  assert.ok(html.indexOf('class="card mine-card"') < html.indexOf('id="current-turn"'), 'your turn first');
  assert.doesNotMatch(textOf(html), /Next weekend|In \d+ weekends|is cleaning/);

  const later = loadFrontend({ as: 'Kim' });
  later.succeed(schedule({ roommates: [person('Arun'), person('Hari'), person('Jijo'), person('Kim')] }));
  assert.match(textOf(later.app.innerHTML), /Your next turn Not in the forecast yet The schedule forecasts the current turn and the next 3\. Yours isn’t among them\./);
  assert.match(later.app.innerHTML, /class="card mine-card is-quiet"/);

  const stranger = loadFrontend({ as: 'Zed' });
  stranger.succeed(schedule());
  assert.doesNotMatch(stranger.app.innerHTML, /mine-card|class="step is-you"|mark-cleaned/);
  assert.match(textOf(stranger.app.innerHTML), /Current turn Pending Hari’s turn/);
});

test('your next turn passes over a forecast turn your vacation will skip; Coming up still lists it with the reason', () => {
  const as = (upcoming) => {
    const page = loadFrontend(); // Jijo; the current turn is Hari's
    page.succeed(schedule({ upcoming }));
    const text = textOf(page.app.innerHTML);
    return { mine: text.match(/Your next turn (.*?) Current turn/)[1], comingUp: text.slice(text.indexOf('Coming up')) };
  };
  const SKIP_NOTE = 'Jijo is away, so this turn will be skipped.';

  // No conflict: the first of your turns is the forecast.
  assert.match(as([turn('Jijo', 1), turn('Arun', 2), turn('Jijo', 3)]).mine, /^Forecast Sat 24 – Sun 25 Jan/);

  // A conflicted turn, then an eligible one: the eligible one is the forecast, and both stay in Coming up.
  const later = as([turn('Jijo', 1, { vacation_conflict_id: 'v-jijo' }), turn('Arun', 2), turn('Jijo', 3)]);
  assert.match(later.mine, /^Forecast Sat 7 – Sun 8 Feb/);
  assert.ok(later.comingUp.includes('Sat 24 – Sun 25 Jan') && later.comingUp.includes(SKIP_NOTE));

  // A conflicted turn and nothing after it: no date is predicted.
  const none = as([turn('Jijo', 1, { vacation_conflict_id: 'v-jijo' }), turn('Arun', 2), turn('Hari', 3)]);
  assert.equal(none.mine, 'Not in the forecast yet The schedule forecasts the current turn and the next 3. Yours among them will be skipped while you’re away.');
  assert.ok(none.comingUp.includes(SKIP_NOTE));

  // An accepted swap: covering Arun's turn is eligible (a swap carries no conflict), right after your own skipped turn.
  const swapped = as([turn('Jijo', 1, { vacation_conflict_id: 'v-jijo' }), turn('Arun', 2, { assignee: person('Jijo'), swap_id: 'swap-1' }), turn('Hari', 3)]);
  assert.match(swapped.mine, /^Forecast Sat 31 Jan – Sun 1 Feb .* Covering for Arun \(swap\)\.$/);
  assert.ok(swapped.comingUp.includes(SKIP_NOTE));
});

/** The names listed under "Coming up", in order. */
const comingUpNames = (html) => [...html.matchAll(/<li><button class="member-card"[\s\S]*?class="name">([^<]*)</g)].map((m) => m[1]);

test('Coming up shows the next three distinct turns; the same roommate may come round again on a later weekend', () => {
  const page = loadFrontend();
  page.succeed(schedule());
  const items = page.app.innerHTML.match(/<li><button class="member-card"[\s\S]*?<\/li>/g).map(textOf);
  assert.deepEqual(items, ['Jijo You Up next Sat 24 – Sun 25 Jan', 'Arun Then Sat 31 Jan – Sun 1 Feb', 'Hari After that Sat 7 – Sun 8 Feb'], 'Hari cleans now and again in three weeks; Jijo is signed in');
  assert.deepEqual([...page.app.innerHTML.matchAll(/class="avatar avatar-\w+ tone-\d" aria-hidden="true">([^<]*)</g)].map((m) => m[1]), ['H', 'J', 'A', 'H']);
  assert.equal((textOf(page.app.innerHTML).match(/Sat 17 – Sun 18 Jan/g) || []).length, 1, 'the current weekend appears once, in the card');
  assert.equal((page.app.innerHTML.match(/class="step is-you"/g) || []).length, 1, 'only the signed-in roommate is tagged');

  const four = loadFrontend();
  four.succeed(schedule({ upcoming: [turn('Jijo', 1), turn('Arun', 2), turn('Kim', 3), turn('Hari', 4)], roommates: [person('Arun'), person('Hari'), person('Jijo'), person('Kim')] }));
  assert.deepEqual(comingUpNames(four.app.innerHTML), ['Jijo', 'Arun', 'Kim'], 'at most three');
});

test('Schedule starts with the same page heading as the other sections, before the current-turn card', () => {
  const page = loadFrontend();
  page.succeed(schedule());
  const html = page.app.innerHTML;
  assert.equal((html.match(/<h2 class="panel-title">Schedule<\/h2>/g) || []).length, 1);
  assert.ok(html.indexOf('panel-title') < html.indexOf('class="card mine-card'));
  assert.ok(html.indexOf('class="card mine-card') < html.indexOf('id="current-turn"'));
});

test('only the exact current assignment is left out, and each weekend is listed once', () => {
  const current = { ...turn('Hari', 0), status: 'overdue' };
  const page = loadFrontend();
  page.succeed(schedule({ current, upcoming: [turn('Hari', 0), turn('Arun', -1), turn('Jijo', 1), turn('Jijo', 1), turn('Hari', 2)] }));
  const html = page.app.innerHTML;
  assert.deepEqual(comingUpNames(html), ['Jijo', 'Hari']);
  assert.equal((textOf(html).match(/Sat 17 – Sun 18 Jan/g) || []).length, 1, 'the current weekend appears once, in the card');

  const alone = loadFrontend();
  alone.succeed(schedule({ upcoming: [turn('Hari', 1), turn('Hari', 2), turn('Hari', 3)], roommates: [person('Hari')] }));
  assert.deepEqual(comingUpNames(alone.app.innerHTML), ['Hari', 'Hari', 'Hari'], 'a single roommate still has later weekends');
});

test('marks an overdue turn, and labels one that has not opened yet', () => {
  const overdue = loadFrontend(); // Jijo: Hari's overdue turn blocks the household, so it comes before Jijo's own card
  overdue.succeed(schedule({ current: { status: 'overdue' } }));
  const html = overdue.app.innerHTML;
  assert.match(html, /<section class="card current-card is-overdue" id="current-turn"/);
  assert.match(html, /badge-overdue/);
  assert.match(textOf(html), /Current turn Overdue Hari’s turn is overdue Entire Home · Sat 17 – Sun 18 Jan · was due end of Sun 18 Jan/);
  assert.ok(html.indexOf('id="current-turn"') < html.indexOf('class="card mine-card"'));

  const own = loadFrontend({ as: 'Hari' });
  own.succeed(schedule({ current: { status: 'overdue' } }));
  assert.match(own.app.innerHTML, /<section class="card hero is-overdue" id="current-turn"/);
  assert.match(textOf(own.app.innerHTML), /Your turn is overdue Overdue 17–18 Jan Entire Home · was due end of Sun 18 Jan Overdue: the nest is waiting for this one\. Mark as cleaned/);

  const waiting = loadFrontend();
  waiting.succeed(schedule({ current: { status: 'waiting' } }));
  assert.match(waiting.app.innerHTML, /badge-waiting/);
  assert.match(textOf(waiting.app.innerHTML), /Current turn Upcoming Hari’s turn opens Mon 12 Jan/);

  // Your own turn that has not opened: it is assigned, so no Forecast label, and no action or promise of one.
  const ownWaiting = loadFrontend({ as: 'Hari' });
  ownWaiting.succeed(schedule({ current: { status: 'waiting' } }));
  const text = textOf(ownWaiting.app.innerHTML);
  assert.match(text, /Your next turn Upcoming Sat 17 – Sun 18 Jan Entire Home · due end of Sun 18 Jan It opens Mon 12 Jan\./);
  assert.doesNotMatch(text, /Forecast Sat|Mark as cleaned|appears/);
  assert.match(ownWaiting.app.innerHTML, /<section class="card mine-card" id="current-turn"/);

  const noOpening = loadFrontend({ as: 'Hari' });
  noOpening.succeed(schedule({ current: { status: 'waiting', opens_at: 'not a date' } }));
  assert.match(textOf(noOpening.app.innerHTML), /It hasn’t opened yet\./, 'a bad opening time falls back to words, not an error');
});

test('explains swapped turns and roommates who are away, in one short note each', () => {
  const page = loadFrontend();
  page.succeed(
    schedule({
      current: { owner: person('Jijo'), assignee: person('Hari'), swap_id: 'swap', vacation_conflict_id: 'vacation', skipped: [person('Kim')] },
      upcoming: [turn('Arun', 1, { skipped: [person('Jijo'), person('Kim')] }), turn('Hari', 2), turn('Jijo', 3)],
    })
  );
  const hero = textOf(page.app.innerHTML.match(/<section class="card current-card[\s\S]*?<\/section>/)[0]);
  assert.match(hero, /Covering for Jijo \(swap\)\. Hari is away, so this turn will be skipped\./);
  assert.equal((page.app.innerHTML.match(/class="note">/g) || []).length, 3, 'two in the card, one in Coming up');
  assert.match(textOf(page.app.innerHTML), /Jijo and Kim are away\./);
  assert.doesNotMatch(textOf(page.app.innerHTML), /has been recorded/);
});

test('your card follows accepted swaps and vacations: the assignee cleans, not the slot owner', () => {
  // Hari covers Jijo's weekend after an accepted swap, so it is Hari's turn and Jijo's card shows his later turn.
  const swapped = { owner: person('Jijo'), assignee: person('Hari'), swap_id: 'swap-1' };
  const hari = loadFrontend({ as: 'Hari' });
  hari.succeed(schedule({ current: swapped }));
  assert.match(textOf(hari.app.innerHTML), /Your turn Pending 17–18 Jan .* Covering for Jijo \(swap\)\. Mark as cleaned/);

  const jijo = loadFrontend();
  jijo.succeed(schedule({ current: swapped, upcoming: [turn('Arun', 1), turn('Jijo', 2, { owner: person('Hari'), swap_id: 'swap-1' })] }));
  const mine = textOf(jijo.app.innerHTML.match(/<section class="card mine-card"[\s\S]*?<\/section>/)[0]);
  assert.match(mine, /Sat 31 Jan – Sun 1 Feb .* Covering for Hari \(swap\)\./);
  assert.doesNotMatch(jijo.app.innerHTML, /mark-cleaned/);

  // A vacation over your forecast turn: the turn will be skipped, so your card gives no date and says why.
  const away = loadFrontend();
  away.succeed(schedule({ upcoming: [turn('Jijo', 1, { vacation_conflict_id: 'v-jijo' }), turn('Arun', 2), turn('Hari', 3)] }));
  const card = textOf(away.app.innerHTML.match(/<section class="card mine-card[^"]*"[\s\S]*?<\/section>/)[0]);
  assert.match(card, /Not in the forecast yet .* Yours among them will be skipped while you’re away\./);
  assert.doesNotMatch(card, /Sat 24 – Sun 25 Jan/);
});

// Berlin time

test('formats dates in Berlin time, including across a month end and the clock change', () => {
  const page = loadFrontend();
  page.succeed(schedule({ upcoming: [turn('Jijo', 2), turn('Arun', 3), turn('Hari', 4)] }));
  assert.match(textOf(page.app.innerHTML), /Sat 31 Jan – Sun 1 Feb/);

  const spring = loadFrontend();
  spring.succeed(
    schedule({ current: { weekend_starts_at: '2026-03-27T23:00:00.000Z', due_at: '2026-03-29T22:00:00.000Z' } })
  );
  assert.match(textOf(spring.app.innerHTML), /Sat 28 – Sun 29 Mar · due end of Sun 29 Mar/, 'Monday 00:00 in summer time is 22:00 UTC on Sunday');
  const springOwn = loadFrontend({ as: 'Hari' });
  springOwn.succeed(schedule({ current: { weekend_starts_at: '2026-03-27T23:00:00.000Z', due_at: '2026-03-29T22:00:00.000Z' } }));
  assert.match(textOf(springOwn.app.innerHTML), /Your turn Pending 28–29 Mar Entire Home · due end of Sun 29 Mar/);
  // A turn that opens on the Monday the clock changes back still opens on Monday in Berlin.
  const autumn = loadFrontend();
  autumn.succeed(schedule({ current: { status: 'waiting', opens_at: '2026-10-25T23:00:00.000Z', weekend_starts_at: '2026-10-30T23:00:00.000Z', due_at: '2026-11-01T23:00:00.000Z' } }));
  assert.match(textOf(autumn.app.innerHTML), /Hari’s turn opens Mon 26 Oct Entire Home · Sat 31 Oct – Sun 1 Nov · due end of Sun 1 Nov/);
});

test('shows the update time in Berlin time', () => {
  const page = loadFrontend();
  page.succeed({ ...schedule(), generated_at: '2026-01-12T23:30:00.000Z' });
  assert.match(textOf(page.app.innerHTML), /Updated Tue 13 Jan, 00:30 · Times in Berlin/);
  const summer = loadFrontend();
  summer.succeed({ ...schedule(), generated_at: '2026-07-01T21:59:00.000Z' });
  assert.match(textOf(summer.app.innerHTML), /Updated Wed 1 Jul, 23:59/);
});

// Escaping and read-only

test('escapes roommate names from the spreadsheet', () => {
  const page = loadFrontend();
  const name = '<img src=x onerror=alert(1)> & "Q" \'R\'';
  page.succeed(
    schedule({ current: { owner: person(name, 'a'), assignee: person(name, 'a'), status: '<b>weird</b>' }, upcoming: [turn(name)] })
  );
  const html = page.app.innerHTML;
  assert.doesNotMatch(html, /<img|<b>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;Q&quot; &#39;R&#39;/);
  assert.match(html, /&lt;b&gt;weird&lt;\/b&gt;/);
});

test('shows a placeholder for a roommate without a name', () => {
  const page = loadFrontend();
  page.succeed(schedule({ current: { owner: person(null, 'x'), assignee: person(null, 'x') } }));
  assert.match(textOf(page.app.innerHTML), /Current turn Pending Unknown roommate’s turn Entire Home/);
  assert.match(page.app.innerHTML, /class="avatar avatar-md tone-\d" aria-hidden="true">U</);
});

test('is read-only: no picker or form on the schedule, and only the two read calls are made', () => {
  const page = loadFrontend(); // Jijo, whose turn it is not
  page.succeed(schedule());
  assert.doesNotMatch(page.app.innerHTML, /<(form|input|textarea|select|a )/);
  assert.deepEqual(page.app.innerHTML.match(/<button[^>]*>/g).map((b) => b.match(/data-action="([^"]+)"/)[1]), ['open-member', 'open-member', 'open-member'], 'someone else’s turn offers no action; the cards only open profiles');
  assert.deepEqual(page.panels.vacation.innerHTML.match(/<button[^>]*>/g), ['<button class="button" type="button" data-action="plan-vacation">'], 'planning your own vacation is always possible');
  page.clickElsewhere();
  assert.deepEqual(page.calls, LOADED);
});

// Empty and error states

test('an empty rotation shows an empty state, not an error', () => {
  const page = loadFrontend();
  page.succeed(failure('ROTATION_EMPTY'));
  const text = textOf(page.app.innerHTML);
  assert.match(text, /No rotation yet/);
  assert.doesNotMatch(text, /Error code/);
  assert.equal(page.app.attributes['aria-busy'], 'false');
});

test('API errors show a plain explanation and the code, never the server message', () => {
  const cases = {
    CONFIG_INVALID: /isn’t set up correctly/,
    SPREADSHEET_UNAVAILABLE: /isn’t set up correctly/,
    DATABASE_NOT_SET_UP: /isn’t set up correctly/,
    DATABASE_ENVIRONMENT_MISMATCH: /isn’t set up correctly/,
    TIMEZONE_MISMATCH: /isn’t set up correctly/,
    SCHEMA_INVALID: /isn’t set up correctly/,
    ROTATION_DATA_INVALID: /rotation data needs attention/,
    INTERNAL_ERROR: /Something went wrong/,
    SOMETHING_NEW: /Something went wrong/,
  };
  for (const [code, title] of Object.entries(cases)) {
    const page = loadFrontend();
    page.succeed(failure(code));
    const text = textOf(page.app.innerHTML);
    assert.match(text, title, code);
    assert.ok(text.includes(`Error code: ${code}`), code);
    assert.doesNotMatch(text, /Server detail/, code);
    assert.match(page.app.innerHTML, /data-action="retry"/, code);
  }
});

test('a failed request shows an error with retry, and retrying loads the schedule', () => {
  const page = loadFrontend();
  page.fail();
  assert.match(textOf(page.app.innerHTML), /Couldn’t reach the server/);
  assert.match(textOf(page.app.innerHTML), /Error code: REQUEST_FAILED/);
  assert.equal(page.app.attributes['aria-busy'], 'false');

  page.clickRetry();
  assert.deepEqual(page.calls, ['getRotationSchedule', 'listVacations', 'getRotationSchedule'], 'vacations are still loaded for their tab');
  assert.match(page.app.innerHTML, /Loading schedule/);
  assert.equal(page.app.attributes['aria-busy'], 'true');

  page.succeed(schedule());
  assert.match(textOf(page.app.innerHTML), /Current turn Pending Hari/);
});

test('malformed responses show an error instead of breaking the page', () => {
  const broken = [
    undefined,
    null,
    'ok',
    {},
    { ok: true },
    { ok: true, current: {}, upcoming: [] },
    { ...schedule(), upcoming: 'none' },
    { ...schedule(), upcoming: [{ ...turn('Jijo'), due_at: 'soon' }] },
    { ...schedule(), generated_at: 'yesterday' },
    { ...schedule(), current: { ...schedule().current, status: undefined } },
    { ok: false },
    // Passes validation but cannot be rendered.
    schedule({ current: { assignee: person(5, 'a') } }),
  ];
  for (const response of broken) {
    const page = loadFrontend();
    assert.doesNotThrow(() => page.succeed(response));
    const text = textOf(page.app.innerHTML);
    assert.match(text, /Something went wrong/, JSON.stringify(response));
    assert.match(text, /Error code: UNEXPECTED_RESPONSE/);
  }
});

// With the real server API

test('renders the real getRotationSchedule() response built from the fixtures', () => {
  const values = Object.fromEntries(Object.keys(FIXTURES).map((name) => [name, fixtureSheet(name)]));
  const spreadsheet = new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: values });
  const server = loadProject({
    properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID },
    spreadsheets: [spreadsheet],
    now: new Date('2026-01-13T12:00:00Z'),
  });

  const page = loadFrontend();
  page.succeed(plain(server.get('getRotationSchedule')(asSignedIn(server))));
  const text = textOf(page.app.innerHTML);
  assert.match(text, /Your turn Pending 17–18 Jan Entire Home · due end of Sun 18 Jan/, 'the signed-in roommate holds the current turn');
  assert.match(text, /Covering for Sam Example \(swap\)\./);
  assert.match(text, /Updated Tue 13 Jan, 13:00 · Times in Berlin/);
  const upcoming = page.app.innerHTML.match(/<li><button class="member-card"[\s\S]*?<\/li>/g).map((item) => item.match(/class="name">([^<]*)</)[1]);
  assert.deepEqual(upcoming, ['Kim Example', 'Alex Example', 'Sam Example'], 'three later turns; Alex comes round again');
  assert.match(text, /Jo Example is away\./);
});

test('with the real server and a 3-roommate rotation, Coming up shows three distinct weekends, with vacations and the clock change', () => {
  const rotationRows = fixtureSheet('ROTATION').filter((row, i) => i === 0 || i <= 3); // header and positions 1-3
  const roommateRows = fixtureSheet('ROOMMATES').filter((row, i) => i <= 3);
  const noRows = (name) => [fixtureSheet(name)[0]];
  const headers = fixtureSheet('VACATIONS')[0];
  const vacation = (record) => headers.map((header) => (header in record ? record[header] : ''));
  const ids = FIXTURES.ROOMMATES.map((r) => r.roommate_id);
  const sheets = (extra = {}) => ({ ROOMMATES: roommateRows, ROTATION: rotationRows, CLEANING_LOGS: noRows('CLEANING_LOGS'), SWAPS: noRows('SWAPS'), VACATIONS: noRows('VACATIONS'), ...extra });
  const render = (now, extra) => {
    const server = loadProject({
      properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID },
      spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV', sheets: sheets(extra) })],
      now: new Date(now),
    });
    const result = plain(server.get('getRotationSchedule')(asSignedIn(server)));
    const page = loadFrontend();
    page.succeed(result);
    const weekends = [...page.app.innerHTML.matchAll(/<span class="when">([^<]*)<\/span>/g)].map((m) => m[1]);
    return { result, html: page.app.innerHTML, names: comingUpNames(page.app.innerHTML), weekends };
  };

  // Plain rotation: Alex now, then Sam, Jo, Alex again: three distinct weekends, Alex in the card and again later in the list.
  const plain3 = render('2026-01-13T12:00:00Z');
  assert.equal(plain3.result.ok, true);
  assert.equal(plain3.result.current.assignee.name, 'Alex Example');
  assert.deepEqual(plain3.names, ['Sam Example', 'Jo Example', 'Alex Example']);
  assert.equal(new Set(plain3.weekends).size, 3);
  assert.doesNotMatch(textOf(plain3.html), /Your next turn|at a glance/);

  // A vacation known in advance: Sam is skipped on his weekend, so Jo and Alex follow; still three distinct weekends.
  const known = vacation({ vacation_id: 'v1', roommate_id: ids[1], start_date: new Date('2026-01-14T23:00:00Z'), return_date: new Date('2026-01-18T23:00:00Z'), created_at: new Date('2026-01-01T10:00:00Z') });
  const withVacation = render('2026-01-13T12:00:00Z', { VACATIONS: [headers, known] });
  assert.equal(withVacation.names.length, 3);
  assert.equal(new Set(withVacation.weekends).size, 3);
  assert.equal(withVacation.names[0], 'Jo Example', 'Sam is skipped');
  assert.match(textOf(withVacation.html), /Sam Example is away\./);

  // Across the October clock change the weekends stay one per week and start on a Saturday in Berlin.
  const autumn = render('2026-10-14T12:00:00Z');
  assert.equal(autumn.names.length, 3);
  assert.equal(new Set(autumn.weekends).size, 3);
  for (const weekend of autumn.weekends) assert.match(weekend, /^Sat /);
});

// Static checks

test('the page includes only frontend files that exist', () => {
  const includes = [...read('Index.html').matchAll(/include_\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(includes, [
    'frontend/Styles',
    'frontend/Brand',
    'frontend/Storage',
    'frontend/Theme',
    'frontend/ScheduleView',
    'frontend/VacationView',
    'frontend/FeedbackView',
    'frontend/HelpView',
    'frontend/HistoryView',
    'frontend/RentView',
    'frontend/LeaderboardView',
    'frontend/SwapView',
    'frontend/MemberView',
    'frontend/PhotoView',
    'frontend/Session',
    'frontend/Diagnostics',
    'frontend/LoginView',
    'frontend/AdminView',
    'frontend/MonitoringView',
    'frontend/Shell',
    'frontend/App',
  ]);
  for (const name of includes) assert.ok(fs.existsSync(path.join(FRONTEND_DIR, `${name.replace('frontend/', '')}.html`)), name);

  const project = loadProject();
  assert.equal(typeof project.get('include_'), 'function');
});

test('no roommate names or dates are hardcoded in the frontend', () => {
  const names = [...FIXTURES.ROOMMATES.map((r) => r.name.split(' ')[0]), 'Hari', 'Jijo', 'Arun'];
  for (const file of fs.readdirSync(FRONTEND_DIR)) {
    const source = read(file);
    for (const name of names) assert.doesNotMatch(source, new RegExp(`\\b${name}\\b`), `${file}: ${name}`);
    assert.doesNotMatch(source, /\b20\d\d\b/, `${file}: year`);
  }
});

// Theme

test('a first visit starts in Dark, whatever the system says, and it is applied before the page renders', () => {
  const first = loadFrontend({ as: null });
  assert.equal(first.themeAtLoad, 'dark');
  assert.deepEqual(first.pressed(), { light: 'false', dark: 'true', system: 'false' });
  assert.deepEqual([...first.storage.keys()].filter((key) => key !== 'chorenest-diag'), [], 'the default is not saved: it is only a starting point');
  first.setSystemDark(true);
  first.setSystemDark(false);
  assert.equal(first.theme(), 'dark', 'the default does not follow the system');

  assert.equal(loadFrontend({ systemDark: true }).themeAtLoad, 'dark');
  assert.equal(first.toggleLabel(), 'Switch to light theme', 'the header button offers the other theme');
  const index = read('Index.html');
  assert.ok(index.indexOf("include_('frontend/Theme')") < index.indexOf('<body>'));
});

test('System follows the operating system, including when it changes', () => {
  const page = loadFrontend();
  page.chooseTheme('system');
  assert.equal(page.theme(), 'light');
  page.setSystemDark(true);
  assert.equal(page.theme(), 'dark');
  page.setSystemDark(false);
  assert.equal(page.theme(), 'light');
});

test('Light and Dark override the system and are remembered; System follows it again', () => {
  const page = loadFrontend({ systemDark: true });
  page.chooseTheme('light');
  assert.equal(page.theme(), 'light');
  assert.deepEqual(page.pressed(), { light: 'true', dark: 'false', system: 'false' });
  assert.equal(page.storage.get('chorenest-theme'), 'light');
  page.setSystemDark(false);
  page.setSystemDark(true);
  assert.equal(page.theme(), 'light');

  page.chooseTheme('dark');
  assert.equal(page.theme(), 'dark');
  assert.deepEqual(page.pressed(), { light: 'false', dark: 'true', system: 'false' });
  assert.equal(page.storage.get('chorenest-theme'), 'dark');

  page.chooseTheme('system');
  assert.equal(page.theme(), 'dark');
  assert.equal(page.storage.get('chorenest-theme'), 'system');
  page.setSystemDark(false);
  assert.equal(page.theme(), 'light');
});

test('a saved choice survives a reload, and an invalid saved value is ignored', () => {
  const first = loadFrontend();
  first.chooseTheme('dark');
  const reloaded = loadFrontend({ storage: first.storage });
  assert.equal(reloaded.themeAtLoad, 'dark');
  assert.deepEqual(reloaded.pressed(), { light: 'false', dark: 'true', system: 'false' });

  const lightOnDarkSystem = new Map([['chorenest-theme', 'light']]);
  assert.equal(loadFrontend({ storage: lightOnDarkSystem, systemDark: true }).themeAtLoad, 'light');

  const invalid = loadFrontend({ storage: new Map([['chorenest-theme', 'purple']]) });
  assert.equal(invalid.themeAtLoad, 'dark', 'an unknown value counts as a first visit');
  assert.deepEqual(invalid.pressed(), { light: 'false', dark: 'true', system: 'false' });

  const savedSystem = loadFrontend({ storage: new Map([['chorenest-theme', 'system']]), systemDark: false });
  assert.equal(savedSystem.themeAtLoad, 'light', 'a saved System choice still follows the system');
});

test('the toggle still works for this visit when browser storage is blocked', () => {
  const page = loadFrontend({ storageBlocked: true });
  assert.doesNotThrow(() => page.chooseTheme('dark'));
  assert.equal(page.theme(), 'dark');
  assert.deepEqual(page.pressed(), { light: 'false', dark: 'true', system: 'false' });
  assert.equal(page.storage.size, 0);
});

test('clicks that are not a theme choice change nothing', () => {
  const page = loadFrontend();
  page.chooseTheme('dark');
  page.clickToggleElsewhere();
  page.view('chooseTheme')('neon');
  assert.equal(page.theme(), 'dark');
  assert.equal(page.storage.get('chorenest-theme'), 'dark');
});

test('the header sun/moon button flips Light and Dark; System stays available in the profile menu', () => {
  const page = loadFrontend({ systemDark: true });
  assert.equal(page.theme(), 'dark');
  page.flipTheme();
  assert.equal(page.theme(), 'light');
  assert.equal(page.storage.get('chorenest-theme'), 'light');
  assert.equal(page.toggleLabel(), 'Switch to dark theme');
  assert.deepEqual(page.pressed(), { light: 'true', dark: 'false', system: 'false' }, 'the menu shows the choice made with the button');
  page.flipTheme();
  assert.equal(page.theme(), 'dark');
  assert.equal(page.toggleLabel(), 'Switch to light theme');

  page.chooseTheme('system');
  assert.equal(page.storage.get('chorenest-theme'), 'system');
  assert.equal(page.theme(), 'dark', 'System follows the operating system');
  page.flipTheme();
  assert.equal(page.theme(), 'light', 'from System, the button picks the opposite of what is showing');
  assert.equal(page.storage.get('chorenest-theme'), 'light');

  const index = read('Index.html');
  assert.match(index, /<button class="theme-switch" id="theme-toggle" type="button" aria-label="Switch to light theme">/);
  assert.doesNotMatch(index, /data-choice/, 'the three-way selector is gone from the header');
  assert.match(index, /<div class="top-actions">[\s\S]*id="theme-toggle"[\s\S]*id="profile-button"[\s\S]*<\/header>/, 'the profile entry is the last, far-right control');
  const css = read('Styles.html');
  assert.match(css, /\.top \{[^}]*flex-wrap: nowrap/, 'the header stays on one row');
  assert.match(css, /\.top-actions \{[^}]*margin-left: auto/, 'the controls sit at the far right');
  assert.match(css, /@media \(max-width: 479px\) \{[\s\S]*?\.profile-text \{\s*display: none/, 'phones show just the avatar');
});

test('the theme survives loading, error and empty states', () => {
  const page = loadFrontend();
  page.chooseTheme('dark');
  page.fail();
  page.clickRetry();
  page.succeed(failure('ROTATION_EMPTY'));
  assert.equal(page.theme(), 'dark');
  assert.deepEqual(page.pressed(), { light: 'false', dark: 'true', system: 'false' });
});

// Visual design

test('each roommate keeps one avatar colour, from a fixed set', () => {
  const page = loadFrontend();
  const tone = page.view('avatarTone');
  for (const id of ['a', 'id-Hari', '5f1c9a1e-0000-4000-8000-000000000001', '']) {
    assert.equal(tone({ roommate_id: id }), tone({ roommate_id: id }));
    assert.ok([1, 2, 3, 4, 5, 6].includes(tone({ roommate_id: id })), id);
  }
  const tones = new Set(Array.from({ length: 60 }, (_, i) => tone({ roommate_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })));
  assert.ok(tones.size >= 5, `only ${tones.size} tones used`);

  page.succeed(schedule());
  const inHero = page.app.innerHTML.match(/avatar avatar-md tone-(\d)/)[1]; // Hari in the current-turn card
  const later = loadFrontend();
  later.succeed(schedule({ current: { ...turn('Jijo', 0), status: 'pending' }, upcoming: [turn('Hari', 1)] }));
  assert.equal(later.app.innerHTML.match(/avatar avatar-xl tone-(\d)" aria-hidden="true">H/)[1], inHero, 'Hari has the same colour in the hero and in the cards');
});

test('the hero never hides overdue or vacation information', () => {
  const page = loadFrontend();
  page.succeed(
    schedule({
      current: { status: 'overdue', vacation_conflict_id: 'v' },
      upcoming: [turn('Arun', 1, { skipped: [person('Kim')] })],
    })
  );
  const hero = page.app.innerHTML.match(/<section class="card current-card[\s\S]*?<\/section>/)[0];
  const text = textOf(hero);
  assert.match(hero, /is-overdue/);
  assert.match(text, /Overdue/);
  assert.match(text, /was due end of Sun 18 Jan/);
  assert.match(text, /Hari is away, so this turn will be skipped\./);
  assert.match(textOf(page.app.innerHTML), /Kim is away\./);

  const away = loadFrontend();
  away.succeed(schedule({ current: { skipped: [person('Jijo')] } }));
  assert.match(textOf(away.app.innerHTML), /Jijo is away\./);
});

test('statuses use a shape as well as a colour', () => {
  for (const [status, glyph] of [['pending', '●'], ['overdue', '!'], ['waiting', '○']]) {
    const page = loadFrontend();
    page.succeed(schedule({ current: { status } }));
    assert.ok(page.app.innerHTML.includes(`<span aria-hidden="true">${glyph}</span>`), status);
  }
});

// Static checks on the design files

const frontendSources = () => fs.readdirSync(FRONTEND_DIR).map((file) => [file, read(file)]);

test('the only buttons are the known ones, and the only navigation is the four-section bar', () => {
  // The theme choice: the header's sun/moon button, and Light / Dark / System in the profile menu.
  const group = read('Shell.html').match(/<div class="theme-toggle" role="group"[^>]*>/);
  assert.ok(group, 'the profile menu offers the three choices');
  const choices = [...read('Shell.html').matchAll(/choice\('(\w+)', '(\w+)'\)/g)].map((m) => m.slice(1));
  assert.deepEqual(choices, [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']]);
  for (const [file, source] of frontendSources()) {
    for (const [button] of source.matchAll(/<button\b[^>]*>/g)) {
      assert.match(
        button,
        /data-choice="|id="theme-toggle"|data-tab="(schedule|plans|history|rent)"|id="profile-button"|class="button auth-submit" type="submit"|class="button" type="submit"|data-action="(rent-report|rent-report-close|rent-details|retry-rent-overview|close-profile|sign-out|telegram-start|telegram-open|telegram-check|telegram-copy|retry-sign-out|telegram-cancel|telegram-reconnect|admin-chat|admin-save-chat|toggle-password|open-admin|admin-add|admin-retry|admin-back|admin-provision|admin-invite|admin-reset|admin-end-sessions|admin-disable|admin-role|admin-save-add|admin-save-provision|admin-confirm|admin-copy|admin-done|admin-close|admin-section|monitor-range|monitor-refresh|monitor-filters|monitor-health|forgot-password|register|reset-back|reset-resend|retry|mark-cleaned|confirm-clean|cancel-clean|retry-vacations|plan-vacation|save-vacation|close-vacation|cancel-vacation|confirm-cancel-vacation|edit-vacation|end-vacation|save-edit|confirm-end-vacation|retry-history|retry-rent|retry-rent-status|rent-status-open|rent-status-cancel|rent-status-pick|rent-status-pause|rent-status-resume|rent-month-prev|rent-month-next|rent-section|rent-cancel|rent-ack-ask|rent-ack-back|rent-ack-confirm|view-photo|add-photo|photo-start|photo-dismiss|photo-camera|photo-gallery|photo-upload|photo-discard|photo-close|photo-retry|photo-delete|photo-delete-confirm|photo-keep|member-gallery|history-section|plans-section|open-help|help-close|welcome-help|dismiss-welcome|open-feedback|feedback-category|feedback-send|feedback-close|feedback-status|feedback-filter|feedback-retry|league-period|retry-league|open-member|member-avatar|pick-avatar|member-back|close-member|retry-member|history-range|history-prev|history-next|download-history|swap-request|swap-retry|swap-accept|swap-decline|swap-cancel|swap-send|swap-confirm|swap-close)"/,
        `${file}: ${button}`
      );
    }
    // Forms exist only on the sign-in screens and the Rent payment form, so Enter submits and password managers recognise them; they never navigate.
    assert.doesNotMatch(source, file === 'LoginView.html' ? /<(a|textarea)\b|href=|\saction=/ : file === 'FeedbackView.html' ? /<(a|form)\b|href=/ : file === 'RentView.html' ? /<(a|textarea)\b|href=|\saction=/ : /<(a|form|textarea)\b|href=/, file); // textareas: chat and feedback only
    assert.equal((source.match(/<nav\b/g) || []).length, file === 'Index.html' ? 1 : 0, file);
    // The only text controls are the vacation dates, the sign-in fields, the Rent text fields and the Rent status pause date.
    for (const [input] of source.matchAll(/<input\b[^>]*>/g)) {
      const allowed = (file === 'VacationView.html' && /type="date"/.test(input)) || (file === 'LoginView.html' && /class="text-input"/.test(input)) || (file === 'RentView.html' && /class="text-input"|class="date-input" type="date" id="rent-status-date"|type="checkbox" id="rent-paid-full"/.test(input)) || (file === 'Index.html' && /type="file"/.test(input)) ||
        (file === 'AdminView.html' && (/class="text-input"/.test(input) || /type="radio" name="admin-role"/.test(input))) || (file === 'MonitoringView.html' && /class="date-input" type="date"/.test(input));
      assert.ok(allowed, `${file}: ${input}`);
    }
    // The only dropdowns are the two turn pickers of the swap form and the operation filter of Monitoring.
    if (file !== 'SwapView.html' && file !== 'MonitoringView.html') assert.doesNotMatch(source, /<select\b/, file);
  }
});

test('the design uses no external assets or frameworks', () => {
  for (const [file, source] of frontendSources()) {
    // Photos are the one place images appear: PhotoView draws only data: URIs built from our own bytes (see safePhotoSrc).
    // The logo is the other: Brand.html inlines two WebP data: URIs, and url() is allowed nowhere else.
    const checked = file === 'Brand.html' ? source.replace(/url\("data:image\/webp;base64,[A-Za-z0-9+/=]+"\)/g, '') : source;
    assert.doesNotMatch(checked, file === 'PhotoView.html' ? /https?:|url\(|@import|<link|<iframe|<script src|blob:/ : /https?:|url\(|@import|<link|<img|<iframe|<script src|\bsrc=/, file);
  }
});

test('the logo is inlined once, stays light, and only the header symbol and the sign-in card use it', () => {
  const images = [...read('Brand.html').matchAll(/--logo-(mark|full): url\("data:image\/webp;base64,([A-Za-z0-9+/=]+)"\);/g)];
  assert.deepEqual(images.map((m) => m[1]), ['mark', 'full']);
  const [mark, full] = images.map((m) => Buffer.from(m[2], 'base64'));
  for (const bytes of [mark, full]) assert.equal(bytes.subarray(0, 4).toString() + bytes.subarray(8, 12).toString(), 'RIFFWEBP', 'a WebP file');
  assert.ok(mark.length <= 8 * 1024 && full.length <= 32 * 1024, `the logo stays light: ${mark.length} and ${full.length} bytes`);
  const index = read('Index.html');
  assert.match(index, /include_\('frontend\/Styles'\) \?>\s+<\?!= include_\('frontend\/Brand'\)/);
  assert.match(index, /<span class="logo" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(index, /<svg class="logo"/, 'the old drawn house is gone');
  const css = read('Styles.html');
  assert.match(css, /\.logo \{[^}]*var\(--logo-mark\)[^}]*filter: var\(--logo-lift\)/);
  assert.match(css, /\.auth-logo \{[^}]*var\(--logo-full\)[^}]*filter: var\(--logo-lift\)/);
  assert.doesNotMatch(css, /--logo-plate/, 'no plate behind the logo');
  assert.equal(css.match(/--logo-lift:/g).length, 2, 'one setting per theme: none in Light, a light edge in Dark');
  const shortPhone = css.indexOf('@media (max-width: 479px) and (max-height: 760px)');
  assert.ok(shortPhone > css.indexOf('.auth-help {'), 'the short-phone rules come after the base ones they override');
  assert.match(css.slice(shortPhone, shortPhone + 700), /\.auth-logo \{[^}]*height: 88px[^}]*\}[^]*\.auth-help \{[^}]*margin-top: var\(--space-2\)/, 'a smaller logo and tighter links keep the registration link on the first screen');
});

test('colours live in the theme tokens: one dark block, no stray colours, system preference handled in JS', () => {
  const css = read('Styles.html');
  assert.equal(css.match(/:root\[data-theme="dark"\]/g).length, 1);
  assert.doesNotMatch(css, /prefers-color-scheme/);
  const withoutTokens = css.replace(/:root(\[data-theme="dark"\])?\s*{[^}]*}/g, '');
  const stray = new Set(withoutTokens.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g));
  assert.deepEqual([...stray].sort(), ['#b45309', '#fff']);
});

/** The `{...}` block that starts at `start`, including its header. */
function blockAt(source, start) {
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('Unbalanced braces');
}

test('motion is subtle and respects reduced-motion', () => {
  const css = read('Styles.html');
  const entrance = blockAt(css, css.indexOf('@media (prefers-reduced-motion: no-preference)'));
  const skeleton = blockAt(css, css.indexOf('.skeleton {'));
  const reduce = blockAt(css, css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduce, /\.skeleton\s*{\s*animation: none;/);
  assert.doesNotMatch(css.replace(entrance, '').replace(skeleton, '').replace(reduce, ''), /\banimation\s*:|transition\s*:/);
  assert.match(css, /@keyframes pulse/);
});

const channels = (value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
const luminance = (value) => {
  const [r, g, b] = channels(value).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const tokensOf = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));

test('text meets WCAG AA contrast (4.5:1) on its background in both themes', () => {
  const css = read('Styles.html');
  const light = tokensOf(blockAt(css, css.indexOf(':root {')));
  const dark = { ...light, ...tokensOf(blockAt(css, css.indexOf(':root[data-theme="dark"]'))) };
  const pairs = [
    ['text', 'bg'], ['text', 'surface'], ['text', 'surface-soft'], ['text', 'note-bg'],
    ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-soft'],
    ['accent-text', 'bg'], ['accent-text', 'surface'], ['accent-text', 'accent-soft'], ['neutral-text', 'neutral-bg'],
    ['on-solid', 'solid'], ['on-solid', 'solid-hover'],
    // Hero card, yellow and (when overdue) coral, one flat colour each: its text, the hint, the tiles and the button.
    ...['hero-bg', 'overdue-bg'].flatMap((background) => [['on-hero', background], ['on-hero-soft', background]]),
    ['hero-tile-text', 'hero-tile'], ['hero-tile-muted', 'hero-tile'],
    ['overdue-tile-text', 'overdue-tile'], ['overdue-tile-muted', 'overdue-tile'],
    ['on-hero-button', 'hero-button'],
    // Errors, the delete button and the active tab.
    ['danger-text', 'danger-bg'], ['danger-text', 'surface'], ['danger-text', 'surface-soft'], ['on-danger-solid', 'danger-solid'],
    ['success-text', 'success-bg'], ['warning-text', 'warning-bg'],
    ['text', 'accent-soft'], ['muted', 'accent-soft'], ['accent-text', 'surface-soft'], ['neutral-text', 'neutral-bg'],
    ['tab-active-text', 'tab-active-bg'], ['text', 'surface-raised'], ['muted', 'surface-raised'], ['text', 'input-bg'], ['text', 'hover-bg'],
    ...[1, 2, 3, 4, 5, 6].map((n) => [`tone-${n}-fg`, `tone-${n}-bg`]),
  ];
  for (const [name, theme] of [['light', light], ['dark', dark]]) {
    for (const [foreground, background] of pairs) {
      assert.ok(theme[foreground] && theme[background], `${name}: missing ${foreground} or ${background}`);
      const ratio = contrast(theme[foreground], theme[background]);
      assert.ok(ratio >= 4.5, `${name}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
    }
  }
  // The active tab's pill is a state marker, so on the dark bar it needs the non-text contrast of 3:1.
  assert.ok(contrast(dark['tab-active-bg'], dark.surface) >= 3, `dark: tab-active-bg on surface is ${contrast(dark['tab-active-bg'], dark.surface).toFixed(2)}:1`);
});

test('one brand in both themes: yellow primary actions with black text, and no green, blue or purple outside "success"', () => {
  const css = read('Styles.html');
  const light = tokensOf(blockAt(css, css.indexOf(':root {')));
  const dark = { ...light, ...tokensOf(blockAt(css, css.indexOf(':root[data-theme="dark"]'))) };
  const hueOf = (value) => {
    const [r, g, b] = channels(value);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    if (chroma < 0.08) return null; // a neutral grey
    const hue = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    return (hue * 60 + 360) % 360;
  };
  for (const [name, theme] of [['light', light], ['dark', dark]]) {
    assert.equal(theme.solid, '#f5c542', `${name}: primary actions are the brand yellow`);
    assert.ok(luminance(theme['on-solid']) < 0.02, `${name}: with black text`);
    for (const [token, value] of Object.entries(theme)) {
      const hue = hueOf(value);
      if (token.startsWith('success-') || hue === null) continue;
      assert.ok(hue < 75 || hue > 330, `${name}: --${token} ${value} has hue ${Math.round(hue)}°`);
    }
  }
});

// Signing in: identity comes from the server, never from a choice on the page


test('signed out, the page shows only the sign-in card and asks the server for nothing', () => {
  const page = loadFrontend({ as: null });
  assert.deepEqual(page.calls, []);
  assert.equal(page.signedIn(), false);
  assert.equal(page.authScreen.hidden, false);
  assert.equal(page.mainContent.hidden, true);
  assert.equal(page.profileButton.hidden, true);
  assert.match(page.authScreen.innerHTML, /^<section class="card auth-card" aria-labelledby="auth-title"><div class="auth-logo" role="img" aria-label="ChoreNest"><\/div><div class="auth-head">/, 'the full logo heads the sign-in card');
  assert.match(textOf(page.authScreen.innerHTML), /^Welcome home Sign in to see whose turn it is\. Username Password Show Sign in Forgot password\? Have an invitation\? Create your account Diagnostics \(DEV only\) /);
  assert.match(page.authScreen.innerHTML, /autocomplete="username"/);
  assert.match(page.authScreen.innerHTML, /type="password" autocomplete="current-password"/);
  assert.equal(page.authInputs['sign-in-username'].focused, 1);
  assert.doesNotMatch(page.authScreen.innerHTML, /<select|Just looking|Not verified/);
});

test('signing in sends only the username and password, locks the form while the server works, then loads with the token', () => {
  const page = loadFrontend({ as: null });
  page.authInputs['sign-in-username'].value = '  hari ';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.authSubmit('sign-in'); // a second Enter while busy sends nothing
  assert.deepEqual(page.calls, ['signIn']);
  assert.deepEqual(page.callArguments[0], [{ username: 'hari', password: 'a long enough passphrase' }]);
  assert.match(textOf(page.authScreen.innerHTML), /Checking your password\. This takes a few seconds…/);
  assert.match(page.authScreen.innerHTML, /<button class="button auth-submit" type="submit" disabled>Signing in…<\/button>/);
  assert.match(page.authScreen.innerHTML, /id="sign-in-username"[^>]*disabled/);
  assert.doesNotMatch(page.authScreen.innerHTML, /a long enough passphrase/, 'the password is never written into the page');

  page.succeed({ ok: true, session: { token: 'token-new', expires_at: FAR_FUTURE }, viewer: viewerOf('Hari') });
  assert.equal(page.signedIn(), true);
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-new');
  assert.deepEqual(page.calls, ['signIn', 'getRotationSchedule']);
  assert.deepEqual(page.callArguments[1], [{ token: 'token-new' }]);
  page.succeed(schedule());
  assert.equal(hasMarkButton(page.app.innerHTML), true, 'Hari, from the server, may mark Hari’s turn');
  assert.match(textOf(page.profileButton.innerHTML), /Hari Admin$/);
});

test('sign-in refusals are explained in fixed words; the username stays, the password is cleared and focused', () => {
  const cases = [
    [failure('LOGIN_FAILED'), /Check your username and password\. After several failed attempts, wait 15 minutes\./],
    [failure('TEMP_PASSWORD_EXPIRED'), /temporary password has expired\. Ask the app owner/],
    [failure('BUSY'), /busy right now/],
    [failure('SOMETHING_NEW'), /Something went wrong/],
    [{ ok: true, session: { token: 'x', expires_at: '2000-01-01T00:00:00.000Z' }, viewer: viewerOf('Hari') }, /Something went wrong/],
  ];
  for (const [result, message] of cases) {
    const page = loadFrontend({ as: null });
    page.authInputs['sign-in-username'].value = 'hari';
    page.authInputs['sign-in-password'].value = 'wrong password';
    page.authSubmit('sign-in');
    page.succeed(result);
    assert.match(textOf(page.authScreen.innerHTML), message);
    assert.doesNotMatch(page.authScreen.innerHTML, /Server detail/);
    assert.match(page.authScreen.innerHTML, /id="sign-in-username"[^>]*value="hari"/);
    assert.equal(page.authInputs['sign-in-password'].focused, 1);
    assert.equal(page.signedIn(), false);
    assert.equal(page.storage.has(SESSION_KEY), false);
  }
  const offline = loadFrontend({ as: null });
  offline.authInputs['sign-in-username'].value = 'hari';
  offline.authInputs['sign-in-password'].value = 'x';
  offline.authSubmit('sign-in');
  offline.fail();
  assert.match(textOf(offline.authScreen.innerHTML), /Couldn’t reach ChoreNest/);

  const empty = loadFrontend({ as: null });
  empty.authSubmit('sign-in');
  assert.deepEqual(empty.calls, [], 'an empty form is not sent');
  assert.match(textOf(empty.authScreen.innerHTML), /Enter your username and password\./);
});

test('the password can be shown and hidden', () => {
  const page = loadFrontend({ as: null });
  const field = page.authInputs['sign-in-password'];
  const button = Object.assign({}, { attributes: { 'data-action': 'toggle-password', 'data-target': 'sign-in-password' }, textContent: 'Show' });
  button.getAttribute = (name) => button.attributes[name] || null;
  button.setAttribute = (name, value) => { button.attributes[name] = value; };
  const click = () => page.authScreen.listeners.click({ target: button });
  click();
  assert.equal(field.type, 'text');
  assert.equal(button.attributes['aria-pressed'], 'true');
  assert.equal(button.attributes['aria-label'], 'Hide password');
  assert.equal(button.textContent, 'Hide');
  click();
  assert.equal(field.type, 'password');
  assert.equal(button.attributes['aria-label'], 'Show password');
});

test('a temporary password must be replaced before anything of the household is shown', () => {
  const page = loadFrontend({ as: null });
  page.authInputs['sign-in-username'].value = 'jijo';
  page.authInputs['sign-in-password'].value = 'TempPassw0rdXyzK';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-temp', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo', { must_change_password: true }) });
  assert.equal(page.signedIn(), false);
  assert.deepEqual(page.calls, ['signIn'], 'no household data is requested');
  assert.match(textOf(page.authScreen.innerHTML), /^Choose your own password Hi Jijo! You signed in with a temporary password\./);
  assert.equal(page.authInputs['current-password'].focused, 1);

  const fill = (current, next, repeat) => {
    page.authInputs['current-password'].value = current;
    page.authInputs['new-password'].value = next;
    page.authInputs['repeat-password'].value = repeat;
    page.authSubmit('change-password');
  };
  fill('TempPassw0rdXyzK', 'short', 'short');
  assert.match(textOf(page.authScreen.innerHTML), /needs at least 10 characters/);
  fill('TempPassw0rdXyzK', 'our cosy flat 2026', 'our cosy flat 2027');
  assert.match(textOf(page.authScreen.innerHTML), /don’t match/);
  fill('TempPassw0rdXyzK', 'TempPassw0rdXyzK', 'TempPassw0rdXyzK');
  assert.match(textOf(page.authScreen.innerHTML), /different from the temporary one/);
  fill('', 'our cosy flat 2026', 'our cosy flat 2026');
  assert.match(textOf(page.authScreen.innerHTML), /Fill in all three fields/);
  assert.deepEqual(page.calls, ['signIn'], 'mistakes are caught before asking the server');

  fill('TempPassw0rdXyzK', 'our cosy flat 2026', 'our cosy flat 2026');
  assert.deepEqual(page.callArguments[1], [{ token: 'token-temp', current_password: 'TempPassw0rdXyzK', new_password: 'our cosy flat 2026' }]);
  assert.match(textOf(page.authScreen.innerHTML), /Saving your new password\. This takes about 10 seconds…/);
  page.succeed(failure('PASSWORD_CHANGE_FAILED'));
  assert.match(textOf(page.authScreen.innerHTML), /too many attempts/);

  fill('TempPassw0rdXyzK', 'our cosy flat 2026', 'our cosy flat 2026');
  page.succeed({ ok: true, session: { token: 'token-final', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo') });
  assert.equal(page.signedIn(), true);
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-final');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-final' }]);
});

test('a stored session opens the app straight away, and every household call carries only the token', () => {
  const page = loadFrontend({ as: 'Hari' });
  assert.equal(page.signedIn(), true);
  assert.deepEqual(page.calls, ['getRotationSchedule']);
  page.succeed(schedule());
  assert.deepEqual(page.calls, LOADED);
  for (const [request] of page.callArguments) assert.deepEqual(request, { token: 'token-Hari' });
  page.clickMark();
  page.dialogClick('confirm-clean');
  const [request] = page.callArguments[2];
  assert.deepEqual(Object.keys(request).sort(), ['due_at', 'rotation_id', 'token']);
  assert.equal(request.token, 'token-Hari');
});

test('an expired, ended or revoked session goes back to sign-in, forgets the token and clears what was shown', () => {
  for (const code of ['UNAUTHENTICATED', 'TEMP_PASSWORD_EXPIRED']) {
    const page = loadFrontend({ as: 'Hari' });
    page.succeed(failure(code));
    assert.equal(page.signedIn(), false, code);
    assert.equal(page.storage.has(SESSION_KEY), false, code);
    assert.equal(page.app.innerHTML, '', code);
    assert.match(textOf(page.authScreen.innerHTML), code === 'UNAUTHENTICATED' ? /Your session has ended/ : /temporary password has expired/);
  }
  const old = loadFrontend({ storage: new Map([[SESSION_KEY, JSON.stringify({ token: 't', expires_at: '2000-01-01T00:00:00.000Z' })]]) });
  assert.deepEqual(old.calls, [], 'an expired session is not even tried');
  assert.equal(old.signedIn(), false);
  const junk = loadFrontend({ storage: new Map([[SESSION_KEY, '{not json']]) });
  assert.equal(junk.signedIn(), false);

  const required = loadFrontend({ as: 'Jijo' });
  required.succeed(failure('PASSWORD_CHANGE_REQUIRED'));
  assert.match(textOf(required.authScreen.innerHTML), /^Choose your own password/);
  assert.equal(required.storage.has(SESSION_KEY), true, 'the session stays: it is needed for the change');
});

test('a session that ends during a save goes back to sign-in instead of showing an error, and late answers are ignored', () => {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  page.clickMark();
  page.dialogClick('confirm-clean');
  page.succeed(failure('UNAUTHENTICATED'));
  assert.equal(page.signedIn(), false);
  assert.equal(page.dialog.open, false);

  const late = loadFrontend({ as: 'Hari' });
  late.profileClick('sign-out'); // signed out before the schedule arrived
  late.succeedCall(0, schedule());
  assert.equal(late.app.innerHTML, '', 'an answer for the previous session is dropped');
  assert.equal(late.signedIn(), false);
});

test('signing out forgets the session here at once, tells the server, and clears the page for the next person', () => {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  page.succeed(vacationList(vacationItem('Hari')));
  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.signedIn(), false);
  assert.equal(page.profileDialog.open, false);
  assert.equal(page.storage.has(SESSION_KEY), false);
  assert.equal(page.app.innerHTML, '');
  assert.equal(page.panels.vacation.innerHTML, '');
  assert.equal(page.profileButton.innerHTML, '');
  assert.match(textOf(page.authScreen.innerHTML), /You’re signed out on this device\./);
  assert.doesNotMatch(textOf(page.authScreen.innerHTML), /everywhere/, 'nothing is claimed before the server has answered');
  assert.equal(page.calls[page.calls.length - 1], 'signOut');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari' }]);
  page.succeed({ ok: true });
  assert.match(textOf(page.authScreen.innerHTML), /You’re signed out everywhere\./);
  assert.doesNotMatch(page.authScreen.innerHTML, /retry-sign-out/);
});

test('a sign-out the server did not confirm says so and can be tried again with the same token; an unknown session is not a revocation', () => {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  page.openProfile();
  page.profileClick('sign-out');
  page.succeed({ ok: false, error: { code: 'INTERNAL_ERROR' } });
  assert.match(textOf(page.authScreen.innerHTML), /You’re signed out on this device\./);
  assert.match(textOf(page.authScreen.innerHTML), /We couldn’t confirm that your other sessions ended\./);
  assert.doesNotMatch(textOf(page.authScreen.innerHTML), /everywhere/);
  assert.equal(page.storage.has(SESSION_KEY), false, 'this device is signed out all the same');
  page.authClick('retry-sign-out');
  assert.equal(page.calls[page.calls.length - 1], 'signOut');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari' }]);
  page.fail(new Error('offline'));
  assert.match(textOf(page.authScreen.innerHTML), /We couldn’t confirm/);
  assert.match(page.authScreen.innerHTML, /data-action="retry-sign-out"/, 'still retryable');
  page.authClick('retry-sign-out');
  page.succeed({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  assert.match(textOf(page.authScreen.innerHTML), /You’re signed out on this device\./);
  assert.doesNotMatch(textOf(page.authScreen.innerHTML), /everywhere|couldn’t confirm/, 'a session the server no longer knew proves no revocation');
  assert.doesNotMatch(page.authScreen.innerHTML, /retry-sign-out/, 'and there is nothing to retry');
  page.authClick('retry-sign-out'); // nothing is left to retry
  assert.equal(page.calls.filter((name) => name === 'signOut').length, 3);
});

test('the old unverified name pick is removed from the device and plays no part', () => {
  const storage = new Map([['chorenest-roommate', 'id-Hari']]);
  const page = loadFrontend({ storage, as: 'Jijo' });
  assert.equal(storage.has('chorenest-roommate'), false);
  page.succeed(schedule());
  assert.equal(hasMarkButton(page.app.innerHTML), false, 'Jijo is signed in, whatever was picked before');
});

test('the page code holds no identity of its own: no picker, no roommate id in any request', () => {
  for (const file of ['App.html', 'Shell.html', 'ScheduleView.html', 'VacationView.html', 'Session.html', 'LoginView.html']) {
    const source = read(file);
    assert.doesNotMatch(source, /who-select|select-roommate|Just looking|Not verified|Pick your name|UNVERIFIED|TRUST_NOTE/, file);
    assert.doesNotMatch(source, /roommate_id:\s*selected|roommate_id:\s*viewer/, file);
  }
  assert.equal(fs.existsSync(path.join(FRONTEND_DIR, 'Identity.html')), false);
});

// Slice 04D polish

test('no page uses emojis: notes carry hidden line icons, and later turns form a list', () => {
  const page = loadFrontend();
  page.succeed(
    schedule({
      current: { owner: person('Jijo'), assignee: person('Hari'), vacation_conflict_id: 'v' },
      upcoming: [turn('Arun', 1, { skipped: [person('Kim')] }), turn('Kim', 2), turn('Hari', 3)],
      roommates: [person('Arun'), person('Hari'), person('Jijo'), person('Kim')],
    })
  );
  const html = page.app.innerHTML;
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'no emojis');
  const notes = [...html.matchAll(/<(?:p|span) class="note"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">/g)];
  assert.ok(notes.length >= 3, 'the swap and away notes each start with a hidden icon');
  for (const [svg] of html.matchAll(/<svg\b[^>]*>/g)) assert.match(svg, /aria-hidden="true" focusable="false"/, svg);
  for (const [file, source] of frontendSources()) assert.doesNotMatch(source, /\p{Extended_Pictographic}/u, `${file}: no emojis anywhere`);

  assert.equal(html.match(/<ol class="member-grid">/g).length, 1);
  assert.deepEqual(comingUpNames(html), ['Arun', 'Kim', 'Hari']);
  assert.doesNotMatch(html, /turn-card|timeline/);

  const overdue = loadFrontend();
  overdue.succeed(schedule({ current: { status: 'overdue' } }));
  assert.doesNotMatch(overdue.app.innerHTML, /\p{Extended_Pictographic}/u);
});

test('hover effects are limited to hover-capable devices, and keyboard focus is always visible', () => {
  const css = read('Styles.html');
  const hover = blockAt(css, css.indexOf('@media (hover: hover)'));
  assert.match(hover, /:hover/);
  assert.doesNotMatch(css.replace(hover, ''), /:hover/);
  for (const selector of ['.theme-toggle button:focus-visible', '.button:focus-visible', '.text-input:focus-visible', '.password-toggle:focus-visible', '.link-button:focus-visible', '.tab:focus-visible', '.profile:focus-visible']) {
    assert.ok(css.includes(selector), selector);
  }
  assert.match(css, /\.button:active/);
});

// Marking the turn as cleaned

const HARI = 'Hari';
const hasMarkButton = (html) => /data-action="mark-cleaned"/.test(html);
const withHari = (payload = schedule(), as = HARI) => {
  const page = loadFrontend({ as });
  page.succeed(payload);
  return page;
};

test('the button is offered only to the signed-in assignee, and only on their open turn', () => {
  assert.equal(hasMarkButton(withHari(schedule(), 'Jijo').app.innerHTML), false, 'not the assignee');
  assert.equal(hasMarkButton(withHari(schedule(), 'Gone').app.innerHTML), false, 'not in the roster');
  assert.equal(hasMarkButton(withHari().app.innerHTML), true);
  assert.equal(hasMarkButton(withHari(schedule({ current: { status: 'overdue' } })).app.innerHTML), true, 'overdue turns can be completed');
  assert.equal(hasMarkButton(withHari(schedule({ current: { status: 'waiting' } })).app.innerHTML), false, 'not open yet');
  assert.doesNotMatch(withHari(schedule(), 'Jijo').app.innerHTML, /Pick your name|open-profile|hero-hint/, 'no hint to become someone else');
});

test('the button asks first in a friendly dialog, and Not yet leaves everything alone', () => {
  const page = withHari();
  page.clickMark();
  assert.equal(page.dialog.open, true);
  assert.equal(page.dialog.opened, 1);
  const text = textOf(page.dialog.innerHTML);
  assert.match(text, /Mark Entire Home as cleaned\?/);
  assert.match(text, /Hari, you’re telling everyone the whole home is clean\./);
  assert.match(text, /can’t be undone from the app/);
  assert.match(page.dialog.innerHTML, /data-action="cancel-clean" autofocus>Not yet</, 'the safe choice has focus');
  assert.deepEqual(page.calls, LOADED, 'nothing is sent yet');

  page.dialogClick('cancel-clean');
  assert.equal(page.dialog.open, false);
  assert.deepEqual(page.calls, LOADED);
});

test('confirming sends exactly the turn the page showed, ignores duplicate clicks, then shows a banner and refreshes', () => {
  const page = withHari();
  page.clickMark();
  page.dialogClick('confirm-clean');
  page.dialogClick('confirm-clean');
  page.dialogClick('confirm-clean');
  assert.deepEqual(page.calls, [...LOADED, 'markCleaned'], 'one request, however often it is clicked');
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', rotation_id: 'slot-Hari', due_at: turn('Hari', 0).due_at }]);
  assert.match(textOf(page.dialog.innerHTML), /Saving…/);
  assert.doesNotMatch(page.dialog.innerHTML, /<button/);
  page.clickMark();
  assert.equal(page.callArguments.length, 3, 'the button cannot start a second save while one is running');

  page.succeed({ ok: true, completed_at: '2026-01-14T12:00:00.000Z' });
  assert.equal(page.dialog.open, false);
  assert.deepEqual(page.calls, [...LOADED, 'markCleaned', 'getRotationSchedule'], 'the schedule is reloaded, the vacations are not');
  assert.match(page.app.innerHTML, /Loading schedule/);

  page.succeed(schedule({ current: turn('Jijo', 1) }));
  const html = page.app.innerHTML;
  assert.match(html, /<p class="notice notice-success" role="status">Nice work, Hari! Entire Home is marked as cleaned\.<\/p>/);
  assert.match(textOf(html), /Current turn Pending Jijo/);
  assert.equal(hasMarkButton(html), false, 'Hari is no longer on duty');

  page.fail();
  page.clickRetry();
  page.succeed(schedule({ current: turn('Jijo', 1) }));
  assert.doesNotMatch(page.app.innerHTML, /notice/, 'the banner is shown once');
});

test('every failure is explained in plain words, nothing leaks, and the schedule is refreshed', () => {
  const messages = {
    NOT_YOUR_TURN: /It isn’t your turn right now, so nothing was saved\./,
    STALE_TURN: /The schedule changed while you were looking\./,
    ALREADY_RECORDED: /That turn was already marked as done\./,
    TURN_NOT_OPEN: /That turn isn’t open yet, so nothing was saved\./,
    BUSY: /Someone else is saving right now\./,
    WRITE_FAILED: /Nothing was recorded, so you can try again\./,
    INVALID_REQUEST: /Something went wrong, so nothing was saved\./,
    INTERNAL_ERROR: /Something went wrong, so nothing was saved\./,
    SOMETHING_NEW: /Something went wrong, so nothing was saved\./,
  };
  for (const [code, message] of Object.entries(messages)) {
    const page = withHari();
    page.clickMark();
    page.dialogClick('confirm-clean');
    page.succeed({ ok: false, error: { code, message: 'Server detail 1AbC-secret' } });
    page.succeed(schedule());
    assert.match(page.app.innerHTML, /<p class="notice notice-error" role="alert">/, code);
    assert.match(textOf(page.app.innerHTML), message, code);
    assert.doesNotMatch(page.app.innerHTML, /secret|Server detail/, code);
    assert.deepEqual(page.calls, [...LOADED, 'markCleaned', 'getRotationSchedule'], code);
    assert.equal(page.dialog.open, false, code);
  }
});

test('if the answer never arrives or makes no sense, the page says it could not confirm and checks the schedule', () => {
  for (const answer of ['network failure', undefined, null, 'ok', {}, { ok: false }]) {
    const page = withHari();
    page.clickMark();
    page.dialogClick('confirm-clean');
    if (answer === 'network failure') page.fail();
    else page.succeed(answer);
    assert.deepEqual(page.calls, [...LOADED, 'markCleaned', 'getRotationSchedule']);
    page.succeed(schedule());
    assert.match(page.app.innerHTML, /<p class="notice notice-info" role="status">We couldn’t confirm that it saved\. Check the schedule below before trying again\.<\/p>/);
  }
});

test('names in the dialog and the banner are escaped', () => {
  const hostile = person('<b onmouseover=alert(1)>Hari</b>', 'id-Hari');
  const page = loadFrontend({ as: HARI });
  page.succeed(schedule({ current: { owner: hostile, assignee: hostile }, roommates: [hostile] }));
  page.clickMark();
  assert.doesNotMatch(page.dialog.innerHTML, /<b /);
  assert.match(page.dialog.innerHTML, /&lt;b onmouseover=alert\(1\)&gt;Hari&lt;\/b&gt;, you’re telling everyone/);
  page.dialogClick('confirm-clean');
  page.succeed({ ok: true });
  page.succeed(schedule({ current: { owner: hostile, assignee: hostile }, roommates: [hostile] }));
  assert.doesNotMatch(page.app.innerHTML, /<b onmouseover/);
  assert.match(page.app.innerHTML, /Nice work, &lt;b onmouseover=alert\(1\)&gt;Hari&lt;\/b&gt;!/);
});

// Vacations: an inline household overview on the Vacation tab, and "Who's away" on the Schedule (trust-based, interim)

const vacationItem = (name, extra = {}) => ({
  vacation_id: `v-${name}`,
  roommate_id: `id-${name}`,
  name,
  start_date: '2026-01-08T23:00:00.000Z', // Friday 9 Jan 00:00 Berlin
  return_date: '2026-01-11T23:00:00.000Z', // Monday 12 Jan 00:00 Berlin: the first day back
  state: 'upcoming',
  cancellable: true,
  weekends: [{ weekend_starts_at: '2026-01-09T23:00:00.000Z', due_at: '2026-01-11T23:00:00.000Z', status: 'skipped' }],
  ...extra,
});
const vacationList = (...items) => ({ ok: true, vacations: items });
const DAY_MS = 24 * 60 * 60 * 1000;
const isoIn = (days) => new Date(Date.now() + days * DAY_MS).toISOString();

/** A page with the schedule and the vacation list answered (index 0 and 1 of the pending calls). */
function loadedVacations(list = vacationList(), as = HARI) {
  const page = withHari(schedule(), as);
  page.succeedCall(1, list);
  return page;
}
const panelText = (page) => textOf(page.panels.vacation.innerHTML);
const dialogText = (page) => textOf(page.vacationDialog.innerHTML);
const berlinToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const SAVED = { ok: true, vacation_id: 'new-id' };

test('vacations load once, right after the first schedule answer, for the Vacation tab and "Who’s away"', () => {
  const page = loadFrontend({ as: HARI });
  assert.deepEqual(page.calls, ['getRotationSchedule'], 'the schedule is asked for first');
  assert.match(panelText(page), /Loading vacations…/);

  page.succeed(schedule());
  assert.deepEqual(page.calls, LOADED);
  assert.deepEqual(plain(page.callArguments[1]), [{ token: 'token-Hari' }], 'listing sends only the session');
  assert.match(textOf(page.app.innerHTML), /Who’s away Checking vacations…/);
  const schedulePage = page.app.innerHTML;

  page.succeedCall(1, vacationList(vacationItem('Arun', { state: 'away' })));
  assert.match(panelText(page), /Away now Arun Away now/);
  assert.match(textOf(page.awaySlot.innerHTML), /^Who’s away Arun Away · back Mon 12 Jan$/);
  assert.equal(page.app.innerHTML, schedulePage, 'only the "Who’s away" slot changes: the picker keeps focus and the turns stay as they are');

  for (const tab of ['plans', 'schedule', 'plans']) page.tabClick(tab);
  assert.deepEqual(page.calls, LOADED, 'a recent list is kept');
});

test('vacations that come with the schedule answer are used without a second request', () => {
  const page = withHari({ ...schedule(), vacations: [vacationItem('Arun', { state: 'away' })] });
  assert.deepEqual(page.calls, ['getRotationSchedule'], 'no listVacations request');
  assert.match(panelText(page), /Away now Arun Away now/);
  assert.match(textOf(page.app.innerHTML), /Who’s away Arun Away · back Mon 12 Jan/, 'rendered with the schedule, no loading step');

  const malformed = withHari({ ...schedule(), vacations: [{ name: 'x' }] });
  assert.deepEqual(malformed.calls, LOADED, 'a list that does not check out is asked for as before');
});

test('compact cards show name, status and Berlin dates; the cleaning impact is folded away', () => {
  const page = loadedVacations(vacationList(
    vacationItem('Jijo'),
    vacationItem('Arun', {
      state: 'away',
      cancellable: false,
      weekends: [
        { weekend_starts_at: '2026-01-16T23:00:00.000Z', due_at: '2026-01-18T23:00:00.000Z', status: 'not_their_turn' },
        { weekend_starts_at: '2026-06-05T22:00:00.000Z', due_at: '2026-06-07T22:00:00.000Z', status: 'later' },
      ],
    }),
    // Across the March clock change: away Sunday 29 March, back Wednesday 1 April (summer time).
    vacationItem('Kim', { state: 'returned', cancellable: false, start_date: '2026-03-28T23:00:00.000Z', return_date: '2026-03-31T22:00:00.000Z', weekends: [] }),
    vacationItem('Hari', {
      state: 'returned',
      cancellable: false,
      start_date: '2026-04-02T22:00:00.000Z',
      return_date: '2026-04-06T22:00:00.000Z',
      weekends: [{ weekend_starts_at: '2026-04-03T22:00:00.000Z', due_at: '2026-04-05T22:00:00.000Z', status: 'past' }],
    })
  ));
  const html = page.panels.vacation.innerHTML;
  const text = panelText(page);
  assert.match(text, /^Vacations Away on your weekend\? That turn is skipped, with no make-up turn\. Plan vacation /);
  assert.match(text, /Away now Arun Away now First day away Fri 9 Jan First day back Mon 12 Jan Cleaning impact Sat 17 – Sun 18 Jan · No turn that weekend Sat 6 – Sun 7 Jun · Not scheduled yet/);
  assert.match(text, /Upcoming Jijo Upcoming First day away Fri 9 Jan First day back Mon 12 Jan Cleaning impact · 1 turn skipped Sat 10 – Sun 11 Jan · Turn skipped/);
  assert.match(text, /Recently back Hari Returned First day away Fri 3 Apr First day back Tue 7 Apr Cleaning impact Sat 4 – Sun 5 Apr · Past weekend Kim Returned First day away Sun 29 Mar First day back Wed 1 Apr/, 'latest return first');
  assert.ok(text.indexOf('Away now Arun') < text.indexOf('Upcoming Jijo') && text.indexOf('Upcoming Jijo') < text.indexOf('Recently back'));
  assert.equal((html.match(/<details class="impact"><summary>/g) || []).length, 3, 'folded (no "open" attribute), and left out when no weekend is touched');
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(html, /<span class="badge badge-away">Away now<\/span>/);
  assert.match(html, /class="chip chip-skipped"/);
  assert.doesNotMatch(text, /name picked|isn’t a login|Not verified/);
});

test('"Who’s away" shows who is away now and who leaves within two weeks, and nothing else', () => {
  const page = loadedVacations(vacationList(
    vacationItem('Arun', { state: 'away', return_date: isoIn(5) }),
    vacationItem('Jijo', { start_date: isoIn(3), return_date: isoIn(9) }),
    vacationItem('Kim', { start_date: isoIn(30), return_date: isoIn(40) }),
    vacationItem('Hari', { state: 'returned', start_date: isoIn(-9), return_date: isoIn(-2) })
  ));
  const text = textOf(page.awaySlot.innerHTML);
  assert.match(text, /^Who’s away Arun Away · back \w{3} \d{1,2} \w{3} Jijo Leaves \w{3} \d{1,2} \w{3}$/);
  assert.doesNotMatch(text, /Kim|Hari/);
  assert.doesNotMatch(page.awaySlot.innerHTML, /<button/, 'information only');

  const empty = loadedVacations(vacationList(vacationItem('Kim', { start_date: isoIn(30), return_date: isoIn(40) })));
  assert.equal(textOf(empty.awaySlot.innerHTML), 'Who’s away Everyone’s home.');
});

test('loading, empty, server problem, malformed answer and network failure each have a clear state, and Try again reloads', () => {
  assert.match(panelText(loadedVacations(vacationList())), /Everyone’s home No vacations planned\. The dust bunnies are outnumbered\./);

  for (const [answer, pattern] of [
    [{ ok: false, error: { code: 'DATABASE_NOT_SET_UP', message: 'Server detail secret' } }, /Couldn’t load vacations Try again in a moment\./],
    [undefined, /Couldn’t load vacations Try again in a moment\./],
    [{ ok: true }, /Couldn’t load vacations/],
    [{ ok: true, vacations: [{ name: 'x' }] }, /Couldn’t load vacations/],
    ['network', /Couldn’t load vacations Check your connection and try again\./],
  ]) {
    const page = withHari();
    if (answer === 'network') page.failCall(1);
    else page.succeedCall(1, answer);
    assert.match(panelText(page), pattern);
    assert.match(textOf(page.awaySlot.innerHTML), /Couldn’t load vacations\. Try again/, 'the schedule says so too');
    assert.doesNotMatch(page.panels.vacation.innerHTML + page.awaySlot.innerHTML, /secret|DATABASE/);
    assert.match(textOf(page.app.innerHTML), /Your turn Pending 17–18 Jan/, 'the schedule still works');

    page.panelClick('retry-vacations');
    assert.deepEqual(page.calls, [...LOADED, 'listVacations']);
    assert.match(panelText(page), /Loading vacations…/);
    page.clickApp('retry-vacations');
    assert.deepEqual(page.calls.slice(-1), ['listVacations'], 'Try again works from "Who’s away" too');
  }
});

test('a schedule error still loads the vacations, and the tab works on its own', () => {
  const page = loadFrontend({ as: HARI });
  page.fail();
  assert.deepEqual(page.calls, LOADED);
  page.succeedCall(1, vacationList(vacationItem('Jijo')));
  assert.match(panelText(page), /Upcoming Jijo/);
  assert.doesNotMatch(panelText(page), /Pick your name/);
  assert.doesNotMatch(page.panels.vacation.innerHTML, /plan-vacation/, 'until the server has said who is signed in, nothing can be planned');
});

test('Plan vacation is offered to every signed-in roommate', () => {
  for (const as of ['Hari', 'Jijo']) {
    const page = loadedVacations(vacationList(), as);
    assert.deepEqual(page.panels.vacation.innerHTML.match(/<button[^>]*>/g), ['<button class="button" type="button" data-action="plan-vacation">']);
    page.openPlans('vacation');
    page.panelClick('plan-vacation');
    assert.equal(page.vacationDialog.open, true);
    assert.match(dialogText(page), new RegExp('Plan a vacation for ' + as));
  }
});

test('only your own vacation offers actions: Delete when the server allows it, Edit dates while upcoming or away, and I’m back while away', () => {
  const list = vacationList(
    vacationItem('Hari'),
    vacationItem('Hari', { vacation_id: 'v-used', cancellable: false }),
    vacationItem('Hari', { vacation_id: 'v-away', state: 'away', cancellable: false }),
    vacationItem('Hari', { vacation_id: 'v-away-free', state: 'away', cancellable: true }),
    vacationItem('Hari', { vacation_id: 'v-back', state: 'returned', cancellable: false }),
    vacationItem('Hari', { vacation_id: 'v-back-free', state: 'returned', cancellable: true }),
    vacationItem('Hari', { vacation_id: null, state: 'upcoming', cancellable: true }),
    vacationItem('Jijo'),
    vacationItem('Jijo', { vacation_id: 'v-jijo-away', state: 'away', cancellable: true })
  );
  const page = loadedVacations(list);
  const html = page.panels.vacation.innerHTML;
  const actions = [...html.matchAll(/data-action="(cancel-vacation|edit-vacation|end-vacation)" data-vacation-id="([^"]*)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(actions, [
    ['end-vacation', 'v-away'], ['edit-vacation', 'v-away'],
    ['end-vacation', 'v-away-free'], ['edit-vacation', 'v-away-free'], ['cancel-vacation', 'v-away-free'],
    ['edit-vacation', 'v-Hari'], ['cancel-vacation', 'v-Hari'],
    ['edit-vacation', 'v-used'],
    ['cancel-vacation', 'v-back-free'],
  ], 'Delete only where the server said it is safe; nothing for hand-typed rows without an ID, or anyone else');
  assert.match(html, /data-action="cancel-vacation" data-vacation-id="v-Hari" aria-label="Delete vacation">/);
  assert.doesNotMatch(html, / disabled/);

  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-used' });
  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-jijo-away' });
  assert.equal(page.vacationDialog.open, false, 'a vacation the server marked unsafe, or someone else’s, opens nothing');
  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-back-free' });
  assert.match(dialogText(page), /^Delete this vacation\? Hari: .*It leaves the list\. The cleaning history stays as it is\./);
  page.vacationClick('close-vacation');

  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Jijo' });
  page.panelClick('end-vacation', { 'data-vacation-id': 'v-Hari' });
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-back' });
  assert.equal(page.vacationDialog.open, false, 'foreign, not-started and finished vacations open nothing');
  assert.deepEqual(page.calls, LOADED);

  const other = loadedVacations(list, 'Arun');
  assert.doesNotMatch(other.panels.vacation.innerHTML, /cancel-vacation|edit-vacation|end-vacation/, 'someone else sees no actions on these');
});

test('Edit dates opens a form filled with the Berlin dates; a started vacation keeps its first day away', () => {
  // 25 Oct is the October clock change: midnight Berlin is 22:00Z before it and 23:00Z after.
  const upcoming = vacationItem('Hari', { start_date: '2026-10-23T22:00:00.000Z', return_date: '2026-10-26T23:00:00.000Z' });
  const page = loadedVacations(vacationList(upcoming));
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  assert.equal(page.vacationDialog.open, true);
  const html = page.vacationDialog.innerHTML;
  assert.match(textOf(html), /^Change your vacation dates /);
  assert.ok(html.includes(`id="vacation-start" type="date" min="${berlinToday()}" value="2026-10-24">`), 'Saturday 24 Oct');
  assert.ok(html.includes(`id="vacation-return" type="date" min="${berlinToday()}" value="2026-10-27">`), 'Tuesday 27 Oct');
  assert.match(textOf(html), /If a change would affect them, ask the app owner\./);
  assert.doesNotMatch(textOf(html), /isn’t a login|name picked/);
  assert.deepEqual(page.calls, LOADED, 'opening the form asks the server nothing');

  const away = loadedVacations(vacationList(vacationItem('Hari', { state: 'away', cancellable: false })));
  away.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  assert.match(away.vacationDialog.innerHTML, /id="vacation-start" type="date" min="[^"]*" value="2026-01-09" disabled aria-describedby="vacation-start-note">/);
  assert.match(textOf(away.vacationDialog.innerHTML), /Your vacation has started, so the first day away stays\./);
});

test('saving an edit sends the new dates and the dates the page showed, once, then refreshes without blanking the schedule', () => {
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  const schedulePage = page.app.innerHTML;
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  page.setDates('2026-01-10', '2026-01-14');
  page.vacationClick('save-edit');
  page.vacationClick('save-edit');
  page.vacationClick('close-vacation');
  assert.deepEqual(page.calls, [...LOADED, 'updateVacation']);
  assert.deepEqual(plain(page.callArguments[2]), [{
    token: 'token-Hari', vacation_id: 'v-Hari', start_date: '2026-01-10', return_date: '2026-01-14',
    seen_start: '2026-01-08T23:00:00.000Z', seen_return: '2026-01-11T23:00:00.000Z',
  }]);
  assert.match(dialogText(page), /Saving…/);
  assert.equal(page.vacationDialog.open, true, 'the dialog stays while saving');

  page.succeedCall(2, { ok: true, changed: true });
  assert.equal(page.vacationDialog.open, false);
  assert.deepEqual(page.calls.slice(3), ['getRotationSchedule', 'listVacations']);
  assert.equal(page.app.innerHTML, schedulePage, 'the schedule stays on screen while it refreshes');
  assert.doesNotMatch(page.app.innerHTML, /Loading schedule/);
  assert.match(panelText(page), /Vacation dates updated\./);

  page.succeedCall(3, schedule({ current: turn('Jijo', 1) }));
  assert.match(textOf(page.app.innerHTML), /Current turn Pending Jijo/);
  assert.equal(page.panels.schedule.attributes['data-settled'], 'true', 'updated in place, without replaying the entrance');
  page.succeedCall(4, vacationList(vacationItem('Hari', { start_date: '2026-01-09T23:00:00.000Z', return_date: '2026-01-13T23:00:00.000Z' })));
  assert.match(panelText(page), /First day away Sat 10 Jan First day back Wed 14 Jan/);

  const same = loadedVacations(vacationList(vacationItem('Hari')));
  same.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  same.setDates('2026-01-09', '2026-01-12');
  same.vacationClick('save-edit');
  same.succeedCall(2, { ok: true, changed: false });
  assert.match(panelText(same), /Nothing changed: those are already the dates\./);
});

test('a quiet refresh that fails keeps the current schedule on screen', () => {
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  const schedulePage = page.app.innerHTML;
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  page.setDates('2026-01-10', '2026-01-14');
  page.vacationClick('save-edit');
  page.succeedCall(2, { ok: true, changed: true });
  page.failCall(3);
  assert.equal(page.app.innerHTML, schedulePage);
  page.succeedCall(3, { ok: false, error: { code: 'INTERNAL_ERROR' } });
  assert.equal(page.app.innerHTML, schedulePage, 'an error answer does not replace a good schedule either');
});

test('edit mistakes are caught before asking the server, and refusals keep the form with a plain reason', () => {
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  page.setDates('2026-01-12', '2026-01-12');
  page.vacationClick('save-edit');
  assert.match(page.vacationDialog.innerHTML, /<p class="form-error" role="alert">The first day back must be after the first day away\.<\/p>/);
  page.setDates('', '2026-01-12');
  page.vacationClick('save-edit');
  assert.match(dialogText(page), /Pick both dates\./);
  assert.deepEqual(page.calls, LOADED);

  const codes = {
    VACATION_TURN_CONFLICT: /would affect the current cleaning turn.*Ask the app owner/,
    VACATION_SKIP_RECORDED: /already skipped for this vacation.*Ask the app owner/,
    VACATION_START_LOCKED: /keeps its first day away/,
    VACATION_BACK_IN_PAST: /first day back can’t be in the past/,
    VACATION_IN_PAST: /can’t be in the past/,
    VACATION_OVERLAP: /already a vacation on those dates/,
    VACATION_DATES_INVALID: /real dates/,
    BUSY: /Someone else is saving/,
    SOMETHING_NEW: /Something went wrong, so nothing was saved/,
  };
  for (const [code, pattern] of Object.entries(codes)) {
    const edit = loadedVacations(vacationList(vacationItem('Hari')));
    edit.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
    edit.setDates('2026-01-10', '2026-01-14');
    edit.vacationClick('save-edit');
    edit.succeedCall(2, { ok: false, error: { code, message: 'Server detail 1AbC-secret' } });
    assert.equal(edit.vacationDialog.open, true, code);
    assert.match(dialogText(edit), pattern, code);
    assert.ok(edit.vacationDialog.innerHTML.includes('value="2026-01-10"') && edit.vacationDialog.innerHTML.includes('value="2026-01-14"'), `${code}: the typed dates stay`);
    assert.doesNotMatch(edit.vacationDialog.innerHTML, /secret|Server detail/, code);
    assert.deepEqual(edit.calls, [...LOADED, 'updateVacation'], `${code}: nothing is reloaded`);
  }
});

test('a stale edit closes the form and shows the latest list with the reason', () => {
  for (const code of ['VACATION_CHANGED', 'VACATION_NOT_FOUND', 'VACATION_ENDED', 'NOT_YOUR_VACATION']) {
    const page = loadedVacations(vacationList(vacationItem('Hari')));
    page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
    page.setDates('2026-01-10', '2026-01-14');
    page.vacationClick('save-edit');
    page.succeedCall(2, { ok: false, error: { code } });
    assert.equal(page.vacationDialog.open, false, code);
    assert.deepEqual(page.calls.slice(3), ['listVacations'], `${code}: only the list is reloaded`);
    page.succeedCall(3, vacationList(vacationItem('Hari')));
    assert.match(page.panels.vacation.innerHTML, /<p class="notice notice-error" role="alert">/, code);
  }
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  page.panelClick('edit-vacation', { 'data-vacation-id': 'v-Hari' });
  page.setDates('2026-01-10', '2026-01-14');
  page.vacationClick('save-edit');
  page.failCall(2);
  assert.match(panelText(page), /We couldn’t confirm that it saved/);
});

test('I’m back asks first, sends the vacation and the dates the page showed once, then refreshes both views', () => {
  const away = vacationItem('Hari', { state: 'away', cancellable: false });
  const page = loadedVacations(vacationList(away));
  page.panelClick('end-vacation', { 'data-vacation-id': 'v-Hari' });
  assert.equal(page.vacationDialog.open, true);
  assert.match(dialogText(page), /Back already\? Today, \w{3} \d{1,2} \w{3}, becomes your first day back\. Turns from today on count for you again\./);
  assert.match(page.vacationDialog.innerHTML, /data-action="close-vacation" autofocus>Not yet</, 'the safe choice has focus');
  page.vacationClick('close-vacation');
  assert.deepEqual(page.calls, LOADED, 'Not yet sends nothing');

  page.panelClick('end-vacation', { 'data-vacation-id': 'v-Hari' });
  page.vacationClick('confirm-end-vacation');
  page.vacationClick('confirm-end-vacation');
  assert.deepEqual(page.calls, [...LOADED, 'endVacation']);
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', vacation_id: 'v-Hari', seen_start: away.start_date, seen_return: away.return_date }]);
  page.succeedCall(2, { ok: true, changed: true });
  assert.equal(page.vacationDialog.open, false);
  assert.deepEqual(page.calls.slice(3), ['getRotationSchedule', 'listVacations']);
  assert.doesNotMatch(page.app.innerHTML, /Loading schedule/);
  assert.match(panelText(page), /Welcome back! Today is your first day back\./);

  // A turn that is already processed can't be changed: the reason stays in the dialog, and nothing is reloaded.
  for (const [code, pattern] of [
    ['VACATION_TURN_CONFLICT', /would affect the current cleaning turn.*Ask the app owner/],
    ['VACATION_SKIP_RECORDED', /already skipped for this vacation.*Ask the app owner/],
    ['VACATION_JUST_STARTED', /started today/],
    ['BUSY', /Someone else is saving/],
  ]) {
    const refused = loadedVacations(vacationList(away));
    refused.panelClick('end-vacation', { 'data-vacation-id': 'v-Hari' });
    refused.vacationClick('confirm-end-vacation');
    refused.succeedCall(2, { ok: false, error: { code, message: 'secret' } });
    assert.equal(refused.vacationDialog.open, true, code);
    assert.match(dialogText(refused), new RegExp('Your vacation wasn’t changed .*' + pattern.source), code);
    assert.match(refused.vacationDialog.innerHTML, /<p class="form-error" role="alert">/, code);
    assert.doesNotMatch(refused.vacationDialog.innerHTML, /secret/, code);
    assert.deepEqual(refused.calls, [...LOADED, 'endVacation'], `${code}: nothing is reloaded`);
    refused.vacationClick('close-vacation');
    assert.equal(refused.vacationDialog.open, false, code);
  }
  // A page that is out of date closes the dialog and shows the latest list.
  const stale = loadedVacations(vacationList(away));
  stale.panelClick('end-vacation', { 'data-vacation-id': 'v-Hari' });
  stale.vacationClick('confirm-end-vacation');
  stale.succeedCall(2, { ok: false, error: { code: 'VACATION_CHANGED' } });
  assert.equal(stale.vacationDialog.open, false);
  stale.succeedCall(3, vacationList(away));
  assert.match(panelText(stale), /changed since you loaded it/);
});

test('the form asks for the first day away and the first day back, with today as the earliest date', () => {
  const page = loadedVacations();
  page.panelClick('plan-vacation');
  assert.equal(page.vacationDialog.open, true);
  const html = page.vacationDialog.innerHTML;
  assert.match(textOf(html), /Plan a vacation for Hari/);
  assert.match(html, /<label for="vacation-start">First day away<\/label>/);
  assert.match(html, /<label for="vacation-return">First day back<\/label>/);
  assert.equal([...html.matchAll(/type="date" min="([^"]*)"/g)].map((m) => m[1]).join(), `${berlinToday()},${berlinToday()}`);
  assert.doesNotMatch(textOf(html), /isn’t a login|name picked/);
  assert.match(textOf(html), /The first day back is the first day you can clean again\./);
  assert.deepEqual(page.calls, LOADED, 'opening the form asks the server nothing');
});

test('form mistakes are caught before asking the server, and the typed dates are kept', () => {
  const page = loadedVacations();
  page.panelClick('plan-vacation');
  for (const [start, back, message] of [
    ['', '2026-01-12', 'Pick both dates.'],
    ['2026-01-09', '', 'Pick both dates.'],
    ['2026-01-12', '2026-01-12', 'The first day back must be after the first day away.'],
    ['2026-01-12', '2026-01-09', 'The first day back must be after the first day away.'],
  ]) {
    page.setDates(start, back);
    page.vacationClick('save-vacation');
    assert.match(page.vacationDialog.innerHTML, new RegExp(`<p class="form-error" role="alert">${message.replace(/[.]/g, '\\.')}</p>`));
    assert.ok(page.vacationDialog.innerHTML.includes(`id="vacation-start" type="date" min="${berlinToday()}" value="${start}"`), 'the typed date is kept');
  }
  assert.deepEqual(page.calls, LOADED);
});

test('saving sends exactly the picked roommate and two dates, ignores double clicks, then closes and refreshes both views', () => {
  const page = loadedVacations();
  page.panelClick('plan-vacation');
  page.setDates('2026-01-09', '2026-01-12');
  page.vacationClick('save-vacation');
  page.vacationClick('save-vacation');
  page.vacationClick('close-vacation');
  assert.deepEqual(page.calls, [...LOADED, 'saveVacation'], 'one request however often it is clicked');
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', start_date: '2026-01-09', return_date: '2026-01-12' }]);
  assert.match(dialogText(page), /Saving…/);
  assert.equal(page.vacationDialog.open, true, 'the dialog stays while saving');
  assert.doesNotMatch(page.vacationDialog.innerHTML, /<button/);

  page.succeedCall(2, SAVED);
  assert.equal(page.vacationDialog.open, false);
  assert.deepEqual(page.calls.slice(3), ['getRotationSchedule', 'listVacations'], 'the schedule and the list are reloaded');
  assert.match(panelText(page), /Vacation saved\. Your turns while you are away are skipped\./, 'the old list stays visible meanwhile');
  page.succeedCall(3, schedule({ current: turn('Jijo', 1) }));
  assert.match(textOf(page.app.innerHTML), /Current turn Pending Jijo/);
  page.succeedCall(4, vacationList(vacationItem('Hari')));
  assert.match(page.panels.vacation.innerHTML, /<p class="notice notice-success" role="status">/);
  assert.match(panelText(page), /Upcoming Hari Upcoming First day away Fri 9 Jan First day back Mon 12 Jan/);
  assert.deepEqual(page.calls.slice(5), [], 'nothing else is loaded');
});

test('every refusal is explained in plain words, nothing leaks, and the typed dates stay in the form', () => {
  const codes = {
    VACATION_DATES_INVALID: /real dates/, VACATION_IN_PAST: /can’t be in the past/, VACATION_ORDER: /must be after the first day away/, VACATION_TOO_LONG: /at most 120 days/,
    VACATION_TOO_FAR: /at most a year ahead/, VACATION_OVERLAP: /already a vacation on those dates/, VACATION_LIMIT: /Too many vacations/, UNKNOWN_ROOMMATE: /isn’t on the list/,
    BUSY: /Someone else is saving/, WRITE_FAILED: /Nothing was recorded/, INVALID_REQUEST: /Something went wrong, so nothing was saved/, SOMETHING_NEW: /Something went wrong, so nothing was saved/,
  };
  for (const [code, pattern] of Object.entries(codes)) {
    const page = loadedVacations();
    page.panelClick('plan-vacation');
    page.setDates('2026-01-09', '2026-01-12');
    page.vacationClick('save-vacation');
    page.succeedCall(2, { ok: false, error: { code, message: 'Server detail 1AbC-secret' } });
    assert.equal(page.vacationDialog.open, true, code);
    assert.match(dialogText(page), pattern, code);
    assert.doesNotMatch(page.vacationDialog.innerHTML, /secret|Server detail/, code);
    assert.ok(page.vacationDialog.innerHTML.includes('value="2026-01-09"') && page.vacationDialog.innerHTML.includes('value="2026-01-12"'), code);
    assert.deepEqual(page.calls, [...LOADED, 'saveVacation'], `${code}: nothing was saved, so nothing is reloaded`);
    page.vacationClick('save-vacation');
    assert.equal(page.calls.filter((c) => c === 'saveVacation').length, 2, 'the form can be fixed and sent again');
  }
});

test('if the answer never arrives or makes no sense, the list is reloaded with a note that the save is unconfirmed', () => {
  for (const answer of ['network', undefined, null, {}, 'ok']) {
    const page = loadedVacations();
    page.panelClick('plan-vacation');
    page.setDates('2026-01-09', '2026-01-12');
    page.vacationClick('save-vacation');
    if (answer === 'network') page.failCall(2);
    else page.succeedCall(2, answer);
    assert.equal(page.vacationDialog.open, false);
    assert.deepEqual(page.calls.slice(3), ['listVacations'], 'only the list is checked');
    page.succeedCall(3, vacationList());
    assert.match(page.panels.vacation.innerHTML, /<p class="notice notice-info" role="status">We couldn’t confirm that it saved\. Check the list before trying again\.<\/p>/);
  }
});

test('deleting asks first, sends exactly the roommate and vacation once, then refreshes', () => {
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
  assert.equal(page.vacationDialog.open, true);
  assert.match(dialogText(page), /Delete this vacation\? Hari: Fri 9 Jan – back Mon 12 Jan\. Your turns in that time count again\. Delete vacation Keep it/);
  assert.match(page.vacationDialog.innerHTML, /data-action="close-vacation" autofocus>Keep it</, 'the safe choice has focus');
  page.vacationClick('close-vacation');
  assert.equal(page.vacationDialog.open, false);
  assert.deepEqual(page.calls, LOADED, 'keeping it asks the server nothing');

  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
  page.vacationClick('confirm-cancel-vacation');
  page.vacationClick('confirm-cancel-vacation');
  assert.deepEqual(page.calls.slice(2), ['cancelVacation']);
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', vacation_id: 'v-Hari' }]);
  page.succeedCall(2, { ok: true });
  assert.deepEqual(page.calls.slice(3), ['getRotationSchedule', 'listVacations']);
  page.succeedCall(4, vacationList());
  assert.match(panelText(page), /Vacation deleted\..*Everyone’s home/);
});

test('when deleting would hand the current turn to someone else, the confirmation says so first', () => {
  const change = { from: { roommate_id: 'id-Jijo', name: 'Jijo' }, to: { roommate_id: 'id-Hari', name: 'Hari' }, weekend_starts_at: '2026-01-09T23:00:00.000Z', due_at: '2026-01-11T23:00:00.000Z' };
  const page = loadedVacations(vacationList(vacationItem('Hari', { delete_changes_turn: change })));
  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
  assert.match(dialogText(page), /count again\. The current turn changes\. Sat 10 – Sun 11 Jan goes to you instead of Jijo\. Delete vacation Keep it$/);
  assert.match(page.vacationDialog.innerHTML, /<p class="notice notice-warning" role="note">/);
  assert.deepEqual(page.calls, LOADED, 'explaining asks the server nothing');

  for (const odd of [null, { to: { name: '<b>x</b>' } }, { ...change, due_at: 'soon' }]) {
    const other = loadedVacations(vacationList(vacationItem('Hari', { delete_changes_turn: odd })));
    other.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
    assert.doesNotMatch(dialogText(other), /current turn changes/, JSON.stringify(odd));
    assert.doesNotMatch(other.vacationDialog.innerHTML, /<b>/);
  }
});

test('a delete that is refused or unconfirmed reloads the list, with the reason in plain words', () => {
  const reasons = {
    VACATION_IN_USE: /already skipped a turn, so it stays on record and can’t be deleted/, VACATION_DELETE_CONFLICT: /would change the current cleaning turn, so it stays/,
    NOT_YOUR_VACATION: /belongs to someone else/, VACATION_NOT_FOUND: /isn’t there any more/, WRITE_FAILED: /Nothing was recorded/,
  };
  for (const [code, pattern] of Object.entries(reasons)) {
    const page = loadedVacations(vacationList(vacationItem('Hari')));
    page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
    page.vacationClick('confirm-cancel-vacation');
    page.succeedCall(2, { ok: false, error: { code, message: 'Server detail secret' } });
    assert.equal(page.vacationDialog.open, false, code);
    assert.deepEqual(page.calls.slice(3), ['listVacations'], code);
    page.succeedCall(3, vacationList(vacationItem('Hari')));
    assert.match(page.panels.vacation.innerHTML, /<p class="notice notice-error" role="alert">/, code);
    assert.match(panelText(page), pattern, code);
    assert.doesNotMatch(page.panels.vacation.innerHTML, /secret/, code);
  }
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Hari' });
  page.vacationClick('confirm-cancel-vacation');
  page.failCall(2);
  page.succeedCall(3, vacationList(vacationItem('Hari')));
  assert.match(page.panels.vacation.innerHTML, /notice notice-info/);
});

test('names and ids in the vacation views are escaped, and someone else\'s vacation cannot be cancelled from the page', () => {
  const hostile = vacationItem('Hari', { name: '<img src=x onerror=alert(1)>', vacation_id: 'v"><b>x', state: 'away' });
  const page = loadedVacations(vacationList(hostile, vacationItem('Hari', { name: '<b>bold</b>' }), vacationItem('Jijo')));
  for (const html of [page.panels.vacation.innerHTML, page.awaySlot.innerHTML]) {
    assert.doesNotMatch(html, /<img|<b>/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  }
  assert.match(page.panels.vacation.innerHTML, /data-vacation-id="v-Hari"/);

  page.panelClick('cancel-vacation', { 'data-vacation-id': 'v-Jijo' });
  assert.deepEqual(page.calls, LOADED, 'Jijo\'s vacation is not Hari\'s to cancel');
});

test('closing the dialog drops drafts and pending confirmations', () => {
  const page = loadedVacations(vacationList(vacationItem('Hari')));
  page.panelClick('plan-vacation');
  page.setDates('2026-01-09', '2026-01-12');
  page.vacationClick('close-vacation');
  assert.equal(page.vacationDialog.open, false);
  page.panelClick('plan-vacation');
  assert.ok(page.vacationDialog.innerHTML.includes(`min="${berlinToday()}" value=""`), 'the old dates are gone');

  page.vacationClick('close-vacation');
  page.vacationClick('confirm-cancel-vacation');
  assert.deepEqual(page.calls, LOADED);
});

// App shell: navigation, profile entry, work-in-progress pages


test('the page has a four-section navigation, with Schedule showing first', () => {
  const nav = read('Index.html').match(/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/);
  assert.match(nav[0], /aria-label="Sections"/);
  assert.deepEqual(
    [...nav[1].matchAll(/<button class="tab" type="button" data-tab="(\w+)" aria-current="(\w+)">.*?<span>(\w+)<\/span><\/button>/g)].map((m) => m.slice(1)),
    [['schedule', 'page', 'Schedule'], ['plans', 'false', 'Plans'], ['history', 'false', 'History'], ['rent', 'false', 'Rent']]
  );
  const page = loadFrontend();
  assert.deepEqual(page.shown(), ['schedule']);
  assert.deepEqual(page.current(), ['schedule']);
});

test('tabs switch sections, mark the current one, and never ask the server for anything', () => {
  const page = withHari();
  for (const tab of ['plans', 'history', 'schedule', 'history']) {
    page.tabClick(tab);
    assert.deepEqual(page.shown(), [tab]);
    assert.deepEqual(page.current(), [tab]);
  }
  assert.deepEqual(page.calls, [...LOADED, 'listCleaningHistory'], 'History loads once, on its first visit; Plans opens on the vacations already loaded');
  page.openPlans();
  page.tabsClickElsewhere();
  assert.deepEqual(page.shown(), ['plans'], 'a click that is not on a tab changes nothing');
  assert.deepEqual(page.calls, [...LOADED, 'listCleaningHistory']);
});

test('only changing primary tabs resets the shared scroll position', () => {
  const page = withHari();
  page.scrollEl.scrollTop = 90;
  page.advance(6 * 60 * 1000);
  page.tabClick('schedule');
  assert.equal(page.calls.at(-1), 'getRotationSchedule');
  page.succeed(schedule());
  assert.equal(page.scrollEl.scrollTop, 90);
  page.tabClick('plans');
  assert.equal(page.scrollEl.scrollTop, 0);
  page.scrollEl.scrollTop = 60;
  page.sectionClick('swaps');
  assert.equal(page.scrollEl.scrollTop, 60);
  page.tabClick('schedule');
  assert.equal(page.scrollEl.scrollTop, 0);
});

test('Plans holds Swaps and Vacation as two sections: one shown at a time, remembered, fetched on the same terms as before', () => {
  const page = withHari();
  assert.deepEqual(page.plansShown(), [], 'nothing of Plans is shown on another tab');
  page.tabClick('plans');
  assert.deepEqual([page.shown(), page.plansShown()], [['plans'], ['vacation']], 'Vacation first: its list came with the schedule');
  assert.match(page.plansSections.innerHTML, /data-section="vacation" aria-pressed="true"/);
  assert.match(page.plansSections.innerHTML, /data-section="swaps" aria-pressed="false"/);
  assert.deepEqual(page.calls, LOADED);

  page.sectionClick('swaps');
  assert.deepEqual(page.plansShown(), ['swaps']);
  assert.deepEqual(page.plansSections.querySelectorAll('[data-section]').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.deepEqual(page.calls, [...LOADED, 'listSwaps'], 'Swaps load on first use');
  page.sectionClick('swaps');
  page.sectionClick('nonsense');
  page.sectionClick('vacation');
  page.sectionClick('swaps');
  assert.deepEqual(page.calls, [...LOADED, 'listSwaps'], 'switching sections never asks the server again');

  page.tabClick('history');
  page.tabClick('plans');
  assert.deepEqual(page.plansShown(), ['swaps'], 'the section you left is the one you come back to');
  assert.deepEqual(page.calls.filter((name) => name === 'listSwaps'), ['listSwaps']);
});

test('the schedule and Mark as cleaned work exactly as before after visiting other tabs', () => {
  const page = withHari();
  const before = page.app.innerHTML;
  for (const tab of ['vacation', 'schedule']) page.tabClick(tab);
  assert.equal(page.app.innerHTML, before, 'the schedule was not re-rendered');
  assert.equal(hasMarkButton(page.app.innerHTML), true);
  page.clickMark();
  assert.equal(page.dialog.open, true);
  page.dialogClick('confirm-clean');
  assert.deepEqual(page.calls, [...LOADED, 'markCleaned']);
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', rotation_id: 'slot-Hari', due_at: turn('Hari', 0).due_at }]);
});

test('a schedule that arrives while another tab is open is waiting there, and the tab bar survives errors', () => {
  const page = loadFrontend();
  page.openPlans('vacation');
  page.succeed(schedule());
  assert.deepEqual([page.shown(), page.plansShown()], [['plans'], ['vacation']]);
  page.tabClick('schedule');
  assert.match(textOf(page.app.innerHTML), /Current turn/);

  const broken = loadFrontend();
  broken.fail();
  broken.openPlans('vacation');
  assert.deepEqual([broken.shown(), broken.plansShown()], [['plans'], ['vacation']]);
  broken.tabClick('schedule');
  assert.match(textOf(broken.app.innerHTML), /Couldn’t reach the server/);
});

test('Vacation is a real section on the tab, not behind a dialog', () => {
  const page = withHari();
  assert.match(textOf(page.panels.vacation.innerHTML), /^Vacations /);
  assert.doesNotMatch(page.panels.vacation.innerHTML, /open-vacations/, 'the overview is on the tab, not behind a dialog');
  assert.deepEqual(page.calls, LOADED);
});

test('there is no beta notice or disclaimer, and the DEV indicator stays', () => {
  const index = read('Index.html');
  assert.doesNotMatch(index, /beta/i);
  assert.match(index, /environment === 'DEV'[\s\S]*?<span class="env-badge">DEV<\/span>/);
  for (const file of ['App.html', 'Shell.html', 'Index.html', 'LoginView.html', 'HelpView.html']) assert.doesNotMatch(read(file), /in beta|renderBetaNotice|dismiss-beta|BETA_/, file);
  const page = loadFrontend();
  page.succeed(schedule());
  assert.doesNotMatch(textOf(page.app.innerHTML), /beta/i);
  assert.equal(page.welcomeCard.hidden, true, 'a returning member sees no card at all');
});

test('with browser storage blocked the session is kept in memory for the visit', () => {
  const blocked = loadFrontend({ storageBlocked: true });
  blocked.authInputs['sign-in-username'].value = 'hari';
  blocked.authInputs['sign-in-password'].value = 'a long enough passphrase';
  blocked.authSubmit('sign-in');
  blocked.succeed({ ok: true, session: { token: 'token-visit', expires_at: FAR_FUTURE }, viewer: viewerOf('Hari') });
  assert.equal(blocked.signedIn(), true);
  assert.deepEqual(blocked.callArguments[1], [{ token: 'token-visit' }], 'the session is kept in memory');
});

test('the profile entry shows the signed-in name and role, as the server reports them', () => {
  const page = loadFrontend({ as: 'Hari' });
  assert.equal(page.profileButton.attributes['aria-label'], 'Profile');
  page.succeed(schedule());
  assert.match(textOf(page.profileButton.innerHTML), /^Hari Admin$/);
  assert.match(page.profileButton.innerHTML, /avatar avatar-sm tone-\d/);
  assert.equal(page.profileButton.attributes['aria-label'], 'Profile: Hari, Admin');

  const roommate = loadFrontend({ as: 'Jijo' });
  roommate.succeed(schedule());
  assert.match(textOf(roommate.profileButton.innerHTML), /^Jijo Roommate$/);
  const odd = loadFrontend({ as: 'Arun' });
  odd.succeed(schedule({ viewer: viewerOf('Arun', { role: 'SUPERUSER' }) }));
  assert.match(textOf(odd.profileButton.innerHTML), /^Arun Roommate$/, 'an unknown role is shown as the least');
});

test('the profile menu shows who is signed in, the theme choice with System, and Sign out', () => {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  page.openProfile();
  assert.equal(page.profileDialog.open, true);
  assert.equal(textOf(page.profileDialog.innerHTML), 'Hari Admin · Signed in Theme Light Dark System My profile and avatar Help & Guide Send feedback Manage household Sign out Signing out ends your session on all your devices.');
  assert.match(page.profileDialog.innerHTML, /data-choice="system" aria-pressed="false">System</, 'System lives in the menu');
  assert.match(page.profileDialog.innerHTML, /data-choice="dark" aria-pressed="true">Dark</, 'the current choice is marked');
  const roommate = loadFrontend({ as: 'Jijo' });
  roommate.succeed(schedule());
  roommate.openProfile();
  assert.doesNotMatch(roommate.profileDialog.innerHTML, /open-admin|Manage household/, 'only admins see the admin entry');
  assert.match(page.profileDialog.innerHTML, /data-action="open-member"[^>]* autofocus/);
  page.profileClick('something-else');
  assert.equal(page.profileDialog.open, true);
  page.profileDialog.listeners.click({ target: page.profileDialog }); // a tap outside the menu, on its backdrop
  assert.equal(page.profileDialog.open, false);
  page.openProfile();
  page.profileClick('close-profile');
  assert.equal(page.profileDialog.open, false);
  assert.deepEqual(page.calls, LOADED, 'opening the profile never calls the server');
});

test('hostile roommate names are escaped in the profile entry and dialog', () => {
  const page = loadFrontend({ as: 'x' });
  const hostile = { roommate_id: 'id-x', name: '<img src=x onerror=alert(1)>', role: 'ROOMMATE', must_change_password: false };
  page.succeed(schedule({ viewer: hostile, roommates: [hostile, person('Hari')] }));
  page.openProfile();
  const html = page.profileButton.innerHTML + page.profileDialog.innerHTML;
  assert.doesNotMatch(html, /<img/);
  assert.match(page.profileDialog.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(page.profileButton.innerHTML, /&lt;img/);
});

test('the shell grants nothing and sends nothing: no server calls, and no storage', () => {
  const shell = read('Shell.html');
  assert.doesNotMatch(shell, /google\.script|selectedRoommateId|localStorage/);
  assert.match(shell, /Data in, HTML strings out/);
  assert.match(read('Index.html'), /id="profile-button"[^>]*aria-haspopup="dialog"/);
});

test('the navigation is a bottom bar on phones and a row on wide screens, and hidden sections stay hidden', () => {
  const css = read('Styles.html');
  assert.match(blockAt(css, css.indexOf('  .tabs {')), /position: fixed;[\s\S]*bottom: 0;/);
  const wide = blockAt(css, css.indexOf('@media (min-width: 760px)'));
  assert.match(blockAt(wide, wide.indexOf('.tabs {')), /position: static;/);
  assert.match(css, /\[hidden\]\s*{\s*display: none !important;/);
  assert.match(blockAt(css, css.indexOf('  .scroll {')), /padding: 0 var\(--gutter\) calc\(76px \+ env\(safe-area-inset-bottom\)\);/, 'space for the mobile bar and safe area');
  assert.match(blockAt(css, css.indexOf('  html {')), /overflow: hidden;[\s\S]*background: var\(--bg\);/, 'the document does not scroll and the root has the page colour');
  assert.match(blockAt(css, css.indexOf('  body {')), /height: 100vh;\s*height: var\(--app-height, 100dvh\);[^\n]*\s*overflow: hidden;/, 'the shell fits the visible viewport');
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.tab\[aria-current="page"\]/);
});

test('a tap on the icon or label inside a button counts as a tap on the button', () => {
  const inside = (button) => ({ getAttribute: () => null, closest: (selector) => (selector === '[data-tab]' && button.getAttribute('data-tab') ? button : selector === '[data-section]' && button.getAttribute('data-section') ? button : selector === '[data-action]' && button.getAttribute('data-action') ? button : null) });
  const button = (attribute, value) => ({ getAttribute: (name) => (name === attribute ? value : null) });

  const page = withHari();
  page.tabs.listeners.click({ target: inside(button('data-tab', 'plans')) });
  assert.deepEqual(page.shown(), ['plans'], 'the label of a tab');
  page.plansSections.listeners.click({ target: inside(button('data-section', 'swaps')) });
  assert.deepEqual(page.plansShown(), ['swaps'], 'the label of a Plans section');

  page.tabClick('schedule');
  page.app.listeners.click({ target: inside(button('data-action', 'mark-cleaned')) });
  assert.equal(page.dialog.open, true, 'the icon of Mark as cleaned');

  const vacation = loadedVacations(vacationList(vacationItem('Hari')));
  const cancel = { getAttribute: (name) => ({ 'data-action': 'cancel-vacation', 'data-vacation-id': 'v-Hari' })[name] || null };
  vacation.panels.vacation.listeners.click({ target: { getAttribute: () => null, closest: () => cancel } });
  assert.match(textOf(vacation.vacationDialog.innerHTML), /Delete this vacation\?/, 'the label of Delete');
});

test('Schedule and vacations are fetched again only after they have gone stale, and never while saving', () => {
  const page = withHari();
  page.succeedCall(1, vacationList());
  page.openPlans('vacation');
  page.tabClick('schedule');
  page.openPlans('vacation');
  assert.deepEqual(page.calls, LOADED, 'recent copies are kept');

  page.view('Date.now = (real => () => real() + 6 * 60 * 1000)(Date.now)');
  page.tabClick('schedule');
  assert.deepEqual(page.calls, [...LOADED, 'getRotationSchedule'], 'an old schedule is refreshed');
  page.succeed(schedule());
  page.openPlans('vacation');
  assert.deepEqual(page.calls, [...LOADED, 'getRotationSchedule', 'listVacations'], 'an old vacation list is refreshed');
  page.succeed(vacationList());
  page.tabClick('schedule');
  page.openPlans('vacation');
  assert.equal(page.calls.length, 4, 'and then both are recent again');

  const failed = loadFrontend();
  failed.fail();
  failed.view('Date.now = (real => () => real() + 6 * 60 * 1000)(Date.now)');
  failed.openPlans('vacation');
  failed.tabClick('schedule');
  assert.deepEqual(failed.calls, LOADED, 'a failed load keeps its Try again button instead');
});

// Admin section (opened from Profile; ADMIN only, checked by the server on every call)

const accountOf = (name, extra = {}) => ({ roommate_id: `id-${name}`, name, member_code: `${name.slice(0, 3).toUpperCase()}-00${extra.n || 1}`, username: name.toLowerCase(), role: 'ROOMMATE', status: 'active', position: 1, is_you: false, ...extra });
const accountList = (...accounts) => ({ ok: true, accounts });
const HOUSEHOLD = accountList(
  accountOf('Hari', { role: 'ADMIN', is_you: true }),
  accountOf('Jijo', { status: 'temporary' }),
  accountOf('Arun', { username: null, role: null, status: 'none' }),
  accountOf('Old', { status: 'inactive' }),
);
const adminText = (page) => textOf(page.panels.admin.innerHTML);
const adminDialogText = (page) => textOf(page.adminDialog.innerHTML);

/** Hari (ADMIN), signed in, with the admin section open and the household loaded. */
function openAdminPage(list = HOUSEHOLD) {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  page.succeed(vacationList());
  page.openProfile();
  page.profileClick('open-admin');
  page.succeed(list);
  return page;
}

test('only an admin can open the household section; it lists everyone with what can be done', () => {
  const roommate = loadFrontend({ as: 'Jijo' });
  roommate.succeed(schedule());
  roommate.openProfile();
  roommate.profileClick('open-admin');
  assert.equal(roommate.panels.admin.hidden, true);
  assert.equal(roommate.calls.includes('adminListAccounts'), false, 'a roommate’s page does not even ask');

  const page = openAdminPage();
  assert.equal(page.profileDialog.open, false);
  assert.equal(page.panels.admin.hidden, false);
  assert.deepEqual(page.shown(), ['admin'], 'only the admin section is shown');
  assert.deepEqual(page.current(), [], 'no tab is marked current');
  const listCall = page.calls.indexOf('adminListAccounts');
  assert.deepEqual(page.callArguments[listCall], [{ token: 'token-Hari' }]);
  const text = adminText(page);
  assert.match(text, /^Household Add roommate Household Feedback Monitoring/);
  assert.match(text, /Hari \(you\) HAR-001 · @hari Admin Active New temporary password/);
  assert.match(text, /Jijo JIJ-001 · @jijo Roommate Waiting for first sign-in New temporary password Sign out everywhere Disable sign-in Make admin/);
  assert.match(text, /Arun ARU-001 · no username No account yet Create account/);
  assert.match(text, /Old OLD-001 · @old Roommate Moved out Moved out: change this in the Google Sheet\./);
  const own = page.panels.admin.innerHTML.split('<li').find((card) => card.includes('(you)'));
  assert.doesNotMatch(own, /admin-disable|admin-role|admin-end-sessions/, 'your own account cannot be disabled, demoted or signed out here');
  page.adminPanelClick('admin-back');
  assert.equal(page.panels.admin.hidden, true);
  assert.deepEqual(page.shown(), ['schedule']);
});

test('adding a roommate checks the form, sends exactly the details, then shows the temporary password once', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-add');
  assert.equal(page.adminDialog.open, true);
  assert.match(adminDialogText(page), /^Add a roommate They join the rotation at the end/);
  const inputs = page.adminInputs;
  page.adminDialogClick('admin-save-add');
  assert.match(adminDialogText(page), /Fill in the name, email and username\./);
  Object.assign(inputs['admin-name'], { value: 'Kim Lee' });
  Object.assign(inputs['admin-email'], { value: 'kim@example' });
  Object.assign(inputs['admin-username'], { value: 'kim' });
  page.adminDialogClick('admin-save-add');
  assert.match(adminDialogText(page), /That email doesn’t look right\./);
  assert.match(page.adminDialog.innerHTML, /id="admin-name" type="text" value="Kim Lee"/, 'what was typed stays');
  const before = page.calls.length;
  inputs['admin-email'].value = 'kim@example.com';
  inputs['admin-role-admin'].checked = true;
  page.adminDialogClick('admin-save-add');
  page.adminDialogClick('admin-save-add');
  assert.deepEqual(page.calls.slice(before), ['adminAddRoommate'], 'one request however often it is clicked');
  assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', name: 'Kim Lee', email: 'kim@example.com', telegram: '', username: 'kim', role: 'ADMIN' }]);
  assert.match(adminDialogText(page), /Adding the roommate and creating the account\. This takes about 10 seconds…/);

  page.succeed({ ok: true, account: accountOf('Kim Lee', { username: 'kim', role: 'ADMIN', status: 'temporary' }), temporary_password: 'Xy7kP3qRt9mWb2Nc', expires_at: '2026-01-16T12:00:00.000Z' });
  assert.match(adminDialogText(page), /Temporary password for Kim Lee Username kim \. Give them this password in person\. It is shown only now\. Xy7kP3qRt9mWb2Nc It works until Fri 16 Jan, 13:00 \(Berlin\)/);
  assert.equal(page.storage.has('Xy7kP3qRt9mWb2Nc'), false);
  assert.ok(![...page.storage.values()].some((value) => value.includes('Xy7kP3qRt9mWb2Nc')), 'never stored on the device');
  assert.ok(!page.panels.admin.innerHTML.includes('Xy7kP3qRt9mWb2Nc'));

  const reloads = page.calls.length;
  page.adminDialogClick('admin-done');
  assert.equal(page.adminDialog.open, false);
  assert.equal(page.adminDialog.innerHTML, '', 'the password is wiped from the page');
  assert.deepEqual(page.calls.slice(reloads), ['adminListAccounts', 'getRotationSchedule'], 'the list and the rotation refresh');
  page.succeedCall(reloads, HOUSEHOLD);
  assert.match(adminText(page), /Kim Lee was added to the rotation\./);
});

test('a refusal keeps the form with a plain reason; a network failure says the save is unconfirmed', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-provision', { 'data-roommate-id': 'id-Arun' });
  assert.match(adminDialogText(page), /^Create an account for Arun Username/);
  assert.match(page.adminDialog.innerHTML, /id="admin-username" type="text" value="arun"/, 'a username is suggested');
  page.adminInputs['admin-username'].value = 'Not Valid!';
  page.adminDialogClick('admin-save-provision');
  assert.match(adminDialogText(page), /Check the username/);
  page.adminInputs['admin-username'].value = 'hari';
  page.adminDialogClick('admin-save-provision');
  page.succeed(failure('USERNAME_TAKEN'));
  assert.match(adminDialogText(page), /That username is already taken\. Choose another one\./);
  assert.doesNotMatch(adminDialogText(page), /Server detail/);
  assert.equal(page.adminDialog.open, true);

  page.adminInputs['admin-username'].value = 'arun';
  page.adminDialogClick('admin-save-provision');
  page.fail();
  assert.equal(page.adminDialog.open, false);
  page.succeed(HOUSEHOLD);
  assert.match(adminText(page), /couldn’t confirm that it saved/);
});

test('a new temporary password is asked for first, shown once, and Escape wipes it too', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-reset', { 'data-roommate-id': 'id-Jijo' });
  assert.match(adminDialogText(page), /^New temporary password for Jijo\? Their current password stops working and they are signed out everywhere\./);
  assert.match(page.adminDialog.innerHTML, /data-action="admin-close" autofocus/, 'Cancel is the safe default');
  const before = page.calls.length;
  page.adminDialogClick('admin-confirm');
  assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', roommate_id: 'id-Jijo' }]);
  page.succeed({ ok: true, account: accountOf('Jijo', { status: 'temporary' }), temporary_password: 'AbCdEfGh23456789', expires_at: '2026-01-16T12:00:00.000Z' });
  assert.match(page.adminDialog.innerHTML, /AbCdEfGh23456789/);
  page.adminEscape();
  assert.equal(page.adminDialog.open, false);
  assert.equal(page.adminDialog.innerHTML, '');
  assert.equal(page.calls[page.calls.length - 1], 'adminListAccounts');
});

test('disable, sign out everywhere and role changes send exactly the account and refresh the list', () => {
  const cases = [
    ['admin-disable', {}, 'adminDisableSignIn', {}, /Disable sign-in for Jijo\?/, /Sign-in disabled for Jijo\./],
    ['admin-end-sessions', {}, 'adminEndSessions', {}, /Sign Jijo out everywhere\?/, /Jijo is signed out everywhere\./],
    ['admin-role', { 'data-role': 'ADMIN' }, 'adminChangeRole', { role: 'ADMIN' }, /Make Jijo an admin\?/, /Jijo is now an admin\./],
  ];
  for (const [action, attributes, call, extra, question, notice] of cases) {
    const page = openAdminPage();
    page.adminPanelClick(action, { 'data-roommate-id': 'id-Jijo', ...attributes });
    assert.match(adminDialogText(page), question);
    const before = page.calls.length;
    page.adminDialogClick('admin-confirm');
    assert.deepEqual(page.calls.slice(before), [call]);
    assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', roommate_id: 'id-Jijo', ...extra }]);
    page.succeed({ ok: true, account: accountOf('Jijo') });
    assert.equal(page.adminDialog.open, false);
    page.succeed(HOUSEHOLD);
    assert.match(adminText(page), notice);
  }
  const refused = openAdminPage();
  refused.adminPanelClick('admin-role', { 'data-roommate-id': 'id-Jijo', 'data-role': 'ADMIN' });
  refused.adminDialogClick('admin-confirm');
  refused.succeed(failure('LAST_ADMIN'));
  assert.match(adminDialogText(refused), /always needs at least one admin/);
});

test('when the server says you are not an admin any more, the section closes and the profile says Roommate', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-disable', { 'data-roommate-id': 'id-Jijo' });
  page.adminDialogClick('admin-confirm');
  page.succeed(failure('FORBIDDEN'));
  assert.equal(page.panels.admin.hidden, true);
  assert.equal(page.adminDialog.open, false);
  assert.deepEqual(page.shown(), ['schedule']);
  assert.match(textOf(page.profileButton.innerHTML), /Hari Roommate$/);
  assert.equal(page.calls[page.calls.length - 1], 'getRotationSchedule', 'who you are is checked again');

  const listed = loadFrontend({ as: 'Hari' });
  listed.succeed(schedule());
  listed.openProfile();
  listed.profileClick('open-admin');
  listed.succeed(failure('FORBIDDEN'));
  assert.equal(listed.panels.admin.hidden, true);
});

test('names and IDs in the admin section are escaped', () => {
  const page = openAdminPage(accountList(accountOf('<img src=x onerror=alert(1)>', { roommate_id: 'id-"><b>', member_code: '<i>X</i>', username: '<u>u</u>' })));
  assert.doesNotMatch(page.panels.admin.innerHTML, /<img|<b>|<i>|<u>/);
  assert.match(page.panels.admin.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(page.panels.admin.innerHTML, /data-roommate-id="id-&quot;&gt;&lt;b&gt;"/);
});

test('signing out from the admin section clears it for the next person', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-reset', { 'data-roommate-id': 'id-Jijo' });
  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.panels.admin.hidden, true);
  assert.equal(page.panels.admin.innerHTML, '');
  assert.equal(page.adminDialog.open, false);
  assert.equal(page.adminDialog.innerHTML, '');
});

// History: a read-only table with a time range, server-side pages and a CSV download, loaded on the first visit

const historyEntry = (name, n, extra = {}) => ({
  log_id: `log-${n}`, roommate: person(name), weekend_starts_at: turn(name, -n).weekend_starts_at, due_at: turn(name, -n).due_at,
  outcome: 'completed', completed_at: '2026-01-11T17:30:00.000Z', resolved_at: '2026-01-11T17:30:00.000Z', swapped: false, ...extra,
});
const historyList = (entries, extra = {}) => ({ ok: true, entries, range: '14d', page: 1, page_size: 25, total: entries.length, pages: 1, ...extra });
const historyText = (page) => textOf(page.panels.history.innerHTML);
const historyArgs = (page) => page.callArguments[page.calls.lastIndexOf('listCleaningHistory')][0];
const openHistory = (page = withHari()) => {
  page.tabClick('history');
  return page;
};

test('History loads the last 14 days on its first visit and shows a read-only table', () => {
  const page = withHari();
  page.succeed(vacationList());
  assert.equal(page.calls.includes('listCleaningHistory'), false, 'not loaded until asked for');
  openHistory(page);
  assert.equal(page.calls[page.calls.length - 1], 'listCleaningHistory');
  assert.deepEqual(historyArgs(page), { token: 'token-Hari', range: '14d', page: 1 });
  assert.match(historyText(page), /Loading history…/);
  assert.match(page.panels.history.innerHTML, /aria-pressed="true">14 days/, 'the filter shows while loading');
  page.succeed(historyList([
    historyEntry('Jijo', 1),
    historyEntry('Arun', 2, { outcome: 'vacation_skipped', completed_at: null, resolved_at: '2026-01-03T08:00:00.000Z' }),
    historyEntry('Hari', 3, { outcome: 'admin_resolved', completed_at: null, resolved_at: '2026-01-05T09:00:00.000Z', swapped: true }),
  ]));
  const html = page.panels.history.innerHTML;
  const text = historyText(page);
  assert.match(text, /^History History Leaderboard 14 days 30 days 90 days All time Last 14 days Cleaning weekend Roommate Status Resolved/);
  assert.match(text, /Sat 10 – Sun 11 Jan Jijo Cleaned Sun 11 Jan, 18:30/);
  assert.match(text, /Sat 3 – Sun 4 Jan Arun Skipped: away Sat 3 Jan, 09:00/);
  assert.match(text, /Sat 27 – Sun 28 Dec Hari Closed by the app owner Swapped turn Mon 5 Jan, 10:00/);
  assert.match(text, /Newest first · Times in Berlin Download CSV$/, 'the export follows the list');
  assert.doesNotMatch(text, /Page \d/, 'one page needs no pager');
  assert.equal((html.match(/<tr>/g) || []).length, 4, 'a header row and three records');
  assert.equal((html.match(/<th scope="row"/g) || []).length, 3);
  assert.doesNotMatch(html, /<(input|form|select|a)\b/);
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'no decorative emojis');

  const calls = page.calls.length;
  page.tabClick('schedule');
  openHistory(page);
  assert.equal(page.calls.length, calls, 'a recent history is kept');
});

test('choosing a range asks the server for page 1 of that range, and the chosen range is shown as pressed', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1)]));
  page.historyClick('history-range', { 'data-range': '90d' });
  assert.deepEqual(historyArgs(page), { token: 'token-Hari', range: '90d', page: 1 });
  assert.match(page.panels.history.innerHTML, /aria-pressed="true">90 days/);
  assert.equal((page.panels.history.innerHTML.match(/aria-pressed="true"/g) || []).length, 2, 'the range and the History section');
  page.succeed(historyList([historyEntry('Jijo', 1)], { range: '90d' }));

  const before = page.calls.length;
  page.historyClick('history-range', { 'data-range': '90d' }); // already chosen
  page.historyClick('history-range', { 'data-range': '7d' }); // not a range
  page.historyClick('history-range', {});
  assert.equal(page.calls.length, before, 'nothing asked');
  page.historyClick('history-range', { 'data-range': 'all' });
  assert.equal(historyArgs(page).range, 'all');
  page.succeed(historyList([historyEntry('Jijo', 1)], { range: 'all' }));
  page.tabClick('schedule');
  assert.match(page.panels.history.innerHTML, /aria-pressed="true">All time/, 'the range is kept while the tab is closed');
});

test('pages come from the server: next and previous ask for the neighbouring page, and the edges do nothing', () => {
  const page = openHistory();
  const entries = Array.from({ length: 25 }, (_, n) => historyEntry('Jijo', n));
  page.succeed(historyList(entries, { range: 'all', total: 61, pages: 3 }));
  assert.match(historyText(page), /Page 1 of 3 1–25 of 61/);
  assert.match(page.panels.history.innerHTML, /data-action="history-prev" disabled/);
  assert.doesNotMatch(page.panels.history.innerHTML, /data-action="history-next" disabled/);

  const before = page.calls.length;
  page.historyClick('history-prev');
  assert.equal(page.calls.length, before, 'no page before the first');
  page.historyClick('history-next');
  assert.deepEqual(historyArgs(page), { token: 'token-Hari', range: 'all', page: 2 });
  page.succeed(historyList(entries, { range: 'all', total: 61, pages: 3, page: 2 }));
  assert.match(historyText(page), /Page 2 of 3 26–50 of 61/);
  page.historyClick('history-next');
  page.succeed(historyList(entries.slice(0, 11), { range: 'all', total: 61, pages: 3, page: 3 }));
  assert.match(historyText(page), /Page 3 of 3 51–61 of 61/);
  assert.match(page.panels.history.innerHTML, /data-action="history-next" disabled/);
  const last = page.calls.length;
  page.historyClick('history-next');
  assert.equal(page.calls.length, last, 'no page after the last');
  page.historyClick('history-prev');
  assert.equal(historyArgs(page).page, 2);

  // Changing the range starts again at page 1.
  page.succeed(historyList(entries, { range: 'all', total: 61, pages: 3, page: 2 }));
  page.historyClick('history-range', { 'data-range': '30d' });
  assert.deepEqual(historyArgs(page), { token: 'token-Hari', range: '30d', page: 1 });
});

test('an older answer never replaces a newer one, and the page follows the server when it moved to the last page', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1)]));
  page.historyClick('history-range', { 'data-range': '30d' }); // call A
  const a = page.calls.length - 1;
  page.historyClick('history-range', { 'data-range': '90d' }); // call B
  const b = page.calls.length - 1;
  page.succeedCall(b, historyList([historyEntry('Arun', 5)], { range: '90d' }));
  page.succeedCall(a, historyList([historyEntry('Kim', 6)], { range: '30d' }));
  assert.match(historyText(page), /Arun/);
  assert.doesNotMatch(historyText(page), /Kim/);
  assert.match(page.panels.history.innerHTML, /aria-pressed="true">90 days/);

  const moved = openHistory(withHari());
  moved.succeed(historyList(Array.from({ length: 25 }, (_, n) => historyEntry('Jijo', n)), { range: 'all', total: 60, pages: 3 }));
  moved.historyClick('history-next');
  moved.succeed(historyList([historyEntry('Jijo', 1)], { range: 'all', total: 26, pages: 2, page: 2 })); // the list shrank meanwhile
  assert.match(historyText(moved), /Page 2 of 2 26–26 of 26/);
});

test('History has clear empty states for every range, an error state with retry, escapes names, and refreshes after a cleaning', () => {
  const empty = openHistory();
  empty.succeed(historyList([], { total: 0 }));
  assert.match(historyText(empty), /No cleanings in the last 14 days Choose a longer range to see older cleanings\./);
  assert.doesNotMatch(empty.panels.history.innerHTML, /download-history/, 'nothing to download, so no button');
  empty.historyClick('history-range', { 'data-range': '30d' });
  empty.succeed(historyList([], { range: '30d', total: 0 }));
  assert.match(historyText(empty), /No cleanings in the last 30 days/);
  empty.historyClick('history-range', { 'data-range': '90d' });
  empty.succeed(historyList([], { range: '90d', total: 0 }));
  assert.match(historyText(empty), /No cleanings in the last 90 days/);
  empty.historyClick('history-range', { 'data-range': 'all' });
  empty.succeed(historyList([], { range: 'all', total: 0 }));
  assert.match(historyText(empty), /No cleanings yet Once a turn is marked as cleaned, it shows up here\./);

  const broken = openHistory();
  broken.fail();
  assert.match(historyText(broken), /Couldn’t load the history Check your connection and try again\. Try again/);
  assert.match(broken.panels.history.innerHTML, /data-action="history-range"/, 'the range can still be changed');
  broken.historyClick('retry-history');
  assert.equal(broken.calls[broken.calls.length - 1], 'listCleaningHistory');
  broken.succeed({ ok: true, entries: [{ nonsense: true }] });
  assert.match(historyText(broken), /Couldn’t load the history Try again in a moment\./);
  broken.historyClick('retry-history');
  broken.succeed(historyList([historyEntry('Jijo', 1)], { range: 'bogus' }));
  assert.match(historyText(broken), /Couldn’t load the history/, 'an unknown range in the answer is not trusted');

  const hostile = openHistory();
  hostile.succeed(historyList([historyEntry('<img src=x onerror=alert(1)>', 1)]));
  assert.doesNotMatch(hostile.panels.history.innerHTML, /<img/);

  const ended = openHistory();
  ended.succeed(failure('UNAUTHENTICATED'));
  assert.equal(ended.signedIn(), false, 'an ended session goes back to sign-in');

  const after = openHistory();
  after.succeed(historyList([historyEntry('Jijo', 1)]));
  after.tabClick('schedule');
  after.clickMark();
  after.dialogClick('confirm-clean');
  after.succeed({ ok: true, completed_at: '2026-01-13T12:00:00.000Z' });
  const before = after.calls.length;
  after.tabClick('history');
  assert.equal(after.calls[before], 'listCleaningHistory', 'the new record is fetched on the next visit');
  assert.deepEqual(historyArgs(after), { token: 'token-Hari', range: '14d', page: 1 });
});

test('Download CSV asks the server for the chosen range, saves the file once, and explains a failure', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1)], { range: '30d' }));
  page.historyClick('download-history');
  assert.equal(page.calls[page.calls.length - 1], 'exportCleaningHistory');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari', range: '30d' }], 'only the token and the range');
  assert.match(historyText(page), /Preparing…/);
  assert.match(page.panels.history.innerHTML, /data-action="download-history" disabled/);
  const before = page.calls.length;
  page.historyClick('download-history'); // a second click while preparing
  assert.equal(page.calls.length, before);
  page.succeed({ ok: true, filename: 'chorenest-history-30d-2026-01-13.csv', csv: 'a,b\r\n1,2\r\n', count: 1 });
  assert.deepEqual(page.downloads, [{ href: 'blob:test-1', download: 'chorenest-history-30d-2026-01-13.csv', text: 'a,b\r\n1,2\r\n' }]);
  assert.match(historyText(page), /Download CSV/);
  assert.doesNotMatch(page.panels.history.innerHTML, /role="alert"/);

  for (const answer of [{ ok: true, filename: '../evil.csv', csv: 'x' }, { ok: true, csv: 5 }, failure('INTERNAL_ERROR')]) {
    page.historyClick('download-history');
    page.succeed(answer);
    assert.match(page.panels.history.innerHTML, /Couldn’t prepare the download/);
  }
  assert.equal(page.downloads.length, 1, 'nothing was saved for a bad answer');

  page.historyClick('download-history');
  page.fail();
  assert.match(historyText(page), /Couldn’t prepare the download\. Check your connection/);
  page.downloadFlags.blocked = true;
  page.historyClick('download-history');
  page.succeed({ ok: true, filename: 'x.csv', csv: 'a' });
  assert.match(historyText(page), /Your browser blocked the download/);

  const ended = openHistory();
  ended.succeed(historyList([historyEntry('Jijo', 1)]));
  ended.historyClick('download-history');
  ended.succeed(failure('UNAUTHENTICATED'));
  assert.equal(ended.signedIn(), false);
  assert.equal(ended.downloads.length, 0);
});

// Swaps: incoming, outgoing and accepted requests, and the request form

const swapTurn = (name, n) => ({ owner: person(name), weekend_starts_at: turn(name, n).weekend_starts_at, due_at: turn(name, n).due_at });
const swapItem = (name, direction, extra = {}) => ({
  swap_id: `swap-${name}-${direction}`, status: 'pending', direction, partner: person(name),
  your_due_at: turn('Hari', 1).due_at, their_due_at: turn(name, 2).due_at,
  your_weekend_starts_at: turn('Hari', 1).weekend_starts_at, their_weekend_starts_at: turn(name, 2).weekend_starts_at,
  not_applied: false, created_at: '2026-01-12T10:00:00.000Z', ...extra,
});
const swapList = (swaps = [], turns = [swapTurn('Hari', 1), swapTurn('Jijo', 2), swapTurn('Arun', 3)]) => ({ ok: true, swaps, turns });
const swapText = (page) => textOf(page.panels.swaps.innerHTML);
const swapDialogText = (page) => textOf(page.swapDialog.innerHTML);
function openSwaps(list = swapList(), as = HARI) {
  const page = withHari(schedule(), as);
  page.succeed(vacationList());
  page.openPlans('swaps');
  page.succeed(list);
  return page;
}

test('the Swaps tab loads with the session, explains that pending requests change nothing, and groups requests by status', () => {
  const page = withHari();
  page.openPlans('swaps');
  assert.equal(page.calls[page.calls.length - 1], 'listSwaps');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari' }]);
  assert.match(swapText(page), /Loading swaps…/);
  page.succeed(swapList([
    swapItem('Jijo', 'incoming'),
    swapItem('Arun', 'outgoing'),
    swapItem('Jijo', 'incoming', { swap_id: 'swap-accepted', status: 'accepted' }),
    swapItem('Arun', 'incoming', { swap_id: 'swap-off', status: 'accepted', not_applied: true }),
  ]));
  const text = swapText(page);
  assert.match(text, /^Swaps Trade one cleaning weekend for another\. Nothing changes until they accept, and the rotation order stays put\. Request a swap/);
  assert.ok(text.includes('Asked of you Jijo Waiting for an answer You clean Sat 31 Jan – Sun 1 Feb (Jijo’s turn) Jijo cleans Sat 24 – Sun 25 Jan (your turn) Accept Decline'), text);
  assert.ok(text.includes('You asked Arun Waiting for an answer You clean Sat 31 Jan – Sun 1 Feb (Arun’s turn) Arun cleans Sat 24 – Sun 25 Jan (your turn) Cancel request'), text);
  assert.ok(text.includes('Accepted Jijo Accepted You clean Sat 31 Jan – Sun 1 Feb (Jijo’s turn) Jijo cleans Sat 24 – Sun 25 Jan (your turn) Arun Not in effect'), text);
  assert.ok(text.endsWith('Not in effect: someone is away or inactive that weekend, so the usual turns stand. Nothing else changed.'), text);
  const html = page.panels.swaps.innerHTML;
  assert.equal((html.match(/data-action="swap-accept"/g) || []).length, 1 + 0, 'accept is only on pending incoming requests');
  assert.equal((html.match(/data-action="swap-cancel"/g) || []).length, 1, 'cancel is only on pending outgoing requests');
  assert.equal((html.match(/data-action="swap-decline"/g) || []).length, 1);
  const calls = page.calls.length;
  page.tabClick('schedule');
  page.openPlans('swaps');
  assert.equal(page.calls.length, calls, 'a recent list is kept');
});

test('empty, error and nothing-to-swap states are clear, and a failed load can be retried', () => {
  const none = openSwaps(swapList([], []));
  assert.match(swapText(none), /No swaps yet There is no turn you could swap right now./);
  assert.doesNotMatch(none.panels.swaps.innerHTML, /swap-request/, 'no button when nothing can be swapped');
  const only = openSwaps(swapList([], [swapTurn('Hari', 1)]));
  assert.doesNotMatch(only.panels.swaps.innerHTML, /swap-request/, 'nobody else has a turn to take');
  const empty = openSwaps();
  assert.ok(swapText(empty).endsWith('No swaps yet Busy weekend coming up? Ask a roommate to trade.'));
  assert.match(empty.panels.swaps.innerHTML, /data-action="swap-request"/);

  const broken = withHari();
  broken.openPlans('swaps');
  broken.fail();
  assert.match(swapText(broken), /Couldn’t load the swaps Check your connection and try again. Try again/);
  broken.swapPanelClick('swap-retry');
  assert.equal(broken.calls[broken.calls.length - 1], 'listSwaps');
  broken.succeed({ ok: true, swaps: [{ nonsense: true }], turns: [] });
  assert.match(swapText(broken), /Couldn’t load the swaps Try again in a moment./);
  const ended = withHari();
  ended.openPlans('swaps');
  ended.succeed(failure('UNAUTHENTICATED'));
  assert.equal(ended.signedIn(), false);
});

test('the request form offers my turns and the others’ turns, previews the exchanged weekends, and sends exactly the choice', () => {
  const page = openSwaps(swapList([], [swapTurn('Hari', 1), swapTurn('Jijo', 2), swapTurn('Hari', 5), swapTurn('Arun', 3)]));
  page.swapPanelClick('swap-request');
  assert.equal(page.swapDialog.open, true);
  const html = page.swapDialog.innerHTML;
  assert.match(html, /id="swap-mine"[^>]*autofocus>/);
  assert.deepEqual([...html.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map((m) => [m[3], Boolean(m[2])]), [
    ['Sat 24 – Sun 25 Jan', true], ['Sat 21 – Sun 22 Feb', false], ['Jijo · Sat 31 Jan – Sun 1 Feb', true], ['Arun · Sat 7 – Sun 8 Feb', false],
  ]);
  const text = swapDialogText(page);
  assert.ok(text.startsWith('Request a swap Your turn to give away'), text);
  assert.ok(text.endsWith('You clean Sat 31 Jan – Sun 1 Feb instead of Jijo Jijo cleans Sat 24 – Sun 25 Jan instead of Hari Nothing changes until Jijo accepts. Send request Not now'), text);
  const slot = page.swapInputs['swap-preview-slot'];
  page.swapInputs['swap-mine'].value = turn('Hari', 5).due_at;
  page.swapInputs['swap-theirs'].value = turn('Arun', 3).due_at;
  page.swapChange();
  assert.equal(textOf(slot.innerHTML), 'You clean Sat 7 – Sun 8 Feb instead of Arun Arun cleans Sat 21 – Sun 22 Feb instead of Hari Nothing changes until Arun accepts.');

  const before = page.calls.length;
  page.swapDialogClick('swap-send');
  page.swapDialogClick('swap-send');
  assert.deepEqual(page.calls.slice(before), ['requestSwap'], 'one request however often it is clicked');
  assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', your_due_at: turn('Hari', 5).due_at, partner_id: 'id-Arun', their_due_at: turn('Arun', 3).due_at }]);
  assert.match(swapDialogText(page), /Saving…/);
  page.succeed({ ok: true, swap: swapItem('Arun', 'outgoing') });
  assert.equal(page.swapDialog.open, false);
  assert.equal(page.calls[page.calls.length - 1], 'listSwaps');
  page.succeed(swapList([swapItem('Arun', 'outgoing')]));
  assert.match(swapText(page), /Request sent to Arun. Nothing changes until they accept. /);
  assert.equal(page.calls.includes('markCleaned'), false);
});

test('accepting asks first, shows the exchange, then reloads the list and refreshes the schedule without blanking it', () => {
  const page = openSwaps(swapList([swapItem('Jijo', 'incoming')]));
  const schedulePage = page.app.innerHTML;
  page.swapPanelClick('swap-accept', { 'data-swap-id': 'swap-Jijo-incoming' });
  assert.equal(swapDialogText(page), 'Accept Jijo’s swap? You clean Sat 31 Jan – Sun 1 Feb (Jijo’s turn) Jijo cleans Sat 24 – Sun 25 Jan (your turn) Cleaning changes for just these two weekends. Accept swap Not now');
  assert.match(page.swapDialog.innerHTML, /data-action="swap-close" autofocus/, 'Not now is the safe default');
  const before = page.calls.length;
  page.swapDialogClick('swap-confirm');
  assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', swap_id: 'swap-Jijo-incoming' }]);
  assert.equal(page.calls[before], 'acceptSwap');
  page.succeed({ ok: true, swap: swapItem('Jijo', 'incoming', { status: 'accepted' }) });
  assert.deepEqual(page.calls.slice(before + 1), ['listSwaps', 'getRotationSchedule']);
  assert.equal(page.app.innerHTML, schedulePage, 'the schedule stays on screen while it refreshes');
  page.succeedCall(before + 2, schedule({ current: { status: 'pending' } }));
  page.succeedCall(before + 1, swapList([swapItem('Jijo', 'incoming', { status: 'accepted' })]));
  assert.match(swapText(page), /Swap accepted: you and Jijo trade those two weekends./);
});

test('decline and cancel ask first, only on the right requests, and change nothing else', () => {
  const page = openSwaps(swapList([swapItem('Jijo', 'incoming'), swapItem('Arun', 'outgoing')]));
  page.swapPanelClick('swap-cancel', { 'data-swap-id': 'swap-Jijo-incoming' });
  page.swapPanelClick('swap-accept', { 'data-swap-id': 'swap-Arun-outgoing' });
  page.swapPanelClick('swap-decline', { 'data-swap-id': 'swap-Arun-outgoing' });
  assert.equal(page.swapDialog.open, false, 'someone else’s side of a request opens nothing');

  page.swapPanelClick('swap-decline', { 'data-swap-id': 'swap-Jijo-incoming' });
  assert.equal(swapDialogText(page), 'Decline Jijo’s swap? Nothing changes. They’ll see it was declined. Decline swap Not now');
  let before = page.calls.length;
  page.swapDialogClick('swap-confirm');
  assert.equal(page.calls[before], 'declineSwap');
  page.succeed({ ok: true });
  assert.equal(page.calls.includes('getRotationSchedule', before), false, 'declining does not refresh the schedule');
  assert.deepEqual(page.calls.slice(before + 1), ['listSwaps']);
  page.succeed(swapList([swapItem('Arun', 'outgoing')]));
  assert.match(swapText(page), /Request declined./);

  page.swapPanelClick('swap-cancel', { 'data-swap-id': 'swap-Arun-outgoing' });
  assert.equal(swapDialogText(page), 'Cancel your request to Arun? Nothing changes. Cancel request Not now');
  before = page.calls.length;
  page.swapDialogClick('swap-confirm');
  assert.deepEqual(page.callArguments[before], [{ token: 'token-Hari', swap_id: 'swap-Arun-outgoing' }]);
  page.swapEscape(); // busy: Escape cannot close it
  assert.equal(page.swapDialog.open, true);
  page.succeed({ ok: true });
  page.succeed(swapList());
  assert.match(swapText(page), /Request cancelled./);
  page.swapPanelClick('swap-request');
  page.swapEscape();
  assert.equal(page.swapDialog.open, false);
  assert.equal(page.swapDialog.innerHTML, '');
});

test('stale requests, vacation conflicts and other refusals are explained in plain words and reload the list', () => {
  const cases = [
    ['SWAP_STALE', /schedule changed \(for example, someone planned a vacation\), so this swap no longer fits/],
    ['SWAP_PARTNER_UNAVAILABLE', /One of you is away or inactive that weekend/],
    ['SWAP_NOT_PENDING', /already answered or cancelled/],
    ['SWAP_NOT_FOUND', /isn’t there any more/],
    ['SWAP_TURN_TAKEN', /already part of another swap/],
    ['SWAP_NOT_YOURS', /isn’t yours to change/],
    ['BUSY', /Someone else is saving/],
    ['SOMETHING_NEW', /Something went wrong, so nothing was changed/],
  ];
  for (const [code, message] of cases) {
    const page = openSwaps(swapList([swapItem('Jijo', 'incoming')]));
    page.swapPanelClick('swap-accept', { 'data-swap-id': 'swap-Jijo-incoming' });
    page.swapDialogClick('swap-confirm');
    page.succeed(failure(code));
    assert.equal(page.swapDialog.open, false, code);
    assert.equal(page.calls[page.calls.length - 1], 'listSwaps', `${code}: the list is reloaded`);
    assert.equal(page.calls.includes('getRotationSchedule', LOADED.length), false);
    page.succeed(swapList([swapItem('Jijo', 'incoming')]));
    assert.match(swapText(page), message, code);
    assert.doesNotMatch(swapText(page), /Server detail/);
  }
  const lost = openSwaps(swapList([swapItem('Jijo', 'incoming')]));
  lost.swapPanelClick('swap-accept', { 'data-swap-id': 'swap-Jijo-incoming' });
  lost.swapDialogClick('swap-confirm');
  lost.fail();
  lost.succeed(swapList([swapItem('Jijo', 'incoming')]));
  assert.match(swapText(lost), /couldn’t confirm that it saved/);
  const ended = openSwaps(swapList([swapItem('Jijo', 'incoming')]));
  ended.swapPanelClick('swap-accept', { 'data-swap-id': 'swap-Jijo-incoming' });
  ended.swapDialogClick('swap-confirm');
  ended.succeed(failure('UNAUTHENTICATED'));
  assert.equal(ended.signedIn(), false);
  assert.equal(ended.swapDialog.open, false);
  assert.equal(ended.panels.swaps.innerHTML, '');
});

test('names in the Swaps tab are escaped, and the requests never carry a roommate id of the viewer', () => {
  const hostile = swapItem('<img src=x onerror=alert(1)>', 'incoming');
  const page = openSwaps(swapList([hostile], [swapTurn('Hari', 1), swapTurn('<b>Eve</b>', 2)]));
  assert.doesNotMatch(page.panels.swaps.innerHTML, /<img|<b>/);
  page.swapPanelClick('swap-request');
  assert.doesNotMatch(page.swapDialog.innerHTML, /<b>/);
  page.swapInputs['swap-mine'].value = turn('Hari', 1).due_at;
  page.swapInputs['swap-theirs'].value = turn('<b>Eve</b>', 2).due_at;
  page.swapDialogClick('swap-send');
  assert.equal(Object.keys(page.callArguments[page.calls.length - 1][0]).sort().join(), 'partner_id,their_due_at,token,your_due_at');
});

// Member cards, profiles and avatars

const memberResult = (name, extra = {}) => ({
  ok: true,
  member: { roommate_id: `id-${name}`, name, avatar: null, is_you: false },
  stats: { completed: 12, on_time: 11, on_time_percent: 92 },
  recent: [{ weekend_starts_at: '2026-01-09T23:00:00.000Z', due_at: '2026-01-11T23:00:00.000Z', outcome: 'completed', completed_at: '2026-01-10T18:30:00.000Z', resolved_at: '2026-01-10T18:30:00.000Z', swapped: false }],
  next: { weekend_starts_at: turn('Jijo', 1).weekend_starts_at, due_at: turn('Jijo', 1).due_at, current: false, covering: null },
  ...extra,
});
const memberText = (page) => textOf(page.memberDialog.innerHTML);
const own = (name = 'Hari', extra = {}) => memberResult(name, { member: { roommate_id: `id-${name}`, name, avatar: null, is_you: true }, ...extra });

test('a Coming up card is a button that opens that roommate’s profile: one read, with the statistics from the server', () => {
  const page = withHari();
  page.cardClick('id-Jijo');
  assert.equal(page.memberDialog.open, true);
  assert.match(memberText(page), /^Jijo/, 'the name shows while loading');
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile']);
  assert.deepEqual(plain(page.callArguments[2]), [{ token: 'token-Hari', roommate_id: 'id-Jijo' }]);

  page.succeedCall(2, memberResult('Jijo'));
  const text = memberText(page);
  assert.match(text, /^Jijo Cleanings done 12 12 turns On time 92% 11 of 12 by the deadline Next turn Sat 24 – Sun 25 Jan Coming up Recent cleanings Sat 10 – Sun 11 Jan Cleaned Close$/);
  assert.doesNotMatch(page.memberDialog.innerHTML, /member-avatar|pick-avatar|Change avatar/, 'nobody else’s avatar can be changed');
  assert.match(page.memberDialog.innerHTML, /data-action="close-member" autofocus/);

  page.memberClick('close-member');
  assert.equal(page.memberDialog.open, false);
  page.cardClick('id-Nobody');
  assert.equal(page.memberDialog.open, false, 'someone outside the household list opens nothing');
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile']);
});

test('the profile says what it can when there is nothing to show yet, and escapes names', () => {
  const page = withHari(schedule({ roommates: [person('Arun'), person('Hari'), person('<b>Jijo</b>', 'id-Jijo')] }));
  page.cardClick('id-Jijo');
  page.succeedCall(2, memberResult('<b>Jijo</b>', { member: { roommate_id: 'id-Jijo', name: '<b>Jijo</b>', avatar: null, is_you: false }, stats: { completed: 0, on_time: 0, on_time_percent: null }, recent: [], next: null }));
  assert.doesNotMatch(page.memberDialog.innerHTML, /<b>/);
  assert.match(memberText(page), /Cleanings done 0 0 turns On time – No cleanings yet Next turn – Nothing in the coming months Recent cleanings No cleanings on record yet\./);

  const swap = withHari();
  swap.cardClick('id-Jijo');
  swap.succeedCall(2, memberResult('Jijo', { next: { weekend_starts_at: turn('Jijo', 1).weekend_starts_at, due_at: turn('Jijo', 1).due_at, current: true, covering: { roommate_id: 'id-Arun', name: 'Arun' } } }));
  assert.match(memberText(swap), /Covering for Arun \(swap\)/);
});

test('a profile that cannot be loaded or makes no sense says so, retries, and ignores late or foreign answers', () => {
  for (const answer of ['network', failure('INTERNAL_ERROR'), { ok: true }, memberResult('Arun'), undefined]) {
    const page = withHari();
    page.cardClick('id-Jijo');
    if (answer === 'network') page.failCall(2);
    else page.succeedCall(2, answer);
    assert.match(memberText(page), /Couldn’t load this profile/);
    assert.doesNotMatch(page.memberDialog.innerHTML, /INTERNAL|Server detail/);
    page.memberClick('retry-member');
    assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile', 'getMemberProfile']);
    page.succeedCall(3, memberResult('Jijo'));
    assert.match(memberText(page), /Cleanings done 12/);
  }

  const closed = withHari();
  closed.cardClick('id-Jijo');
  closed.memberEscape();
  assert.equal(closed.memberDialog.open, false);
  closed.succeedCall(2, memberResult('Jijo'));
  assert.equal(closed.memberDialog.open, false, 'an answer after closing does not reopen it');
  assert.equal(closed.memberDialog.innerHTML, '');

  const out = withHari();
  out.cardClick('id-Jijo');
  out.succeedCall(2, failure('UNAUTHENTICATED'));
  assert.equal(out.signedIn(), false, 'an ended session goes back to sign-in');
  assert.equal(out.memberDialog.innerHTML, '');
});

const HUMAN_IDS = ['ana', 'ben', 'chen', 'dara', 'eli', 'fatima', 'gus', 'hana', 'ivo', 'jules', 'kofi', 'lena', 'miro', 'noor'];

test('only your own profile offers the avatar picker; a pick sends just the avatar, once, and shows everywhere', () => {
  const page = withHari();
  page.cardClick('id-Hari');
  page.succeedCall(2, own());
  assert.match(memberText(page), /^Hari You /);
  assert.match(page.memberDialog.innerHTML, /data-action="member-avatar"/);

  page.memberClick('member-avatar');
  const picker = page.memberDialog.innerHTML;
  assert.deepEqual([...picker.matchAll(/data-avatar="([a-z]*)"/g)].map((m) => m[1]), [...HUMAN_IDS, 'sun', 'moon', 'bolt', 'flame', 'wave', 'peak', 'star', 'drop', '']);
  assert.equal((picker.match(/aria-pressed="true"/g) || []).length, 1, 'the current choice (the initial) is marked');
  assert.match(textOf(picker), /^Choose your avatar /);
  assert.doesNotMatch(picker, /\p{Extended_Pictographic}/u);

  page.memberClick('pick-avatar', { 'data-avatar': 'bogus' });
  page.memberClick('pick-avatar', { 'data-avatar': 'flame' });
  page.memberClick('pick-avatar', { 'data-avatar': 'moon' });
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile', 'setMyAvatar'], 'one request, however often it is clicked');
  assert.deepEqual(plain(page.callArguments[3]), [{ token: 'token-Hari', avatar: 'flame' }], 'no roommate in the request');
  assert.match(page.memberDialog.innerHTML, /data-avatar="flame" aria-pressed="false" disabled>/);

  page.succeedCall(3, { ok: true, avatar: 'flame' });
  assert.match(memberText(page), /^Hari You Avatar updated\./);
  assert.match(page.memberDialog.innerHTML, /avatar avatar-lg tone-5" aria-hidden="true"><svg/, 'the profile shows it');
  assert.match(page.app.innerHTML, /avatar avatar-xl tone-5" aria-hidden="true"><svg/, 'and so does Hari’s card in Coming up');
  assert.match(page.profileButton.innerHTML, /avatar avatar-sm tone-5" aria-hidden="true"><svg/, 'and the profile entry');
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile', 'setMyAvatar'], 'redrawing asks the server nothing');

  page.memberClick('member-avatar');
  assert.equal((page.memberDialog.innerHTML.match(/aria-pressed="true"/g) || []).length, 1);
  page.memberDialog.listeners.click({ target: { getAttribute: (name) => ({ 'data-action': 'pick-avatar', 'data-avatar': '' })[name] ?? null } }); // a real attribute value of ''
  assert.deepEqual(plain(page.callArguments[4]), [{ token: 'token-Hari', avatar: null }], 'Initial clears it');
  page.succeedCall(4, { ok: true, avatar: null });
  assert.match(page.app.innerHTML, /avatar avatar-xl tone-\d" aria-hidden="true">H</);
});

test('nobody can pick an avatar from someone else’s profile, and a failed save changes nothing', () => {
  const page = withHari();
  page.cardClick('id-Jijo');
  page.succeedCall(2, memberResult('Jijo'));
  page.memberClick('member-avatar');
  page.memberClick('pick-avatar', { 'data-avatar': 'sun' });
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile']);
  assert.doesNotMatch(page.memberDialog.innerHTML, /avatar-choice/);

  for (const [answer, pattern] of [[failure('BUSY'), /Someone else is saving right now/], [failure('WRITE_FAILED'), /Nothing changed/], ['network', /Nothing changed/], [undefined, /Nothing changed/]]) {
    const mine = withHari();
    mine.cardClick('id-Hari');
    mine.succeedCall(2, own());
    mine.memberClick('member-avatar');
    mine.memberClick('pick-avatar', { 'data-avatar': 'sun' });
    if (answer === 'network') mine.failCall(3);
    else mine.succeedCall(3, answer);
    assert.match(textOf(mine.memberDialog.innerHTML), pattern);
    assert.match(mine.memberDialog.innerHTML, /role="alert"/);
    assert.doesNotMatch(mine.memberDialog.innerHTML, /Server detail/);
    assert.doesNotMatch(mine.app.innerHTML, /avatar avatar-xl tone-\d" aria-hidden="true"><svg/, 'nothing changed on the page');
    assert.doesNotMatch(mine.memberDialog.innerHTML, / disabled/, 'the picker is usable again');
  }
});

test('avatars from the schedule are drawn everywhere a person shows, and an unknown one falls back to the initial', () => {
  const roommates = [{ ...person('Arun'), avatar: 'wave' }, { ...person('Hari'), avatar: 'sun' }, { ...person('Jijo'), avatar: 'not-bundled' }];
  const page = withHari(schedule({ roommates }));
  const cards = page.app.innerHTML.match(/<li><button class="member-card"[\s\S]*?<\/li>/g);
  assert.match(cards[0], /avatar-xl tone-\d" aria-hidden="true">J</, 'an unknown avatar shows the initial');
  assert.match(cards[1], /avatar-xl tone-4" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 9c3-3/, 'Arun’s wave');
  assert.match(cards[2], /avatar-xl tone-1" aria-hidden="true"><svg/, 'Hari’s sun in Coming up');
  assert.match(textOf(page.app.innerHTML), /Jijo Up next/, 'the text never depends on the picture');
  assert.doesNotMatch(page.app.innerHTML, /\p{Extended_Pictographic}/u);

  page.succeedCall(1, vacationList(vacationItem('Arun')));
  assert.match(page.panels.vacation.innerHTML, /avatar avatar-sm tone-4" aria-hidden="true"><svg/, 'the vacation list uses it too');
});

test('Profile offers a way to your own profile, and signing out forgets every avatar and profile', () => {
  const page = withHari(schedule({ roommates: [{ ...person('Arun'), avatar: 'moon' }, { ...person('Hari'), avatar: 'sun' }, person('Jijo')] }));
  page.openProfile();
  assert.match(page.profileDialog.innerHTML, /data-action="open-member" data-roommate-id="id-Hari"/);
  page.profileDialog.listeners.click({ target: { getAttribute: (name) => ({ 'data-action': 'open-member', 'data-roommate-id': 'id-Hari' })[name] || null } });
  assert.equal(page.profileDialog.open, false);
  assert.equal(page.memberDialog.open, true);
  assert.deepEqual(page.calls, [...LOADED, 'getMemberProfile']);

  page.succeedCall(2, own('Hari', { member: { roommate_id: 'id-Hari', name: 'Hari', avatar: 'sun', is_you: true } }));
  page.memberClick('close-member');
  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.memberDialog.innerHTML, '');
  assert.equal(page.signedIn(), false);
  assert.equal(page.view('Object.keys(avatarDirectory).length'), 0, 'the next person sees none of them');
});

test('the page draws fourteen illustrated people and the eight older avatars, with no colour of their own and nothing loaded', () => {
  const page = loadFrontend();
  const avatars = page.view('AVATARS');
  assert.equal(avatars.length, 22);
  assert.equal(new Set(avatars.map((a) => a.id)).size, 22);
  const people = avatars.filter((a) => a.art);
  assert.deepEqual([...people.map((a) => a.id)], HUMAN_IDS);
  assert.equal(new Set(people.map((a) => a.art)).size, 14, 'each person looks different');
  for (const { art } of people) {
    assert.match(art, /^<rect class="av-b\d" /, 'a background first');
    assert.match(art, /class="av-s\d"/, 'a face');
    assert.doesNotMatch(art, /fill=|stroke=|style=|#|url\(|href|<image|<script|<text|on\w+=/, 'only classes: the colours are the --av-* tokens');
    assert.doesNotMatch(art, /\p{Extended_Pictographic}/u);
  }
  const legacy = avatars.filter((a) => a.glyph);
  assert.deepEqual([...legacy.map((a) => a.id)], ['sun', 'moon', 'bolt', 'flame', 'wave', 'peak', 'star', 'drop'], 'existing choices stay valid');
  assert.equal(new Set(legacy.map((a) => a.glyph)).size, 8);
  for (const { glyph, tone } of legacy) {
    assert.doesNotMatch(glyph, /fill=|stroke=|style=|#|url\(|href|<image|<script/, 'drawn in the text colour of the tone');
    assert.ok(tone >= 1 && tone <= 6);
  }
});

test('a picked person is drawn everywhere through one function; initials and older picks still work', () => {
  const page = loadFrontend();
  const view = (expression) => page.view(expression);
  view("setAvatarDirectory([{ roommate_id: 'a', avatar: 'fatima' }, { roommate_id: 'b', avatar: 'flame' }, { roommate_id: 'c', avatar: null }, { roommate_id: 'd', avatar: 'ghost' }])");
  const draw = (id, name) => view("avatar({ roommate_id: '" + id + "', name: '" + name + "' }, 'md')");
  assert.match(draw('a', 'Ann'), /^<span class="avatar avatar-md avatar-art" aria-hidden="true"><svg viewBox="0 0 64 64"/, 'a person');
  assert.match(draw('b', 'Bo'), /^<span class="avatar avatar-md tone-5" aria-hidden="true"><svg class="icon"/, 'an older glyph');
  assert.match(draw('c', 'Cy'), />C<\/span>$/, 'no pick: the initial');
  assert.match(draw('d', 'Di'), />D<\/span>$/, 'an unknown value shows the initial too');
  assert.equal(view("avatarMarkup(avatarSpec('fatima'), 'xl')"), view("avatarMarkup(AVATARS.filter(function (a) { return a.id === 'fatima'; })[0], 'xl')"));
});

// The Clean League (Leaderboard section of History)

const leagueEntry = (name, points, rank, extra = {}) => ({
  rank,
  roommate: { roommate_id: `id-${name}`, name, avatar: null, active: true },
  is_you: name === 'Hari',
  points,
  completed: Math.round(points / 15),
  on_time: Math.round(points / 15),
  late: 0,
  missed: 0,
  skipped: 0,
  on_time_percent: points ? 100 : null,
  best_streak: 2,
  current_streak: points ? 2 : 0,
  ...extra,
});
const leaderboard = (entries, extra = {}) => ({ ok: true, period: 'month', month: '2026-03', entries, ...extra });
const STANDINGS = [leagueEntry('Hari', 45, 1), leagueEntry('Jijo', 30, 2), leagueEntry('Arun', 30, 2), leagueEntry('Kim', 15, 4, { roommate: { roommate_id: 'id-Kim', name: 'Kim', avatar: null, active: false } })];
const leagueCall = (page) => page.calls.lastIndexOf('getLeaderboard');
const leagueArgs = (page) => page.callArguments[leagueCall(page)][0];
const openLeague = (answer = leaderboard(STANDINGS)) => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1)]));
  page.historyClick('history-section', { 'data-section': 'league' });
  if (answer) page.succeedCall(leagueCall(page), answer);
  return page;
};

test('the History tab has History and Leaderboard sections; the Leaderboard loads once, This month first', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1)]));
  assert.match(page.panels.history.innerHTML, /data-section="log" aria-pressed="true"/);
  assert.equal(page.calls.includes('getLeaderboard'), false, 'not loaded until asked for');

  page.historyClick('history-section', { 'data-section': 'league' });
  assert.deepEqual(plain(leagueArgs(page)), { token: 'token-Hari', period: 'month' });
  assert.match(historyText(page), /^The Clean League History Leaderboard This month All time Counting the points…/);
  assert.match(page.panels.history.innerHTML, /data-period="month" aria-pressed="true">This month/);
  assert.doesNotMatch(page.panels.history.innerHTML, /download-history/, 'the CSV button belongs to the History section');

  page.succeedCall(leagueCall(page), leaderboard(STANDINGS));
  assert.match(historyText(page), /March 2026/);
  const calls = page.calls.length;
  page.historyClick('history-section', { 'data-section': 'log' });
  assert.match(historyText(page), /^History History Leaderboard/);
  page.historyClick('history-section', { 'data-section': 'league' });
  page.historyClick('history-section', { 'data-section': 'league' });
  assert.equal(page.calls.length, calls, 'switching back and forth asks the server nothing while the data is fresh');
  assert.match(historyText(page), /March 2026/);
});

test('the podium shows only scoring roommates up to rank 3, shared ranks stay shared, and zero scores get no rank', () => {
  const page = openLeague();
  const html = page.panels.history.innerHTML;
  const podium = html.match(/<ol class="podium"[\s\S]*?<\/ol>/)[0];
  assert.deepEqual([...podium.matchAll(/<li class="podium-place podium-(\d)">[\s\S]*?class="name">([^<]*)</g)].map((m) => [m[1], m[2]]), [['1', 'Hari'], ['2', 'Jijo'], ['2', 'Arun']], 'Kim is rank 4: standings only');
  assert.match(textOf(podium), /Rank 1 Hari 45 pts/);

  const rows = html.match(/<ol class="league-list"[\s\S]*?<\/ol>/)[0].match(/<li>[\s\S]*?<\/li>/g).map(textOf);
  assert.deepEqual(rows, [
    '1 Hari (you) Done 3 On time 100% Streak 2 45 pts',
    '2 Jijo Done 2 On time 100% Streak 2 30 pts',
    '2 Arun Done 2 On time 100% Streak 2 30 pts',
    '4 Kim · moved out Done 1 On time 100% Streak 2 15 pts',
  ]);
  assert.match(html, /class="league-row is-static"/, 'a roommate who moved out has no profile to open');
  assert.equal((html.match(/<button class="league-row"/g) || []).length, 3);
  assert.match(textOf(html), /On time: 15 points\. Late: 10\. A vacation skip costs you nothing\./);
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
  for (const [svg] of html.matchAll(/<svg\b[^>]*>/g)) assert.match(svg, /aria-hidden="true" focusable="false"/);
});

test('zero scores crown nobody, null statistics show a dash, and the empty states are kind', () => {
  const zeros = leaderboard([leagueEntry('Arun', 0, 1), leagueEntry('Hari', 0, 1), leagueEntry('Jijo', 0, 1)]);
  const page = openLeague(zeros);
  const html = page.panels.history.innerHTML;
  assert.doesNotMatch(html, /class="podium"/, 'no podium without points');
  assert.match(textOf(html), /A fresh month, a clean slate Mark a turn as cleaned and the first points land here\./);
  const rows = html.match(/<ol class="league-list"[\s\S]*?<\/ol>/)[0].match(/<li>[\s\S]*?<\/li>/g).map(textOf);
  assert.deepEqual(rows.map((row) => row.slice(0, 6)), ['– Arun', '– Hari', '– Jijo'], 'a shared rank 1 of zeros is not shown as a win');
  assert.match(rows[0], /Done 0 On time – Streak 0 0 pts/);

  const all = openLeague(leaderboard(zeros.entries, { period: 'all', month: null }));
  all.historyClick('league-period', { 'data-period': 'all' });
  all.succeedCall(leagueCall(all), leaderboard(zeros.entries, { period: 'all', month: null }));
  assert.match(historyText(all), /The league is waiting for its first points/);

  const empty = openLeague(leaderboard([]));
  assert.match(historyText(empty), /The board is clean Nobody is on the league yet/);
  assert.doesNotMatch(empty.panels.history.innerHTML, /league-list|podium/);

  const single = openLeague(leaderboard([leagueEntry('Hari', 15, 1)]));
  assert.equal((single.panels.history.innerHTML.match(/podium-place/g) || []).length, 1, 'a single scorer is a single podium place');
});

test('This month and All time each ask the server once, show the chosen period, and ignore older answers', () => {
  const page = openLeague();
  const calls = page.calls.length;
  page.historyClick('league-period', { 'data-period': 'month' });
  assert.equal(page.calls.length, calls, 'the period already shown asks nothing');
  page.historyClick('league-period', { 'data-period': 'yearly' });
  assert.equal(page.calls.length, calls, 'an unknown period is ignored');

  page.historyClick('league-period', { 'data-period': 'all' });
  assert.deepEqual(plain(leagueArgs(page)), { token: 'token-Hari', period: 'all' });
  assert.match(page.panels.history.innerHTML, /data-period="all" aria-pressed="true">All time/);
  assert.match(historyText(page), /Counting the points…/);
  const first = leagueCall(page);

  page.historyClick('league-period', { 'data-period': 'month' });
  page.succeedCall(first, leaderboard(STANDINGS, { period: 'all', month: null })); // the older answer
  assert.match(historyText(page), /Counting the points…/, 'an older answer never replaces a newer request');
  page.succeedCall(leagueCall(page), leaderboard([leagueEntry('Hari', 15, 1)]));
  assert.match(historyText(page), /March 2026/);
  assert.doesNotMatch(historyText(page), /Jijo/);

  page.historyClick('league-period', { 'data-period': 'all' });
  page.succeedCall(leagueCall(page), leaderboard(STANDINGS, { period: 'all', month: null }));
  assert.match(historyText(page), /Since the beginning/);
  assert.doesNotMatch(historyText(page), /March 2026/);
});

test('a standing or podium place opens that roommate’s profile; nobody else’s data is needed', () => {
  const page = openLeague();
  page.historyClick('open-member', { 'data-roommate-id': 'id-Jijo' });
  assert.equal(page.memberDialog.open, true);
  assert.equal(page.calls[page.calls.length - 1], 'getMemberProfile');
  assert.deepEqual(plain(page.callArguments[page.callArguments.length - 1]), [{ token: 'token-Hari', roommate_id: 'id-Jijo' }]);
  assert.match(textOf(page.memberDialog.innerHTML), /^Jijo/);
  page.memberClick('close-member');

  const calls = page.calls.length;
  page.historyClick('open-member', { 'data-roommate-id': 'id-Kim' });
  page.historyClick('open-member', { 'data-roommate-id': 'id-Nobody' });
  assert.equal(page.memberDialog.open, false, 'a roommate who moved out, or an unknown one, opens nothing');
  assert.equal(page.calls.length, calls);
});

test('the league can fail, makes no sense, or end the session, and Try again reloads it', () => {
  for (const answer of ['network', failure('INTERNAL_ERROR'), { ok: true }, leaderboard(STANDINGS, { period: 'all', month: null }), leaderboard([{ ...STANDINGS[0], points: -1 }]), undefined]) {
    const page = openLeague(null);
    if (answer === 'network') page.failCall(leagueCall(page));
    else page.succeedCall(leagueCall(page), answer);
    assert.match(historyText(page), /Couldn’t load the league/);
    assert.doesNotMatch(page.panels.history.innerHTML, /INTERNAL|Server detail/);
    page.historyClick('retry-league');
    assert.equal(page.calls.filter((name) => name === 'getLeaderboard').length, 2);
    page.succeedCall(leagueCall(page), leaderboard(STANDINGS));
    assert.match(historyText(page), /March 2026/);
  }
  const out = openLeague(failure('UNAUTHENTICATED'));
  assert.equal(out.signedIn(), false);
  assert.equal(out.panels.history.innerHTML, '');
});

test('a league error quotes the request reference when the server gave one, and only then', () => {
  const page = openLeague({ ...failure('INTERNAL_ERROR'), error: { ...failure('INTERNAL_ERROR').error, request_id: 'abcdef012345' } });
  assert.match(historyText(page), /Couldn’t load the league Try again in a moment\. Reference: abcdef012345\. Try again/);
  page.historyClick('retry-league');
  page.failCall(leagueCall(page));
  assert.match(historyText(page), /Check your connection and try again\. Try again/, 'a network failure has no reference');
  assert.doesNotMatch(historyText(page), /Reference/);
  const odd = openLeague({ ok: false, error: { code: 'INTERNAL_ERROR', request_id: '<b>not-hex</b>' } });
  assert.doesNotMatch(historyText(odd), /Reference|not-hex/, 'only a well-formed reference is shown');
  assert.match(historyText(openLeague(leaderboard([leagueEntry('Hari', 0, 1)]))), /A fresh month, a clean slate/, 'the empty state is not an error');
});

test('names are escaped, a cleaning refreshes the league on the next visit, and signing out forgets it', () => {
  const page = openLeague(leaderboard([leagueEntry('<b>Hari</b>', 15, 1, { roommate: { roommate_id: 'id-Hari', name: '<b>Hari</b>', avatar: null, active: true } })]));
  assert.doesNotMatch(page.panels.history.innerHTML, /<b>/);
  assert.match(page.panels.history.innerHTML, /&lt;b&gt;Hari&lt;\/b&gt;/);

  const before = page.calls.filter((name) => name === 'getLeaderboard').length;
  page.tabClick('schedule');
  page.clickMark();
  page.dialogClick('confirm-clean');
  page.succeed({ ok: true, completed_at: '2026-01-14T12:00:00.000Z' });
  page.succeed(schedule());
  page.tabClick('history');
  assert.equal(page.calls.filter((name) => name === 'getLeaderboard').length, before + 1, 'the new points are fetched');

  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.panels.history.innerHTML, '');
  assert.equal(page.view('historySection'), 'log');
  assert.equal(page.view('leagueStatus'), 'idle');
});

// Cleaning photos

const bytesB64 = (n) => Buffer.alloc(n, 3).toString('base64');
const jpegUrl = (n) => `data:image/jpeg;base64,${bytesB64(n)}`;
const PHOTO_DATA = bytesB64(300);
const photoOk = { ok: true, mime_type: 'image/jpeg', data: PHOTO_DATA };
const lastCallOf = (page, name) => page.calls.lastIndexOf(name);
const countOf = (page, name) => page.calls.filter((c) => c === name).length;
/** Fakes the browser parts of the shrinking: an image of `width` x `height`, and JPEG sizes from `size(quality, w, h)`. */
function fakePhotoEnv(page, { width = 4000, height = 3000, size = () => 1000, readError = false, decodeError = false } = {}) {
  const env = page.view('photoEnv');
  const draws = [];
  env.readFile = (file, done) => (readError ? done(new Error('read')) : done(null, 'data:image/png;base64,AAAA'));
  env.loadImage = (url, done) => (decodeError ? done(new Error('decode')) : done(null, { width, height }));
  env.makeCanvas = (w, h) => {
    const context = { fillRect: (...a) => draws.push(['fill', ...a]), drawImage: (img, x, y, dw, dh) => draws.push(['draw', dw, dh]), set fillStyle(v) { draws.push(['style', v]); } };
    return { width: w, height: h, getContext: () => context, toDataURL: (type, quality) => (draws.push(['encode', type, quality, w, h]), jpegUrl(size(quality, w, h))) };
  };
  return draws;
}
const pickFile = (page, input = 'photoCamera', file = { type: 'image/jpeg', size: 4e6, name: 'p.jpg' }) => {
  page[input].files = [file];
  page[input].listeners.change();
};
const afterCleaning = (logId = 'log-new') => {
  const page = withHari();
  page.clickMark();
  page.dialogClick('confirm-clean');
  page.succeed({ ok: true, completed_at: '2026-01-14T12:00:00.000Z', ...(logId ? { log_id: logId } : {}) });
  page.succeed(schedule());
  return page;
};

test('a photo is shrunk to at most 1280 px and 500 KB: quality first, then size, never enlarged, white behind transparency', () => {
  const page = loadFrontend();
  const compress = page.view('compressPhoto');
  const run = (file = { type: 'image/png', size: 1e6 }) => {
    let outcome;
    compress(file, (error, result) => {
      outcome = { error: error && error.code, result: result && { w: result.width, h: result.height, bytes: result.bytes } };
    });
    return outcome;
  };
  const limit = 500 * 1024;

  let draws = fakePhotoEnv(page, { size: () => 80 * 1024 });
  assert.deepEqual(run().result, { w: 1280, h: 960, bytes: 80 * 1024 }, 'the longest edge is 1280, the shape is kept');
  assert.deepEqual(draws.slice(0, 3).map((d) => d[0]), ['style', 'fill', 'draw'], 'the canvas is filled white before the picture is drawn');
  assert.equal(draws[0][1], '#fff');
  assert.deepEqual(draws.filter((d) => d[0] === 'encode').map((d) => d[2]), [0.85], 'the first quality that fits is used');

  draws = fakePhotoEnv(page, { width: 800, height: 600, size: () => 10 });
  assert.deepEqual(run().result, { w: 800, h: 600, bytes: 10 }, 'a small photo is never enlarged');
  draws = fakePhotoEnv(page, { width: 900, height: 3000, size: () => 10 });
  assert.deepEqual([run().result.w, run().result.h], [384, 1280], 'portrait: the height is the longest edge');

  draws = fakePhotoEnv(page, { size: (q) => (q > 0.6 ? limit + 1 : limit) });
  assert.equal(run().result.bytes, limit, 'exactly 500 KB is fine');
  assert.deepEqual(draws.filter((d) => d[0] === 'encode').map((d) => d[2]), [0.85, 0.75, 0.65, 0.55], 'quality is lowered step by step');

  draws = fakePhotoEnv(page, { size: (q, w) => (w > 1000 ? limit + 1 : 1000) });
  const smaller = run().result;
  assert.deepEqual([smaller.w, smaller.h], [768, 576], 'when quality is not enough, the size steps down (1280, 1024, then 768)');

  fakePhotoEnv(page, { size: () => limit + 1 });
  assert.equal(run().error, 'PHOTO_TOO_LARGE');
  fakePhotoEnv(page, { readError: true });
  assert.equal(run().error, 'PHOTO_UNREADABLE');
  fakePhotoEnv(page, { decodeError: true });
  assert.equal(run().error, 'PHOTO_UNREADABLE');
  fakePhotoEnv(page, { width: 0, height: 0 });
  assert.equal(run().error, 'PHOTO_UNREADABLE');
  fakePhotoEnv(page);
  for (const file of [{ type: 'application/pdf', size: 10 }, { type: '', size: 10 }, { type: 'image/jpeg', size: 31 * 1024 * 1024 }, null]) assert.equal(run(file).error, 'PHOTO_UNREADABLE', JSON.stringify(file));

  assert.equal(page.view('base64Bytes')(bytesB64(1)), 1);
  assert.equal(page.view('base64Bytes')(bytesB64(2)), 2);
  assert.equal(page.view('base64Bytes')(bytesB64(300)), 300);
  assert.equal(page.view('safePhotoSrc')('data:image/jpeg;base64,AAAA'), 'data:image/jpeg;base64,AAAA');
  for (const bad of ['', null, 7, 'https://x/y.jpg', 'javascript:alert(1)', 'data:image/svg+xml;base64,AAAA', 'data:image/jpeg;base64,AA" onerror="x', 'blob:abc', 'data:image/jpeg;base64,AAAA"><script>']) {
    assert.equal(page.view('safePhotoSrc')(bad), '', String(bad));
  }
});

test('after a saved cleaning the page offers a photo, never requires one, and asks the server nothing about photos until used', () => {
  const page = afterCleaning();
  assert.match(page.app.innerHTML, /id="photo-prompt-slot"><section class="card photo-prompt"/);
  assert.match(textOf(page.app.innerHTML), /Show off the shine\? Add a photo of the result\. Totally optional, and you can add one later from History\. Add photo Not now/);
  assert.match(page.app.innerHTML, /data-action="photo-start" data-log-id="log-new"/);
  assert.match(page.app.innerHTML, /Nice work, Hari!/, 'the cleaning is confirmed first');
  assert.equal(page.calls.some((name) => /Photo/.test(name)), false, 'no photo call until the roommate chooses');
  assert.equal(page.photoDialog.open, false, 'no dialog forced open');

  page.appClick('photo-dismiss');
  assert.equal(page.photoSlot.innerHTML, '');
  page.view('showResult')(schedule(), true);
  assert.doesNotMatch(page.app.innerHTML, /Show off the shine/, 'once dismissed it stays away');

  assert.doesNotMatch(afterCleaning(null).app.innerHTML, /Show off the shine/, 'an answer without a log has nothing to attach to');
  const failedClean = withHari();
  failedClean.clickMark();
  failedClean.dialogClick('confirm-clean');
  failedClean.succeed(failure('STALE_TURN'));
  failedClean.succeed(schedule());
  assert.doesNotMatch(failedClean.app.innerHTML, /Show off the shine/, 'no offer when nothing was saved');
  const odd = afterCleaning('../../etc');
  assert.doesNotMatch(odd.app.innerHTML, /photo-start/, 'a malformed ID is never offered');
});

test('adding: camera or gallery, a preview, one upload with only the shrunk photo, and Remove to start over', () => {
  const page = afterCleaning();
  fakePhotoEnv(page, { size: () => 200 * 1024 });
  page.appClick('photo-start', { 'data-log-id': 'log-new' });
  assert.equal(page.photoDialog.open, true);
  assert.match(textOf(page.photoDialog.innerHTML), /^Add a photo Show off the result\. Totally optional\. Take a photo Choose from gallery Not now$/);

  page.photoClick('photo-camera');
  page.photoClick('photo-gallery');
  assert.deepEqual([page.photoCamera.clicks, page.photoGallery.clicks], [1, 1], 'each opens its own picker');
  pickFile(page, 'photoGallery');
  assert.equal(page.photoGallery.value, '', 'the same photo can be picked again');
  assert.match(textOf(page.photoDialog.innerHTML), /^Looking good\? 1280 × 960 · 200 KB Upload photo Remove photo$/);
  assert.match(page.photoDialog.innerHTML, /<img class="photo-img" src="data:image\/jpeg;base64,[A-Za-z0-9+/=]+" alt="The photo you picked">/);
  assert.equal(page.calls.some((name) => name === 'attachCleaningPhoto'), false, 'nothing is sent before Upload');

  page.photoClick('photo-discard');
  assert.match(textOf(page.photoDialog.innerHTML), /^Add a photo/);
  assert.doesNotMatch(page.photoDialog.innerHTML, /<img/);
  pickFile(page);
  page.photoClick('photo-upload');
  page.photoClick('photo-upload');
  assert.equal(countOf(page, 'attachCleaningPhoto'), 1, 'one request, however often it is clicked');
  const args = page.callArguments[lastCallOf(page, 'attachCleaningPhoto')];
  assert.deepEqual(Object.keys(args[0]).sort(), ['log_id', 'photo', 'token']);
  assert.equal(args[0].log_id, 'log-new');
  assert.equal(args[0].photo, bytesB64(200 * 1024), 'the shrunk JPEG, as base64, without a data: prefix');
  assert.match(textOf(page.photoDialog.innerHTML), /Uploading…/);
  page.photoEscape();
  assert.equal(page.photoDialog.open, true, 'it cannot be dismissed mid-upload');

  page.succeedCall(lastCallOf(page, 'attachCleaningPhoto'), { ok: true, log_id: 'log-new' });
  assert.equal(page.photoDialog.open, false);
  assert.equal(page.photoSlot.innerHTML, '', 'the offer is used up');
});

test('a photo that cannot be read, or an upload that fails, never touches the cleaning, and can be retried or removed', () => {
  const page = afterCleaning();
  fakePhotoEnv(page, { decodeError: true });
  page.appClick('photo-start', { 'data-log-id': 'log-new' });
  pickFile(page);
  assert.match(textOf(page.photoDialog.innerHTML), /^Add a photo Show off the result\. Totally optional\. We couldn’t read that photo\. Try a JPEG or PNG\./);
  fakePhotoEnv(page, { size: () => 9e6 });
  pickFile(page);
  assert.match(textOf(page.photoDialog.innerHTML), /too big even after shrinking/);

  fakePhotoEnv(page, { size: () => 100 * 1024 });
  pickFile(page);
  const appBefore = page.app.innerHTML;
  const callsBefore = page.calls.length;
  for (const [answer, pattern] of [[failure('PHOTO_UPLOAD_FAILED'), /Your cleaning is safe and still counts/], [failure('PHOTO_NOT_CONFIGURED'), /Photos aren’t set up yet/], [failure('BUSY'), /Someone else is saving/], [failure('NOT_YOUR_CLEANING'), /Only the roommate who did this cleaning/], [failure('WEIRD'), /Your cleaning is unaffected/], ['network', /Your cleaning is safe/]]) {
    page.photoClick('photo-upload');
    if (answer === 'network') page.failCall(lastCallOf(page, 'attachCleaningPhoto'));
    else page.succeedCall(lastCallOf(page, 'attachCleaningPhoto'), answer);
    assert.match(textOf(page.photoDialog.innerHTML), /^That didn’t go through /);
    assert.match(textOf(page.photoDialog.innerHTML), pattern);
    assert.match(page.photoDialog.innerHTML, /role="alert"/);
    assert.doesNotMatch(page.photoDialog.innerHTML, /Server detail/);
    assert.match(page.photoDialog.innerHTML, /data-action="photo-upload" autofocus>Try again</, 'the same shrunk photo can be sent again');
    assert.equal(page.photoDialog.open, true);
  }
  assert.equal(page.app.innerHTML, appBefore, 'the schedule is exactly as it was');
  assert.deepEqual(page.calls.slice(callsBefore).filter((n) => n !== 'attachCleaningPhoto'), [], 'no schedule, rotation or history call came out of the failures');
  page.photoClick('photo-discard');
  page.photoClick('photo-close');
  assert.equal(page.photoDialog.open, false);
  assert.match(page.app.innerHTML, /photo-start/, 'closing keeps the offer: it can still be used or dismissed');
});

test('History shows photo buttons only where the server allows them, and a photo is fetched only when opened', () => {
  const page = openHistory();
  page.succeed(historyList([
    historyEntry('Jijo', 1, { has_photo: true, can_add_photo: false, can_delete_photo: false }),
    historyEntry('Hari', 2, { has_photo: false, can_add_photo: true, can_delete_photo: false }),
    historyEntry('Arun', 3, { has_photo: false, can_add_photo: false, can_delete_photo: false }),
    historyEntry('Kim', 4),
  ]));
  const html = page.panels.history.innerHTML;
  assert.deepEqual([...html.matchAll(/data-action="(view-photo|add-photo)" data-log-id="([^"]+)"/g)].map((m) => [m[1], m[2]]), [['view-photo', 'log-1'], ['add-photo', 'log-2']]);
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
  assert.equal(countOf(page, 'getCleaningPhoto'), 0, 'listing History downloads no image');

  page.historyClick('view-photo', { 'data-log-id': 'log-3' }); // not offered, and refused if forged
  page.historyClick('view-photo', { 'data-log-id': '../x' });
  page.historyClick('add-photo', { 'data-log-id': 'log-1' });
  page.historyClick('add-photo', { 'data-log-id': 'log-9' });
  assert.equal(page.photoDialog.open, false);

  page.historyClick('view-photo', { 'data-log-id': 'log-1' });
  assert.equal(page.photoDialog.open, true);
  assert.match(textOf(page.photoDialog.innerHTML), /^Jijo · Sat 10 – Sun 11 Jan Close$/, 'the caption names the roommate and weekend');
  assert.equal(countOf(page, 'getCleaningPhoto'), 1);
  assert.deepEqual(plain(page.callArguments[lastCallOf(page, 'getCleaningPhoto')]), [{ token: 'token-Hari', log_id: 'log-1' }]);
  page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), photoOk);
  assert.match(page.photoDialog.innerHTML, new RegExp(`<img class="photo-img" src="data:image/jpeg;base64,${PHOTO_DATA.replace(/[+/]/g, '\\$&')}"`));
  assert.doesNotMatch(page.photoDialog.innerHTML, /photo-delete/, 'no delete without the right');
  page.photoClick('photo-delete');
  page.photoClick('photo-delete-confirm');
  assert.equal(countOf(page, 'deleteCleaningPhoto'), 0);

  page.photoClick('photo-close');
  page.historyClick('view-photo', { 'data-log-id': 'log-1' });
  assert.equal(countOf(page, 'getCleaningPhoto'), 1, 'a photo seen this session is not downloaded again');
  assert.match(page.photoDialog.innerHTML, /<img/);
});

test('a photo that cannot be shown says so and can be retried; hostile or malformed answers are never drawn', () => {
  for (const [answer, pattern] of [['network', /Photos are unavailable right now/], [failure('PHOTO_NOT_FOUND'), /no photo for this cleaning any more/], [failure('PHOTO_STORAGE_FAILED'), /Photos are unavailable/], [{ ok: true, mime_type: 'image/jpeg', data: 'AAAA"><script>x</script>' }, /Photos are unavailable/], [{ ok: true, mime_type: 'text/html', data: 'AAAA' }, /Photos are unavailable/], [{ ok: true }, /Photos are unavailable/]]) {
    const page = openHistory();
    page.succeed(historyList([historyEntry('Jijo', 1, { has_photo: true })]));
    page.historyClick('view-photo', { 'data-log-id': 'log-1' });
    if (answer === 'network') page.failCall(lastCallOf(page, 'getCleaningPhoto'));
    else page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), answer);
    assert.match(textOf(page.photoDialog.innerHTML), /^Couldn’t show the photo /);
    assert.match(textOf(page.photoDialog.innerHTML), pattern);
    assert.doesNotMatch(page.photoDialog.innerHTML, /<img|<script/);
    page.photoClick('photo-retry');
    assert.equal(countOf(page, 'getCleaningPhoto'), 2);
    page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), photoOk);
    assert.match(page.photoDialog.innerHTML, /<img/);
  }
});

test('adding later from History works for your own cleaning, and the list refreshes afterwards', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Hari', 2, { can_add_photo: true })]));
  fakePhotoEnv(page, { size: () => 50 * 1024 });
  page.historyClick('add-photo', { 'data-log-id': 'log-2' });
  assert.match(textOf(page.photoDialog.innerHTML), /^Add a photo/);
  pickFile(page, 'photoGallery');
  page.photoClick('photo-upload');
  assert.equal(plain(page.callArguments[lastCallOf(page, 'attachCleaningPhoto')])[0].log_id, 'log-2');
  const before = countOf(page, 'listCleaningHistory');
  page.succeedCall(lastCallOf(page, 'attachCleaningPhoto'), { ok: true });
  assert.equal(page.photoDialog.open, false);
  assert.equal(countOf(page, 'listCleaningHistory'), before + 1, 'History is reloaded to show the new photo');
  page.succeed(historyList([historyEntry('Hari', 2, { has_photo: true, can_delete_photo: true })]));
  assert.match(page.panels.history.innerHTML, /data-action="view-photo" data-log-id="log-2"/);
  assert.doesNotMatch(page.panels.history.innerHTML, /add-photo/);
});

test('deleting asks first, uses the rights the server reported, forgets the cached photo, and explains a refusal', () => {
  const page = openHistory();
  page.succeed(historyList([historyEntry('Jijo', 1, { has_photo: true, can_delete_photo: true })]));
  page.historyClick('view-photo', { 'data-log-id': 'log-1' });
  page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), photoOk);
  assert.match(page.photoDialog.innerHTML, /data-action="photo-delete"/);
  page.photoClick('photo-delete');
  assert.match(textOf(page.photoDialog.innerHTML), /^Delete this photo\? The cleaning stays on record and still counts\. Only the photo goes\. Delete photo Keep it$/);
  assert.match(page.photoDialog.innerHTML, /data-action="photo-keep" autofocus/, 'the safe choice has focus');
  page.photoClick('photo-keep');
  assert.match(page.photoDialog.innerHTML, /photo-delete"/);
  assert.equal(countOf(page, 'deleteCleaningPhoto'), 0);

  page.photoClick('photo-delete');
  page.photoClick('photo-delete-confirm');
  page.photoClick('photo-delete-confirm');
  assert.equal(countOf(page, 'deleteCleaningPhoto'), 1);
  assert.deepEqual(plain(page.callArguments[lastCallOf(page, 'deleteCleaningPhoto')]), [{ token: 'token-Hari', log_id: 'log-1' }]);
  const before = countOf(page, 'listCleaningHistory');
  page.succeedCall(lastCallOf(page, 'deleteCleaningPhoto'), { ok: true });
  assert.equal(page.photoDialog.open, false);
  assert.equal(countOf(page, 'listCleaningHistory'), before + 1);
  page.succeed(historyList([historyEntry('Jijo', 1)]));
  page.historyClick('view-photo', { 'data-log-id': 'log-1' });
  assert.equal(page.photoDialog.open, false, 'the photo is gone from the page');

  const refused = openHistory();
  refused.succeed(historyList([historyEntry('Jijo', 1, { has_photo: true, can_delete_photo: true })]));
  refused.historyClick('view-photo', { 'data-log-id': 'log-1' });
  refused.succeedCall(lastCallOf(refused, 'getCleaningPhoto'), photoOk);
  for (const [answer, pattern] of [[failure('PHOTO_NOT_YOURS'), /Only the roommate who added this photo, or an admin/], ['network', /couldn’t confirm that the photo was deleted/]]) {
    refused.photoClick('photo-delete');
    refused.photoClick('photo-delete-confirm');
    if (answer === 'network') refused.failCall(lastCallOf(refused, 'deleteCleaningPhoto'));
    else refused.succeedCall(lastCallOf(refused, 'deleteCleaningPhoto'), answer);
    assert.match(textOf(refused.photoDialog.innerHTML), pattern);
    assert.match(refused.photoDialog.innerHTML, /<img/, 'the photo is still shown');
    assert.equal(refused.photoDialog.open, true);
  }
});

test('a profile loads no image until "Show photos" is tapped, then fetches only that roommate’s few and opens one on tap', () => {
  const recent = (n, extra = {}) => ({ log_id: `log-${n}`, weekend_starts_at: turn('Jijo', -n).weekend_starts_at, due_at: turn('Jijo', -n).due_at, outcome: 'completed', completed_at: '2026-01-10T18:30:00.000Z', resolved_at: '2026-01-10T18:30:00.000Z', swapped: false, has_photo: false, can_add_photo: false, can_delete_photo: false, ...extra });
  const page = withHari();
  page.cardClick('id-Jijo');
  page.succeedCall(2, memberResult('Jijo', { recent: [recent(1, { has_photo: true }), recent(2), recent(3, { has_photo: true, can_delete_photo: true })] }));
  assert.equal(countOf(page, 'getCleaningPhoto'), 0, 'opening a profile downloads nothing');
  assert.match(textOf(page.memberDialog.innerHTML), /Photos Show 2 photos/);
  assert.equal(page.memberDialog.innerHTML.match(/data-action="view-photo"/g).length, 2, 'a Photo button on the two rows that have one');

  page.memberClick('member-gallery');
  page.memberClick('member-gallery');
  assert.equal(countOf(page, 'getCleaningPhoto'), 2, 'exactly the two photos, once');
  assert.match(page.memberDialog.innerHTML, /class="skeleton skeleton-tile"/);
  page.succeedCall(lastCallOf(page, 'getCleaningPhoto') - 1, photoOk);
  page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), failure('PHOTO_NOT_FOUND'));
  const html = page.memberDialog.innerHTML;
  assert.equal((html.match(/<img class="photo-img" src="data:image\/jpeg;base64,/g) || []).length, 1);
  assert.match(html, /photo-tile is-missing"><span>Unavailable/);
  assert.match(html, /alt="Cleaning photo, Sat 10 – Sun 11 Jan"/);

  const before = countOf(page, 'getCleaningPhoto');
  page.memberClick('view-photo', { 'data-log-id': 'log-1' });
  assert.equal(page.photoDialog.open, true);
  assert.equal(countOf(page, 'getCleaningPhoto'), before, 'the gallery’s copy is reused');
  assert.match(textOf(page.photoDialog.innerHTML), /^Jijo · Sat 10 – Sun 11 Jan/);
  page.photoClick('photo-close');
  assert.equal(page.memberDialog.open, true, 'back in the profile');

  const none = withHari();
  none.cardClick('id-Jijo');
  none.succeedCall(2, memberResult('Jijo'));
  assert.doesNotMatch(none.memberDialog.innerHTML, /member-gallery|Photos/);
});

test('your own profile can add a photo to a recent cleaning, and the profile refreshes with the gallery collapsed', () => {
  const entry = { log_id: 'log-7', weekend_starts_at: turn('Hari', -1).weekend_starts_at, due_at: turn('Hari', -1).due_at, outcome: 'completed', completed_at: '2026-01-10T18:30:00.000Z', resolved_at: '2026-01-10T18:30:00.000Z', swapped: false, has_photo: false, can_add_photo: true, can_delete_photo: false };
  const page = withHari();
  page.cardClick('id-Hari');
  page.succeedCall(2, own('Hari', { recent: [entry] }));
  assert.match(page.memberDialog.innerHTML, /data-action="add-photo" data-log-id="log-7"/);
  fakePhotoEnv(page, { size: () => 20 * 1024 });
  page.memberClick('add-photo', { 'data-log-id': 'log-7' });
  assert.match(textOf(page.photoDialog.innerHTML), /^Add a photo/);
  pickFile(page);
  page.photoClick('photo-upload');
  page.succeedCall(lastCallOf(page, 'attachCleaningPhoto'), { ok: true });
  assert.equal(page.photoDialog.open, false);
  assert.equal(page.calls[page.calls.length - 1], 'getMemberProfile', 'the profile is reloaded');
  page.succeedCall(page.calls.length - 1, own('Hari', { recent: [{ ...entry, has_photo: true, can_add_photo: false, can_delete_photo: true }] }));
  assert.match(textOf(page.memberDialog.innerHTML), /Photo added\. Nicely done\./);
  assert.match(textOf(page.memberDialog.innerHTML), /Show 1 photo/);
  assert.equal(countOf(page, 'getCleaningPhoto'), 0);
});

test('Schedule and the Leaderboard never download an image, and signing out forgets photos, the offer and the dialog', () => {
  const page = afterCleaning();
  page.tabClick('history');
  page.succeed(historyList([historyEntry('Jijo', 1, { has_photo: true })]));
  page.historyClick('history-section', { 'data-section': 'league' });
  page.succeedCall(lastCallOf(page, 'getLeaderboard'), leaderboard(STANDINGS));
  assert.equal(countOf(page, 'getCleaningPhoto'), 0);

  page.historyClick('history-section', { 'data-section': 'log' });
  page.historyClick('view-photo', { 'data-log-id': 'log-1' });
  page.succeedCall(lastCallOf(page, 'getCleaningPhoto'), photoOk);
  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.photoDialog.innerHTML, '');
  assert.equal(page.photoDialog.open, false);
  assert.equal(page.view('photoPrompt'), null);
  assert.equal(page.view('Object.keys(photoCache).length'), 0);
  assert.equal(page.signedIn(), false);
});

// Session persistence

test('a network or server problem at start-up never clears a valid session; only the server ending it does, and a relaunch signs straight in', () => {
  const stored = JSON.stringify({ token: 'token-Hari', expires_at: FAR_FUTURE });
  for (const [label, answer] of [['no network', 'network'], ['internal error', failure('INTERNAL_ERROR')], ['busy', failure('BUSY')], ['database not ready', failure('DATABASE_NOT_SET_UP')], ['nothing useful', undefined], ['malformed', { ok: true }]]) {
    const page = loadFrontend({ as: 'Hari' });
    if (answer === 'network') page.fail();
    else page.succeed(answer);
    assert.equal(page.signedIn(), true, `${label}: still in the app, not at sign-in`);
    assert.equal(page.storage.get(SESSION_KEY), stored, `${label}: the stored session is untouched`);
    assert.deepEqual(page.callArguments.map(([request]) => request.token), ['token-Hari', ...page.callArguments.slice(1).map(() => 'token-Hari')], `${label}: only the same token is ever sent`);

    page.clickRetry();
    page.succeedCall(page.calls.lastIndexOf('getRotationSchedule'), schedule());
    assert.match(page.app.innerHTML, /id="current-turn"/, `${label}: a retry works with the same session`);
    assert.equal(page.storage.get(SESSION_KEY), stored);

    const relaunch = loadFrontend({ storage: page.storage });
    assert.equal(relaunch.signedIn(), true, `${label}: a relaunch with the same storage needs no sign-in`);
    assert.deepEqual(relaunch.calls, ['getRotationSchedule']);
    assert.deepEqual(plain(relaunch.callArguments[0]), [{ token: 'token-Hari' }]);
  }

  // The same relaunch after the server revoked it: back to sign-in, and the dead token is forgotten.
  const revoked = loadFrontend({ as: 'Hari' });
  revoked.succeed(failure('UNAUTHENTICATED'));
  assert.equal(revoked.storage.has(SESSION_KEY), false);
  assert.equal(loadFrontend({ storage: revoked.storage, as: null }).signedIn(), false);
});

test('the token is only ever sent as a request field: never in the address, the page text or the log', () => {
  const page = loadFrontend({ as: 'Hari' });
  page.succeed(schedule());
  const everything = page.app.innerHTML + page.panels.vacation.innerHTML + page.profileButton.innerHTML + JSON.stringify([...page.storage.entries()].filter(([key]) => key !== SESSION_KEY));
  assert.equal(everything.includes('token-Hari'), false, 'not rendered anywhere on the page, nor stored under another key');
  for (const file of fs.readdirSync(FRONTEND_DIR)) {
    const source = read(file);
    assert.doesNotMatch(source, /console\.(log|info|debug|warn|error)\([^)]*(token|session)/i, `${file}: no logging of the session`);
    assert.doesNotMatch(source, /location\.(href|search|hash)\s*=|history\.(push|replace)State|URLSearchParams|\?token=|#token=/, `${file}: the session never goes into a URL`);
  }
  assert.equal(page.storage.get(SESSION_KEY).includes('password'), false, 'no password is ever stored');
});

// ---------- Phone keyboard ----------

test('when a phone keyboard opens, the shell follows the visible area and the section bar makes room; small changes are ignored', () => {
  const page = withHari();
  page.keyboard(450);
  assert.equal(page.rootProperties['--app-height'], '450px', 'the shell is only as tall as what the keyboard leaves');
  assert.equal(page.rootAttribute('data-keyboard'), 'open');
  page.keyboard(800);
  assert.equal('--app-height' in page.rootProperties, false, 'the dynamic viewport takes over again');
  assert.equal(page.rootAttribute('data-keyboard'), 'closed');
  page.keyboard(740); // a collapsing browser bar, not a keyboard
  assert.equal(page.rootAttribute('data-keyboard'), 'closed');
  assert.match(read('Styles.html'), /html\[data-keyboard="open"\] \.tabs \{\s*display: none;/, 'the section bar makes room for the keyboard');
});

// ---------- Monitoring (a section of Manage household) ----------

const monitoringSummary = (over = {}) => ({
  ok: true,
  generated_at: '2026-01-13T12:10:00.000Z',
  environment: 'DEV',
  window: { from: '2026-01-12T13:00:00.000Z', to: '2026-01-13T13:00:00.000Z' },
  filter: { operation: '' },
  operations_available: ['getRotationSchedule', 'listVacations', 'markCleaned'],
  monitoring: { state: 'ready', code: '' },
  quality: { metrics: 'approximate', events: 'exact', events_capped: false, retention_days: 30, tracking_since: '2026-01-12T20:00:00.000Z', hours_expected: 17, hours_with_data: 14, hours_without_data: 3, unwritten_hours: 1, current_hour_partial: true, cache: 'available' },
  totals: { calls: 120, errors: 6, faults: 2, success_rate: 0.95, avg_ms: 180, max_ms: 2400 },
  operations: [
    { operation: 'listVacations', calls: 90, errors: 0, faults: 0, success_rate: 1, avg_ms: 90, max_ms: 400 },
    { operation: 'markCleaned', calls: 30, errors: 6, faults: 2, success_rate: 0.8, avg_ms: 420, max_ms: 2400 },
  ],
  members: [
    { roommate_id: 'id-Hari', name: 'Hari', calls: 80, active_hours: 5, last_seen: '2026-01-13T11:30:00.000Z' },
    { roommate_id: 'id-Gone', name: '', calls: 4, active_hours: 1, last_seen: null },
  ],
  events: [
    { logged_at: '2026-01-13T11:00:00.000Z', request_id: 'abcdef012345', severity: 'error', event: 'api', operation: 'markCleaned', outcome: 'error', error_code: 'WRITE_FAILED', member_id: 'id-Hari', member_name: 'Hari', service: 'sheets', detail: 'The save failed.' },
    { logged_at: '2026-01-13T10:00:00.000Z', request_id: '0123456789ab', severity: 'warn', event: 'api', operation: 'adminHealthCheck', outcome: 'error', error_code: 'FORBIDDEN', member_id: 'id-Jijo', member_name: 'Jijo', service: '', detail: '' },
  ],
  ...over,
});
const monitoringHealth = (over = {}) => ({
  ok: true,
  generated_at: '2026-01-13T12:10:00.000Z',
  environment: 'DEV',
  checks: [
    { id: 'environment', label: 'Environment', kind: 'configuration', status: 'ok', detail: 'This is DEV.', code: '', ms: 0 },
    { id: 'telegram_config', label: 'Telegram settings', kind: 'configuration', status: 'warn', detail: 'Missing or malformed: bot token.', code: '', ms: 0 },
    { id: 'sheets', label: 'Household Sheet', kind: 'service', status: 'ok', detail: '7 sheets are readable.', code: '', ms: 40 },
    { id: 'drive', label: 'Photo folder in Drive', kind: 'service', status: 'fail', detail: 'The check could not be completed.', code: 'PHOTO_NOT_CONFIGURED', ms: 90 },
    { id: 'telegram', label: 'Telegram bot', kind: 'service', status: 'skipped', detail: 'Telegram is not fully set up.', code: '', ms: 0 },
    { id: 'monitor_flush', label: 'Hourly counters', kind: 'monitoring', status: 'ok', detail: 'Nothing is waiting to be written.', code: '', ms: 1 },
  ],
  summary: { configuration: 'warn', service: 'fail', monitoring: 'ok' },
  overall: 'fail',
  ...over,
});

/** The admin section with Monitoring open and its first summary shown. */
function openMonitoring(summary = monitoringSummary()) {
  const page = openAdminPage();
  page.adminPanelClick('admin-section', { 'data-section': 'monitoring' });
  page.succeed(summary);
  return page;
}
const lastCall = (page) => [page.calls[page.calls.length - 1], page.callArguments[page.callArguments.length - 1][0]];

test('Monitoring is a section of Manage household: it asks for the last 24 hours and shows the figures, members and events', () => {
  const page = openAdminPage();
  assert.match(adminText(page), /Household Feedback Monitoring/, 'the switch is part of the household page');
  assert.equal(page.calls.includes('adminMonitoringSummary'), false, 'nothing is asked until it is opened');
  page.adminPanelClick('admin-section', { 'data-section': 'monitoring' });
  assert.deepEqual(lastCall(page), ['adminMonitoringSummary', { token: 'token-Hari', range: '24h' }]);
  assert.match(adminText(page), /Loading monitoring…/);
  page.succeed(monitoringSummary());
  const text = adminText(page);
  assert.match(text, /^Monitoring Household Feedback Monitoring 24 hours 7 days 30 days Filters Refresh/);
  assert.match(text, /Success rate 95% Errors 6 2 server faults API requests 120 Average latency 180 ms Slowest request 2\.4 s/, 'health first, then the quieter figures');
  assert.match(text, /Operation Requests Success Errors Average Slowest listVacations 90 100% 0 90 ms 400 ms markCleaned 30 80% 6 2 server 420 ms 2\.4 s/);
  assert.match(text, /Member Requests Active hours Last seen Hari 80 5 .* Former member 4 1 —/);
  assert.match(text, /Error markCleaned .* Code WRITE_FAILED · Hari · Service: sheets · Reference abcdef012345 The save failed\./);
  assert.match(text, /Warning adminHealthCheck .* Code FORBIDDEN · Jijo/);
  assert.match(page.panels.admin.innerHTML, /data-action="monitor-range" data-range="24h" aria-pressed="true"/);
  assert.match(page.panels.admin.innerHTML, /data-action="monitor-refresh"/);
  assert.match(page.panels.admin.innerHTML, /data-action="monitor-health"/);
  // Back to the household list without asking again.
  page.adminPanelClick('admin-section', { 'data-section': 'household' });
  assert.match(adminText(page), /^Household Add roommate/);
  const asked = page.calls.length;
  page.adminPanelClick('admin-section', { 'data-section': 'monitoring' });
  assert.equal(page.calls.length, asked, 'the figures stay until Refresh is pressed');
  assert.match(adminText(page), /API requests 120/);
});

test('Monitoring says what is approximate, partial or missing, and never shows an empty window as healthy', () => {
  const text = adminText(openMonitoring());
  assert.match(text, /About these figures/);
  assert.match(text, /Request figures are approximate: they come from hourly counters kept in the script cache\./);
  assert.match(text, /Recent events are exact/);
  assert.match(text, /Counting began 2026-01-12 20:00 UTC\. Earlier hours were never measured\./);
  assert.match(text, /3 of 17 hours since then have no data/);
  assert.match(text, /The current hour is still being counted\./);
  assert.match(text, /1 finished hour\(s\) are not written to the Sheet yet\. They are included here\./);

  const filtered = adminText(openMonitoring(monitoringSummary({ filter: { operation: 'markCleaned' }, quality: { ...monitoringSummary().quality, events_capped: true, cache: 'unavailable' } })));
  assert.match(filtered, /Some events were left out/);
  assert.match(filtered, /The script cache is unavailable/);
  assert.match(filtered, /Member activity counts every operation, not only markCleaned\./);

  const empty = adminText(openMonitoring(monitoringSummary({ totals: { calls: 0, errors: 0, faults: 0, success_rate: null, avg_ms: null, max_ms: null }, operations: [], members: [], events: [] })));
  assert.match(empty, /Success rate — Errors 0 .*API requests 0 Average latency — Slowest request —/);
  assert.match(empty, /No requests were counted in this window\./);
  assert.match(empty, /No member activity was counted/);
  assert.match(empty, /No errors, sign-in problems or admin actions were recorded/);

  const notSetUp = adminText(openMonitoring(monitoringSummary({ monitoring: { state: 'not_configured', code: '' }, operations: [], members: [], events: [], totals: { calls: 0, errors: 0, faults: 0, success_rate: null, avg_ms: null, max_ms: null } })));
  assert.match(notSetUp, /Monitoring isn’t set up yet, so there are no figures\. Add a monitoring Sheet \(MONITOR_SPREADSHEET_ID/);
  assert.doesNotMatch(notSetUp, /API requests/, 'no figures are drawn');
  const unavailable = adminText(openMonitoring(monitoringSummary({ monitoring: { state: 'unavailable', code: 'MONITOR_ENVIRONMENT_MISMATCH' } })));
  assert.match(unavailable, /The monitoring Sheet couldn’t be used \(MONITOR_ENVIRONMENT_MISMATCH\), so there are no figures\. Run the health checks/);
  assert.doesNotMatch(unavailable, /API requests/);
});

test('the filters send exactly what was chosen: a range, or dates, and an operation; Refresh asks again', () => {
  const page = openMonitoring();
  page.adminPanelClick('monitor-range', { 'data-range': '7d' });
  assert.deepEqual(lastCall(page), ['adminMonitoringSummary', { token: 'token-Hari', range: '7d' }]);
  page.succeed(monitoringSummary());
  assert.match(page.panels.admin.innerHTML, /data-range="7d" aria-pressed="true"/);
  assert.match(page.panels.admin.innerHTML, /data-range="24h" aria-pressed="false"/);

  page.adminPanelClick('monitor-range', { 'data-range': 'forever' });
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', range: '7d' }, 'an unknown range asks nothing');

  page.adminPanelChange('operation', 'markCleaned');
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', range: '7d', operation: 'markCleaned' });
  page.succeed(monitoringSummary({ filter: { operation: 'markCleaned' }, operations: [monitoringSummary().operations[1]] }));
  assert.match(page.panels.admin.innerHTML, /<option value="markCleaned" selected>markCleaned<\/option>/);
  assert.match(page.panels.admin.innerHTML, /<option value="listVacations">listVacations<\/option>/, 'the other operations are still offered');

  page.adminPanelChange('from', '2026-01-10');
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', from: '2026-01-10', operation: 'markCleaned' }, 'dates replace the preset range');
  page.succeed(monitoringSummary());
  assert.match(page.panels.admin.innerHTML, /id="monitor-from" data-filter="from" value="2026-01-10"/);
  assert.doesNotMatch(page.panels.admin.innerHTML, /aria-pressed="true"[^>]*>(24 hours|7 days|30 days)/, 'no preset is marked while dates are used');
  page.adminPanelChange('to', '2026-01-12');
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', from: '2026-01-10', to: '2026-01-12', operation: 'markCleaned' });
  page.succeed(monitoringSummary());

  page.adminPanelClick('monitor-range', { 'data-range': '30d' });
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', range: '30d', operation: 'markCleaned' }, 'choosing a range clears the dates');
  page.succeed(monitoringSummary());
  page.adminPanelChange('operation', '');
  assert.deepEqual(lastCall(page)[1], { token: 'token-Hari', range: '30d' });
  page.succeed(monitoringSummary());

  const before = page.calls.length;
  page.adminPanelClick('monitor-refresh');
  assert.equal(page.calls.length, before + 1);
  assert.deepEqual(lastCall(page), ['adminMonitoringSummary', { token: 'token-Hari', range: '30d' }]);
  assert.equal(page.calls.includes('adminHealthCheck'), false, 'a refresh never runs the health checks');
});

test('the date and operation filters sit behind a Filters button, after the range and before the figures, and stay available', () => {
  const page = openMonitoring();
  const html = () => page.panels.admin.innerHTML;
  assert.match(html(), /data-action="monitor-filters" id="monitor-filters-toggle" aria-expanded="false" aria-controls="monitor-more"><span>Filters<\/span>/);
  assert.match(html(), /<div class="monitor-fields" id="monitor-more" hidden>/, 'closed at first');
  assert.ok(html().indexOf('data-range="24h"') < html().indexOf('class="stat-grid"'), 'the range comes before the figures');
  assert.equal((html().match(/class="card stat"/g) || []).length, 2, 'Success rate and Errors are cards');
  assert.equal((html().match(/class="stat stat-quiet"/g) || []).length, 3, 'the other three figures are plain');
  assert.ok(html().indexOf('Success rate') < html().indexOf('API requests'), 'Success rate comes first');
  assert.match(html(), /<details class="card monitor-quality"><summary>About these figures<span class="monitor-count">\d+ notes<\/span><\/summary>/, 'the notes fold away, all of them still in the page');
  assert.doesNotMatch(html(), /<details class="card monitor-quality" open/, 'closed at first');
  assert.match(html(), /id="monitor-from"[\s\S]*id="monitor-to"[\s\S]*id="monitor-operation"/, 'the fields stay in the page');

  const asked = page.calls.length;
  page.adminPanelClick('monitor-filters');
  assert.match(html(), /id="monitor-filters-toggle" aria-expanded="true"/);
  assert.match(html(), /<div class="monitor-fields" id="monitor-more">/);
  assert.equal(page.calls.length, asked, 'opening the filters asks nothing');

  page.adminPanelChange('operation', 'markCleaned');
  page.succeed(monitoringSummary({ filter: { operation: 'markCleaned' } }));
  assert.match(html(), /aria-expanded="true"/, 'a new answer keeps the filters open');
  assert.match(html(), /<span>Filters \(1 on\)<\/span>/, 'the button counts what is on');
  page.adminPanelChange('from', '2026-01-10');
  page.succeed(monitoringSummary());
  assert.match(html(), /<span>Filters \(2 on\)<\/span>/);

  page.adminPanelClick('monitor-filters');
  assert.match(html(), /id="monitor-more" hidden>/);
  assert.match(adminText(page), /About these figures/, 'the data-quality notes are unchanged');
});

test('an older answer never replaces a newer one, and a bad date range keeps the figures on screen', () => {
  const page = openMonitoring();
  page.adminPanelClick('monitor-range', { 'data-range': '7d' });
  page.adminPanelClick('monitor-range', { 'data-range': '30d' });
  const calls = page.calls.length;
  page.succeedCall(calls - 2, monitoringSummary({ totals: { calls: 1, errors: 0, faults: 0, success_rate: 1, avg_ms: 1, max_ms: 1 } })); // the 7d answer arrives late
  assert.doesNotMatch(adminText(page), /API requests 1 /, 'the late answer is ignored');
  page.succeedCall(calls - 1, monitoringSummary({ totals: { calls: 7, errors: 0, faults: 0, success_rate: 1, avg_ms: 1, max_ms: 1 } }));
  assert.match(adminText(page), /API requests 7 /);

  page.adminPanelChange('from', '2026-01-12');
  page.adminPanelChange('to', '2026-01-01');
  page.succeed(failure('INVALID_REQUEST'));
  const text = adminText(page);
  assert.match(text, /Check the dates: the start can’t be after the end/);
  assert.match(text, /API requests 7 /, 'the last figures stay');
  assert.doesNotMatch(text, /Server detail/);
});

test('a failed load says so, shows the request reference of a server fault, and Try again asks again', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-section', { 'data-section': 'monitoring' });
  page.succeed({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Server detail that visitors must not see', request_id: 'abcdef012345' } });
  const text = adminText(page);
  assert.match(text, /Couldn’t load monitoring Monitoring couldn’t be loaded\. Try again in a moment\. Reference: abcdef012345\./);
  assert.doesNotMatch(text, /Server detail|INTERNAL_ERROR/);
  const before = page.calls.length;
  page.adminPanelClick('monitor-refresh');
  assert.equal(page.calls.length, before + 1);
  page.fail();
  assert.match(adminText(page), /Couldn’t load monitoring Check your connection and try again\./);
  page.adminPanelClick('monitor-refresh');
  page.succeed({ ok: true, monitoring: 'nonsense' });
  assert.match(adminText(page), /Couldn’t load monitoring Monitoring couldn’t be loaded/, 'an unexpected answer is an error, not figures');
});

test('Run health checks shows configuration, live services and the monitoring pipeline separately', () => {
  const page = openMonitoring();
  assert.match(adminText(page), /Health checks Checks settings, then makes one small read-only call to each service\. Nothing is sent or changed\. Run health checks/);
  page.adminPanelClick('monitor-health');
  assert.deepEqual(lastCall(page), ['adminHealthCheck', { token: 'token-Hari' }]);
  assert.match(adminText(page), /Running the checks…/);
  assert.match(page.panels.admin.innerHTML, /data-action="monitor-health"/);
  const before = page.calls.length;
  page.adminPanelClick('monitor-health');
  assert.equal(page.calls.length, before, 'a second press while running asks nothing');
  page.succeed(monitoringHealth());
  const text = adminText(page);
  assert.match(text, /Overall Failing/);
  assert.match(text, /Configuration Needs attention Settings only: nothing outside the app is contacted\. Environment OK This is DEV\. Telegram settings Needs attention Missing or malformed: bot token\./);
  assert.match(text, /Live services Failing One small read-only call to each service\. .* Household Sheet OK 7 sheets are readable\. Photo folder in Drive Failing The check could not be completed\. \(PHOTO_NOT_CONFIGURED\) Telegram bot Skipped/);
  assert.match(text, /Monitoring pipeline OK .* Hourly counters OK Nothing is waiting to be written\./);
  assert.match(adminText(page), /API requests 120/, 'the figures stay beside the checks');

  page.adminPanelClick('monitor-health');
  page.fail();
  assert.match(adminText(page), /Check your connection and try again\./);
  page.adminPanelClick('monitor-health');
  page.succeed({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'x', request_id: '0123456789ab' } });
  assert.match(adminText(page), /The health checks couldn’t be completed\. Try again in a moment\. Reference: 0123456789ab\./);
});

test('server text in Monitoring is escaped, and an admin who lost the role is sent back to the schedule', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const page = openMonitoring(monitoringSummary({
    operations_available: [hostile],
    operations: [{ operation: hostile, calls: 1, errors: 0, faults: 0, success_rate: 1, avg_ms: 1, max_ms: 1 }],
    members: [{ roommate_id: 'x', name: hostile, calls: 1, active_hours: 1, last_seen: null }],
    events: [{ logged_at: '2026-01-13T11:00:00.000Z', request_id: 'abcdef012345', severity: 'error', event: 'api', operation: hostile, outcome: 'error', error_code: hostile, member_id: '', member_name: hostile, service: hostile, detail: hostile }],
  }));
  assert.doesNotMatch(page.panels.admin.innerHTML, /<img/);
  assert.match(page.panels.admin.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);

  page.adminPanelClick('monitor-refresh');
  page.succeed(failure('FORBIDDEN'));
  assert.equal(page.panels.admin.hidden, true);
  assert.deepEqual(page.shown(), ['schedule']);
  const again = openMonitoring();
  again.adminPanelClick('monitor-health');
  again.succeed(failure('FORBIDDEN'));
  assert.equal(again.panels.admin.hidden, true);
});

test('server faults show their request reference where a person sees the error; refusals do not', () => {
  const fault = { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Server detail that visitors must not see', request_id: 'abcdef012345' } };
  const page = loadFrontend();
  page.succeed(fault);
  const text = textOf(page.app.innerHTML);
  assert.match(text, /Error code: INTERNAL_ERROR Reference: abcdef012345/);
  assert.doesNotMatch(text, /Server detail/);

  const refused = loadFrontend();
  refused.succeed(failure('INTERNAL_ERROR'));
  assert.doesNotMatch(textOf(refused.app.innerHTML), /Reference/, 'no reference, no line');
  const malformed = loadFrontend();
  malformed.succeed({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'x', request_id: '<b>not an id</b>' } });
  assert.doesNotMatch(malformed.app.innerHTML, /Reference|<b>/, 'only a 12-character hexadecimal reference is shown');

  for (const [answer, expected] of [[fault, /Something went wrong, so nothing was saved\. Try again\. Reference: abcdef012345\./], [failure('INTERNAL_ERROR'), /Try again\.$/]]) {
    const cleaning = withHari();
    cleaning.clickMark();
    cleaning.dialogClick('confirm-clean');
    cleaning.succeed(answer);
    cleaning.succeed(schedule());
    const notice = textOf(cleaning.app.innerHTML).match(/Something went wrong, so nothing was saved\. Try again\.( Reference: [0-9a-f]{12}\.)?/)[0];
    assert.match(notice, expected);
  }

  const admin = openAdminPage();
  admin.adminPanelClick('admin-provision', { 'data-roommate-id': 'id-Arun' });
  admin.adminInputs['admin-username'].value = 'arun';
  admin.adminDialogClick('admin-save-provision');
  admin.succeed(fault);
  assert.match(adminDialogText(admin), /Something went wrong, so nothing was changed\. Try again in a moment\. Reference: abcdef012345\./);
});

// ---------- password recovery (signed out) ----------

const authText = (page) => textOf(page.authScreen.innerHTML);

/** Signed out, on the recovery email screen. */
function openReset() {
  const page = loadFrontend({ as: null });
  page.authClick('forgot-password');
  return page;
}

test('Forgot password leads to the email screen; Back returns to sign-in; nothing is asked until an address is given', () => {
  const page = openReset();
  assert.match(authText(page), /^Reset your password Enter the email address your household registered for you\. We’ll send a 6-digit code to it\. Email Send code Back to sign in$/);
  assert.doesNotMatch(page.authScreen.innerHTML, /auth-logo/, 'the full logo is only on the sign-in card');
  assert.match(page.authScreen.innerHTML, /id="reset-email" type="email" autocomplete="email"/);
  assert.equal(page.authInputs['reset-email'].focused, 1);
  page.authInputs['reset-email'].value = 'not an address';
  page.authSubmit('reset-request');
  assert.match(authText(page), /Enter the email address registered for you in ChoreNest\./);
  assert.deepEqual(page.calls, []);
  page.authClick('reset-back');
  assert.match(authText(page), /^Welcome home/);
});

test('the full recovery: email, code, new password, then sign-in with a confirmation; only the needed fields are sent', () => {
  const page = openReset();
  page.authInputs['reset-email'].value = '  Sam@Example.com ';
  page.authSubmit('reset-request');
  assert.deepEqual(page.callArguments[0], [{ email: 'sam@example.com' }]);
  assert.match(authText(page), /Sending…/);
  page.authSubmit('reset-request');
  assert.equal(page.calls.length, 1, 'a second Enter while busy sends nothing');
  page.succeed({ ok: true, cooldown_seconds: 60, expires_minutes: 10 });
  assert.match(authText(page), /^Enter the code If sam@example\.com belongs to a ChoreNest account, a 6-digit code is on its way\. It works for 10 minutes\./);
  assert.match(page.authScreen.innerHTML, /id="reset-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6"/);

  page.authInputs['reset-code'].value = '12a';
  page.authSubmit('reset-code');
  assert.match(authText(page), /Enter the 6-digit code from the email\./);
  page.authInputs['reset-code'].value = '123 456';
  page.authSubmit('reset-code');
  assert.deepEqual(page.callArguments[1], [{ email: 'sam@example.com', code: '123456' }]);
  page.succeed({ ok: true });
  assert.match(authText(page), /^Choose a new password You’ll be signed out on every device/);

  page.authInputs['new-password'].value = 'short';
  page.authInputs['repeat-password'].value = 'short';
  page.authSubmit('reset-password');
  assert.match(authText(page), /needs at least 10 characters/);
  page.authInputs['new-password'].value = 'a long new sentence 42';
  page.authInputs['repeat-password'].value = 'a long new sentence 43';
  page.authSubmit('reset-password');
  assert.match(authText(page), /The two new passwords don’t match\./);
  page.authInputs['repeat-password'].value = 'a long new sentence 42';
  page.authSubmit('reset-password');
  assert.deepEqual(page.calls, ['requestPasswordReset', 'verifyPasswordReset', 'completePasswordReset']);
  assert.deepEqual(page.callArguments[2], [{ email: 'sam@example.com', code: '123456', new_password: 'a long new sentence 42' }]);
  page.succeed({ ok: true });
  assert.match(authText(page), /^Welcome home .*Your password was changed and you were signed out everywhere\. Sign in with the new password\./);
  assert.match(page.authScreen.innerHTML, /notice notice-success/);
  assert.equal(page.signedIn(), false);
  assert.doesNotMatch(JSON.stringify(page.storage || {}), /123456|sentence/, 'nothing of the flow is kept in the browser');
});

test('recovery errors are plain and fixed; a rejected code at the last step returns to the code screen', () => {
  const page = openReset();
  page.authInputs['reset-email'].value = 'sam@example.com';
  page.authSubmit('reset-request');
  page.succeed({ ok: false, error: { code: 'RESET_UNAVAILABLE', message: 'Server detail' } });
  assert.match(authText(page), /Password recovery isn’t available\. Ask an admin for a temporary password\./);
  page.authSubmit('reset-request');
  page.succeed({ ok: false, error: { code: 'RESET_RATE_LIMITED', message: 'Server detail' } });
  assert.match(authText(page), /Too many reset requests for this address\. Try again in an hour\./);
  page.authSubmit('reset-request');
  page.fail();
  assert.match(authText(page), /Couldn’t reach ChoreNest/);
  page.authSubmit('reset-request');
  page.succeed({ ok: true });
  page.authInputs['reset-code'].value = '654321';
  page.authSubmit('reset-code');
  page.succeed({ ok: false, error: { code: 'RESET_CODE_INVALID', message: 'Server detail' } });
  assert.match(authText(page), /That code isn’t right, or it has expired or been used\./);
  page.authSubmit('reset-code');
  page.succeed({ ok: true });
  page.authInputs['new-password'].value = 'a long new sentence 42';
  page.authInputs['repeat-password'].value = 'a long new sentence 42';
  page.authSubmit('reset-password');
  page.succeed({ ok: false, error: { code: 'RESET_CODE_INVALID', message: 'Server detail' } });
  assert.match(authText(page), /^Enter the code .*That code isn’t right/);
  page.authInputs['reset-code'].value = '111111';
  page.authSubmit('reset-code');
  page.succeed({ ok: true });
  page.authSubmit('reset-password');
  page.succeed({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Server detail', request_id: 'abcdef012345' } });
  assert.match(authText(page), /^Choose a new password .*Something went wrong\. Try again in a moment\. Reference: abcdef012345\./);
  assert.doesNotMatch(authText(page), /Server detail/);
});

test('Send a new code waits a minute between requests, then asks again for the same address', () => {
  const page = openReset();
  page.authInputs['reset-email'].value = 'sam@example.com';
  page.authSubmit('reset-request');
  page.succeed({ ok: true });
  page.authClick('reset-resend');
  assert.equal(page.calls.length, 1);
  assert.match(authText(page), /Wait a minute before asking for a new code\. The last one still works\./);
  page.advance(61 * 1000);
  page.authClick('reset-resend');
  assert.deepEqual(page.callArguments[1], [{ email: 'sam@example.com' }]);
  page.succeed({ ok: true });
  assert.match(authText(page), /a new code is on its way\. Only the newest code works\./);
});

// Feedback: the profile action, its form, and the list in Manage household

const feedbackItem = (id, extra = {}) => ({
  feedback_id: id, category: 'bug', message: 'The list is empty', page: 'plans', app_version: '1.1.0-dev', status: 'open',
  created_at: '2026-01-12T09:00:00.000Z', resolved_at: null, author: { roommate_id: 'id-Jijo', name: 'Jijo', avatar: null }, ...extra,
});
const feedbackText = (page) => textOf(page.feedbackDialog.innerHTML);

test('the feedback text limit on the page is the server limit it is checked against', () => {
  const server = loadProject({ properties: { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID }, spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID, { marker: 'DEV' })] });
  const limit = server.get('MESSAGE_MAX_CHARS');
  const pageConstant = (file, name) => vm.runInNewContext(scriptOf(file) + `;${name}`);
  assert.equal(pageConstant('FeedbackView.html', 'FEEDBACK_MAX_CHARS'), limit);
});

test('the feedback button shows only when signed in, opens the form for the current page, and shows what is sent with it', () => {
  const signedOut = loadFrontend({ as: null });
  assert.equal(signedOut.profileButton.hidden, true, 'not on the sign-in screen');

  const page = withHari();
  assert.equal(page.profileButton.hidden, false);
  page.openFeedback();
  assert.equal(page.profileDialog.open, false);
  assert.equal(page.feedbackDialog.open, true);
  const text = feedbackText(page);
  assert.match(text, /Send feedback What is it about\? Bug Performance Suggestion Other/);
  assert.match(text, /Sent with the page \(Schedule\) and the app version \(1\.1\.0-test\)\. Please don’t include passwords\./);
  assert.match(page.feedbackDialog.innerHTML, /data-category="bug" aria-pressed="true"/, 'Bug is the starting choice');
  assert.match(page.feedbackDialog.innerHTML, /id="feedback-text"[^>]*maxlength="1000"/);

  page.feedbackClick('feedback-close');
  assert.deepEqual([page.feedbackDialog.open, page.feedbackDialog.innerHTML], [false, '']);
  page.tabClick('history');
  page.openFeedback();
  assert.match(feedbackText(page), /the page \(History\)/, 'the page comes from where you are');
});

test('a report is sent with the chosen category, the text, the page and the version, and never a person', () => {
  const page = withHari();
  page.tabClick('plans');
  page.openFeedback();
  page.feedbackText.value = 'Swaps look odd';
  page.feedbackClick('feedback-category', { 'data-category': 'performance' });
  assert.match(page.feedbackDialog.innerHTML, /data-category="performance" aria-pressed="true"/);
  assert.match(page.feedbackDialog.innerHTML, /Swaps look odd/, 'the typed text survives a category change');
  page.feedbackClick('feedback-category', { 'data-category': 'nonsense' });
  assert.match(page.feedbackDialog.innerHTML, /data-category="performance" aria-pressed="true"/, 'an unknown category changes nothing');

  const before = page.calls.length;
  page.feedbackClick('feedback-send');
  page.feedbackClick('feedback-send');
  assert.deepEqual(page.calls.slice(before), ['submitFeedback'], 'a double tap sends once');
  assert.deepEqual(plain(page.callArguments.at(-1)), [{ token: 'token-Hari', category: 'performance', message: 'Swaps look odd', page: 'plans', app_version: '1.1.0-test' }]);
  assert.match(page.feedbackDialog.innerHTML, /Sending…/);
  page.feedbackEscape();
  assert.equal(page.feedbackDialog.open, true, 'Escape does not close the form while it is sending');

  page.succeed({ ok: true, duplicate: false });
  assert.match(feedbackText(page), /Thank you Your feedback was sent to the admins\. Close/);
  page.feedbackClick('feedback-close');
  assert.equal(page.feedbackDialog.open, false);
  page.openFeedback();
  assert.equal(page.feedbackText.value, 'Swaps look odd', 'the harness field is not reset by the page');
  assert.doesNotMatch(page.feedbackDialog.innerHTML, /Swaps look odd/, 'but a new form starts empty');
});

test('mistakes and refusals keep the text and say why; a lost answer says sending again is safe', () => {
  const page = withHari();
  page.openFeedback();
  page.feedbackText.value = '   ';
  page.feedbackClick('feedback-send');
  assert.match(feedbackText(page), /Write something first\./);
  page.feedbackText.value = 'x'.repeat(1001);
  const before = page.calls.length;
  page.feedbackClick('feedback-send');
  assert.match(feedbackText(page), /That is too long\. Keep it under 1000 characters\./);
  assert.equal(page.calls.length, before, 'nothing is asked of the server for these');

  page.feedbackText.value = 'It keeps failing';
  page.feedbackClick('feedback-send');
  page.succeed({ ok: false, error: { code: 'FEEDBACK_RATE_LIMITED', message: 'Server detail that visitors must not see' } });
  assert.match(feedbackText(page), /You’ve sent a lot of feedback just now/);
  assert.doesNotMatch(feedbackText(page), /Server detail/);
  assert.match(page.feedbackDialog.innerHTML, /It keeps failing/, 'the text is still there');
  assert.doesNotMatch(page.feedbackDialog.innerHTML, /feedback-send" disabled/, 'and it can be sent again');

  page.feedbackClick('feedback-send');
  page.fail();
  assert.match(feedbackText(page), /We couldn’t confirm that it was sent\. Your text is still here, and sending again is safe/);

  page.feedbackClick('feedback-send');
  page.succeed({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'x', request_id: 'abcdef012345' } });
  assert.match(feedbackText(page), /Something went wrong\. Your text is still here, so you can try again\. Reference: abcdef012345\./);

  page.feedbackClick('feedback-send');
  page.succeed({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } });
  assert.equal(page.signedIn(), false, 'a session that ended goes to sign-in');
  assert.deepEqual([page.feedbackDialog.open, page.profileButton.hidden], [false, true], 'and takes the form and the button with it');
});

test('feedback is a profile menu action for members and admins, with no floating button', () => {
  const css = read('Styles.html');
  for (const as of ['Jijo', 'Hari']) {
    const page = loadFrontend({ as });
    page.succeed(schedule());
    page.openProfile();
    assert.match(page.profileDialog.innerHTML, /data-action="open-feedback".*Send feedback/);
  }
  assert.doesNotMatch(read('Index.html'), /feedback-fab|feedback-button/);
  assert.match(blockAt(css, css.indexOf('  .feedback-categories .segment {')), /min-height: var\(--tap\);/);
  assert.match(blockAt(css, css.indexOf('  .feedback-filter .chip {')), /min-height: var\(--tap\);/);
});

test('Manage household has a Feedback section: it loads once, filters Open and Resolved, and changes a status from the server answer', () => {
  const page = openAdminPage();
  const before = page.calls.length;
  page.adminPanelClick('admin-section', { 'data-section': 'feedback' });
  assert.deepEqual(page.calls.slice(before), ['adminListFeedback']);
  assert.deepEqual(plain(page.callArguments.at(-1)), [{ token: 'token-Hari' }]);
  assert.match(adminText(page), /Feedback Household Feedback Monitoring Loading feedback…/);

  page.succeed({ ok: true, feedback: [feedbackItem('f1'), feedbackItem('f2', { category: 'other', message: 'Nice app', status: 'resolved', resolved_at: '2026-01-13T08:00:00.000Z' }), feedbackItem('f3', { message: '<img src=x onerror=alert(1)>' })] });
  let text = adminText(page);
  assert.match(text, /Open \(2\) Resolved \(1\)/);
  assert.match(text, /Jijo .* Bug Plans v1\.1\.0-dev The list is empty Mark resolved/);
  assert.doesNotMatch(text, /Nice app/, 'resolved reports are behind their own filter');
  assert.doesNotMatch(page.panels.admin.innerHTML, /<img/, 'the text is escaped');
  assert.match(page.panels.admin.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);

  page.adminPanelClick('feedback-filter', { 'data-filter': 'resolved' });
  text = adminText(page);
  assert.match(text, /Nice app Resolved .* Reopen/);
  assert.match(text, /Resolved .*13 Jan/);
  page.adminPanelClick('feedback-filter', { 'data-filter': 'open' });

  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'f1', 'data-status': 'resolved' });
  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'f3', 'data-status': 'resolved' });
  assert.deepEqual(page.calls.slice(-1), ['adminSetFeedbackStatus'], 'one change at a time');
  assert.deepEqual(plain(page.callArguments.at(-1)), [{ token: 'token-Hari', feedback_id: 'f1', status: 'resolved' }]);
  assert.match(adminText(page), /Saving…/);
  page.succeed({ ok: true, feedback: feedbackItem('f1', { status: 'resolved', resolved_at: '2026-01-14T10:00:00.000Z' }) });
  text = adminText(page);
  assert.match(text, /Marked as resolved\./);
  assert.match(text, /Open \(1\) Resolved \(2\)/);

  page.adminPanelClick('admin-section', { 'data-section': 'household' });
  page.adminPanelClick('admin-section', { 'data-section': 'feedback' });
  assert.deepEqual(page.calls.filter((name) => name === 'adminListFeedback'), ['adminListFeedback'], 'the list is not asked for again');
});

test('feedback list problems are explained, retried, and a report that is gone reloads the list', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-section', { 'data-section': 'feedback' });
  page.succeed({ ok: true, feedback: [{ feedback_id: 'x' }] });
  assert.match(adminText(page), /Couldn’t load the feedback Try again in a moment\./);
  page.adminPanelClick('feedback-retry');
  page.fail();
  assert.match(adminText(page), /Couldn’t load the feedback Check your connection and try again\./);
  page.adminPanelClick('feedback-retry');
  page.succeed({ ok: true, feedback: [] });
  assert.match(adminText(page), /Open \(0\) Resolved \(0\) Nothing open New feedback from the household shows up here\./);

  page.adminPanelClick('feedback-retry');
  page.succeed({ ok: true, feedback: [feedbackItem('f1')] });
  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'f1', 'data-status': 'resolved' });
  page.succeed({ ok: false, error: { code: 'FEEDBACK_NOT_FOUND', message: 'Server detail' } });
  assert.deepEqual(page.calls.slice(-1), ['adminListFeedback'], 'a vanished report reloads the list');
  page.succeed({ ok: true, feedback: [] });
  assert.match(adminText(page), /Open \(0\)/);

  page.adminPanelClick('feedback-retry');
  page.succeed({ ok: true, feedback: [feedbackItem('f1')] });
  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'f1', 'data-status': 'resolved' });
  page.fail();
  page.succeed({ ok: true, feedback: [feedbackItem('f1')] });
  assert.match(adminText(page), /We couldn’t confirm that change/);
  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'f1', 'data-status': 'closed' });
  page.adminPanelClick('feedback-status', { 'data-feedback-id': 'no-such', 'data-status': 'open' });
  assert.deepEqual(page.calls.slice(-1), ['adminListFeedback'], 'an unknown status or report asks nothing');
});

test('an admin who loses the role on the feedback list is sent back to the schedule', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-section', { 'data-section': 'feedback' });
  page.succeed({ ok: false, error: { code: 'FORBIDDEN', message: 'x' } });
  assert.deepEqual(page.shown(), ['schedule']);
});

// Session persistence

const signedInPage = (extra = {}) => {
  const page = loadFrontend({ as: null, ...extra });
  page.authInputs['sign-in-username'].value = 'jijo';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-kept', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo') });
  return page;
};

test('closing and reopening the app keeps the person signed in', () => {
  const first = signedInPage();
  assert.equal(JSON.parse(first.storage.get(SESSION_KEY)).token, 'token-kept');
  const reopened = loadFrontend({ as: null, storage: first.storage }); // the same storage, a new page
  assert.deepEqual(reopened.callArguments[0], [{ token: 'token-kept' }], 'the stored session is used straight away');
  assert.equal(reopened.authInputs['sign-in-username'].value, '', 'no sign-in form was needed');
});

test('with no storage at all the session lasts for this visit and nothing throws', () => {
  const page = signedInPage({ storageBlocked: true });
  assert.equal(page.calls[page.calls.length - 1], 'getRotationSchedule');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-kept' }]);
});

test('a stored session that ran out goes to sign-in without any request', () => {
  const storage = new Map([[SESSION_KEY, JSON.stringify({ token: 'old', expires_at: '2000-01-01T00:00:00.000Z' })]]);
  const page = loadFrontend({ as: null, storage });
  assert.deepEqual(page.calls, []);
  assert.equal(page.signedIn(), false);
});

test('leaving the app and coming back keeps the person signed in, whatever else is going on', () => {
  const page = loadFrontend({ as: 'Jijo' });
  page.succeed(schedule());
  const calls = page.calls.length;
  page.setHidden(true);
  page.setHidden(false);
  assert.equal(page.calls.length, calls, 'coming back asks nothing and changes nothing');
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-Jijo');
  assert.equal(page.authScreen.innerHTML, '');
  assert.equal(page.welcomeCard.hidden, true);
});

test('coming back to a reopened page with the welcome moved over from this browser keeps the session, even if that call is refused as busy', () => {
  const storage = new Map([[legacyWelcomeKey('Jijo'), 'dismissed']]);
  const page = firstVisit('Jijo', { storage });
  page.succeedCall(page.calls.indexOf('dismissWelcome'), { ok: false, error: { code: 'BUSY', message: 'x' } });
  page.setHidden(true);
  page.setHidden(false);
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-Jijo');
  assert.equal(page.authScreen.innerHTML, '');
});

test('a late refusal for an earlier session cannot end a newer one', () => {
  const page = loadFrontend({ as: 'Jijo' });
  const first = page.calls.length - 1; // the schedule request of the restored session
  page.profileClick('sign-out');
  page.authInputs['sign-in-username'].value = 'jijo';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-second', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo') });
  page.succeedCall(first, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } });
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-second');
});

test('DEV diagnostics say whether storage kept the session and what the server refused, and never show the token', () => {
  const stored = loadFrontend({ as: 'Jijo' });
  stored.succeed({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'x', reason: 'inactive' } });
  let panel = textOf(stored.authScreen.innerHTML);
  assert.match(panel, /Diagnostics \(DEV only\)/);
  assert.match(panel, /localStorage works/);
  assert.match(panel, /Frame origin unknown Parent origin unknown/, 'the fake page has no location; the real one shows its origins');
  assert.match(panel, /Stored session at start found/);
  assert.match(panel, /Last server refusal UNAUTHENTICATED \(inactive\)/);
  assert.doesNotMatch(stored.authScreen.innerHTML, /token-Jijo/);
  // A later load with the same storage: the earlier visit and the refusal survived, so the storage itself is working.
  const again = loadFrontend({ as: null, storage: stored.storage });
  panel = textOf(again.authScreen.innerHTML);
  assert.match(panel, /Stored session at start none stored/);
  assert.match(panel, /Earlier visit kept \d+ min ago, signed out/);
  assert.match(panel, /Last server refusal UNAUTHENTICATED \(inactive\)/);
  // Nothing but facts about the device is ever stored.
  assert.deepEqual(Object.keys(JSON.parse(again.storage.get('chorenest-diag'))).sort(), ['at', 'rejected', 'signed_in']);
  assert.doesNotMatch(again.storage.get('chorenest-diag'), /token|password|Jijo/);
});

test('DEV diagnostics report blocked storage, and a visit away is remembered', () => {
  const blocked = loadFrontend({ as: null, storageBlocked: true });
  assert.match(textOf(blocked.authScreen.innerHTML), /localStorage blocked/);
  const page = loadFrontend({ as: 'Jijo' });
  page.setHidden(true);
  assert.equal(JSON.parse(page.storage.get('chorenest-diag')).signed_in, true);
});

test('PROD shows no diagnostics and stores nothing for them', () => {
  const prod = loadFrontend({ as: null, environment: 'PROD' });
  assert.doesNotMatch(prod.authScreen.innerHTML, /Diagnostics/);
  assert.equal(prod.storage.has('chorenest-diag'), false);
});

test('a network failure never ends a stored session', () => {
  const page = loadFrontend({ as: 'Jijo' });
  page.fail();
  assert.equal(JSON.parse(page.storage.get(SESSION_KEY)).token, 'token-Jijo');
});

// Help & Guide and the welcome card

const legacyWelcomeKey = (name, environment = 'DEV') => `chorenest-welcome:${environment}:id-${name}`;
const firstVisit = (as = 'Jijo', extra = {}) => {
  const page = loadFrontend({ as, welcome: true, ...extra });
  page.succeed(schedule());
  return page;
};
const dismissals = (page) => page.calls.filter((name) => name === 'dismissWelcome').length;

test('the welcome card waits for the password change, names the features and where Help & Guide is', () => {
  const page = loadFrontend({ as: null });
  page.authInputs['sign-in-username'].value = 'jijo';
  page.authInputs['sign-in-password'].value = 'TempPassw0rdXyzK';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-temp', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo', { must_change_password: true, welcome_dismissed: false }) });
  assert.equal(page.welcomeCard.hidden, true, 'not while the password still has to change');
  page.authInputs['current-password'].value = 'TempPassw0rdXyzK';
  page.authInputs['new-password'].value = 'our cosy flat 2026';
  page.authInputs['repeat-password'].value = 'our cosy flat 2026';
  page.authSubmit('change-password');
  page.succeed({ ok: true, session: { token: 'token-new', expires_at: FAR_FUTURE }, viewer: viewerOf('Jijo', { welcome_dismissed: false }) });
  assert.equal(page.welcomeCard.hidden, false);
  const text = textOf(page.welcomeCard.innerHTML);
  assert.match(text, /^Welcome to ChoreNest, Jijo\./);
  for (const word of ['Schedule', 'Mark as cleaned', 'Plans', 'History', 'feedback', 'Help & Guide']) assert.ok(text.includes(word), word);
  assert.deepEqual(page.welcomeCard.innerHTML.match(/data-action="[^"]+"/g), ['data-action="welcome-help"', 'data-action="dismiss-welcome"']);
});

test('the welcome card shows only while the server says it was not dismissed', () => {
  assert.equal(firstVisit('Jijo').welcomeCard.hidden, false, 'a first visit');
  const done = loadFrontend({ as: 'Jijo' });
  done.succeed(schedule());
  assert.equal(done.welcomeCard.hidden, true, 'dismissed on the server, whatever this device remembers');
  // An answer without the field (or an older server) never shows the card.
  const unknown = loadFrontend({ as: 'Jijo' });
  const { welcome_dismissed, ...bare } = viewerOf('Jijo');
  unknown.succeed({ ...schedule(), viewer: bare });
  assert.equal(unknown.welcomeCard.hidden, true);
  assert.equal(dismissals(done) + dismissals(unknown), 0);
});

test('Got it saves the dismissal on the server once and the card does not come back in this visit', () => {
  const page = firstVisit('Jijo');
  page.welcomeClick('dismiss-welcome');
  assert.equal(page.welcomeCard.hidden, true);
  assert.equal(page.welcomeCard.innerHTML, '');
  assert.equal(dismissals(page), 1);
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Jijo' }]);
  // A schedule answer that was already on its way still says "not dismissed": the card stays gone.
  page.succeedCall(0, schedule());
  assert.equal(page.welcomeCard.hidden, true);
  assert.equal(dismissals(page), 1);
});

test('after a dismissal, a later visit on any device (no local trace) shows no card', () => {
  const other = loadFrontend({ as: 'Jijo' }); // the server now reports welcome_dismissed: true
  other.succeed(schedule());
  assert.equal(other.welcomeCard.hidden, true);
  assert.deepEqual([...other.storage.keys()].filter((key) => key.startsWith('chorenest-welcome')), []);
});

test('a member who dismissed the card here before it moved to the server is moved over, and sees no card', () => {
  const storage = new Map([[legacyWelcomeKey('Jijo'), 'dismissed']]);
  const page = firstVisit('Jijo', { storage });
  assert.equal(page.welcomeCard.hidden, true);
  assert.equal(dismissals(page), 1);
  page.succeedCall(page.calls.indexOf('dismissWelcome'), { ok: true });
  assert.equal(page.storage.has(legacyWelcomeKey('Jijo')), false, 'the old local flag is dropped once the server has it');
  const another = firstVisit('Arun', { storage });
  assert.equal(another.welcomeCard.hidden, false, 'another member on the same device still sees it');
});

test('a failed dismissal changes nothing on screen and an ended session goes to sign-in', () => {
  const page = firstVisit('Jijo');
  page.welcomeClick('dismiss-welcome');
  page.fail();
  assert.equal(page.welcomeCard.hidden, true);
  const ended = firstVisit('Jijo');
  ended.welcomeClick('dismiss-welcome');
  ended.succeed({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } });
  assert.equal(ended.storage.has(SESSION_KEY), false);
});

test('the welcome card is not on the sign-in screen and goes on sign-out', () => {
  assert.equal(loadFrontend({ as: null }).welcomeCard.hidden, true, 'nothing before sign-in');
  const out = firstVisit('Arun');
  out.profileClick('sign-out');
  assert.equal(out.welcomeCard.hidden, true);
});

test('Open Help & Guide from the welcome card dismisses it and opens the guide', () => {
  const page = firstVisit('Jijo');
  page.welcomeClick('welcome-help');
  assert.equal(page.welcomeCard.hidden, true);
  assert.equal(dismissals(page), 1);
  assert.equal(page.helpDialog.open, true);
});

test('Help & Guide opens from the profile menu, folds eight topics and closes', () => {
  const page = withHari();
  page.openProfile();
  assert.match(page.profileDialog.innerHTML, /data-action="open-help"[^>]*>.*Help &amp; Guide/);
  page.profileClick('open-help');
  assert.equal(page.profileDialog.open, false, 'the menu steps aside');
  assert.equal(page.helpDialog.open, true);
  const html = page.helpDialog.innerHTML;
  assert.deepEqual([...html.matchAll(/<summary>([^<]+)<\/summary>/g)].map((m) => m[1]), ['Schedule', 'Cleaning', 'Plans', 'History', 'Leaderboard', 'Rent', 'Profile', 'Feedback']);
  assert.equal((html.match(/<details/g) || []).length, 8);
  assert.equal(/<details[^>]* open/.test(html), false, 'every topic starts folded');
  assert.match(textOf(html), /^Help & Guide /);
  for (const phrase of ['15 points', '10', 'end of Sunday', 'Download CSV', 'Request a swap', 'Plan a vacation', '1,000 characters', 'Light, Dark or System']) assert.ok(textOf(html).includes(phrase), phrase);
  assert.doesNotMatch(html, /[—–]/, 'no dashes in the copy');
  assert.doesNotMatch(html, /<script|on\w+=/i);
  page.helpClick('help-close');
  assert.equal(page.helpDialog.open, false);
});

test('the numbers in Help & Guide are still in the business rules', () => {
  const rules = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'docs', 'BUSINESS_RULES.md'), 'utf8');
  for (const rule of [/15 on time, 10 late/, /Sunday 23:59:59 is on time/, /1 to 1,000 characters/, /5 reports per 10 minutes/, /last 14 days, with 30, 90 and all-time/, /ends after 60 days without activity, and in any case six months after sign-in/]) assert.match(rules, rule);
});

// Rent: loaded on the first visit, then updated from each answer; amounts are whole cents; the collecting admin gets a read-only household overview

const NOW_MONTH = (page) => page.view('currentRentMonth(Date.now())');
const rentPayment = (n, extra = {}) => ({
  payment_id: `pay-${n}`, month: '2026-01', amount_cents: 45000, comment: '', status: 'reported', created_at: '2026-01-05T09:00:00.000Z',
  acknowledged_at: null, cancelled_at: null, is_yours: true, can_cancel: true, payer: { roommate_id: 'id-Hari', name: 'Hari', avatar: null }, ...extra,
});
const rentList = (payments, isCollector = false) => ({ ok: true, is_collector: isCollector, payments });
const rentText = (page) => textOf(page.panels.rent.innerHTML);
const openRent = (page = withHari(), payments = [], isCollector = false) => {
  page.tabClick('rent');
  page.succeed(rentList(payments, isCollector));
  page.rentClick('rent-details'); // the payments and the status card sit under "Payments and status"
  return page;
};
/** Rent with the "Report my rent" dialog open, where the amount and comment are typed. */
const openRentForm = (...args) => {
  const page = openRent(...args);
  page.rentClick('rent-report');
  return page;
};
const rentCalls = (page) => page.calls.filter((name) => /RentPayment/.test(name));

test('rent amounts are formatted and parsed as whole euro cents', () => {
  const page = withHari();
  const format = (cents) => page.view(`formatEuro(${cents})`);
  assert.equal(format(1), '€0.01');
  assert.equal(format(45050), '€450.50');
  assert.equal(format(100000), '€1,000.00');
  assert.equal(format(1000000), '€10,000.00');
  assert.equal(format(123456789), '€1,234,567.89');
  const parse = (text) => page.view(`parseEuroInput(${JSON.stringify(text)})`);
  assert.equal(parse('450'), 45000);
  assert.equal(parse('450.5'), 45050);
  assert.equal(parse('450,50'), 45050);
  assert.equal(parse(' € 450.05 '), 45005);
  assert.equal(parse('0.07'), 7);
  assert.equal(parse('10000'), 1000000);
  assert.equal(parse('19.99'), 1999, 'no floating-point drift');
  for (const bad of ['', '0', '0.00', '10000.01', '10001', '-5', '1e3', '12.345', '1,234.00', 'abc', '450.', '.5', '450 EUR']) assert.equal(parse(bad), null, bad);
  assert.equal(page.view('shiftRentMonth("2026-01", -1)'), '2025-12');
  assert.equal(page.view('shiftRentMonth("2026-12", 1)'), '2027-01');
  assert.equal(page.view('rentMonthLabel("2026-03")'), 'March 2026');
});

test('Rent is fetched once on the first visit and never polled', () => {
  const page = withHari();
  page.succeed(vacationList());
  assert.equal(rentCalls(page).length, 0, 'nothing is loaded until the tab is opened');
  const timers = page.timers.length;
  page.tabClick('rent');
  assert.equal(page.calls[page.calls.length - 1], 'listRentPayments');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari' }], 'only the session token: no roommate id, no month');
  assert.match(rentText(page), /Loading rent…/);
  page.succeed(rentList([]));
  assert.equal(page.panels.rent.hidden, false);
  page.rentClick('rent-month-prev');
  page.rentClick('rent-month-next');
  page.tabClick('plans');
  page.tabClick('rent');
  assert.equal(rentCalls(page).length, 1, 'switching months and tabs makes no request');
  assert.equal(page.timers.length, timers, 'no timer was started');
  page.view('Date.now = (real => () => real() + 6 * 60 * 1000)(Date.now)');
  page.tabClick('plans');
  page.tabClick('rent');
  assert.equal(rentCalls(page).length, 2, 'a stale list is refreshed when the tab is opened again');
});

test('Rent shows an error with a retry, and a malformed answer is not trusted', () => {
  const page = withHari();
  page.tabClick('rent');
  page.fail();
  assert.match(rentText(page), /Couldn’t load rent Check your connection and try again/);
  page.rentClick('retry-rent');
  page.succeed({ ok: true, is_collector: false, payments: [{ payment_id: 'x' }] });
  assert.match(rentText(page), /Couldn’t load rent Try again in a moment/);
  page.rentClick('retry-rent');
  page.succeed(rentList([]));
  page.rentClick('rent-details');
  assert.match(rentText(page), /Nothing sent yet/);
  assert.doesNotMatch(page.panels.rent.innerHTML, /Household/, 'a member has no household overview');
});

test('the Rent total counts your own reported and earlier acknowledged payments for the chosen month, not cancelled ones', () => {
  const month = '2026-01';
  const page = withHari();
  page.tabClick('rent');
  page.view(`rent.month = '${month}'`);
  page.succeed(rentList([
    rentPayment(1, { amount_cents: 45000 }),
    rentPayment(2, { amount_cents: 12050, status: 'acknowledged', acknowledged_at: '2026-01-06T09:00:00.000Z', can_cancel: false }),
    rentPayment(3, { amount_cents: 999, status: 'cancelled', cancelled_at: '2026-01-06T10:00:00.000Z', can_cancel: false }),
    rentPayment(4, { month: '2026-02', amount_cents: 77700 }),
    rentPayment(5, { amount_cents: 31000, is_yours: false, payer: { roommate_id: 'id-Sam', name: 'Sam', avatar: null } }),
  ]));
  page.rentClick('rent-details');
  const text = rentText(page);
  assert.match(text, /Reported for January 2026 €570\.50 2 payments/);
  assert.doesNotMatch(text, /Pending|waiting|Acknowledge /, 'nothing waits for approval');
  assert.match(text, /Reported/);
  assert.match(text, /Acknowledged/, 'an acknowledged payment from before keeps its label');
  assert.match(text, /Cancelled/, 'a cancelled payment stays in the history');
  assert.doesNotMatch(text, /€310\.00|Sam|€777\.00/, 'someone else’s payment and another month do not appear');
  assert.equal((page.panels.rent.innerHTML.match(/data-action="rent-cancel"/g) || []).length, 1, 'only what the server allows can be cancelled');
});

test('a rent payment is validated, sent once with whole cents, and clears the draft', () => {
  const page = openRentForm();
  const month = NOW_MONTH(page);
  page.rentType('rent-amount', '12.345');
  page.rentSubmit();
  assert.equal(rentCalls(page).length, 1, 'an invalid amount is never sent');
  assert.match(page.rentDialog.innerHTML, /class="form-error" role="alert">Enter an amount from 0\.01 to 10,000\.00 euros/);
  assert.match(page.rentDialog.innerHTML, /value="12\.345"/, 'the draft is kept');
  page.rentType('rent-amount', '450,50');
  page.rentType('rent-comment', 'January <b>rent</b>');
  page.rentSubmit();
  page.rentSubmit();
  assert.equal(rentCalls(page).length, 2, 'a second submit while sending is ignored');
  const sent = page.callArguments[page.calls.length - 1][0];
  assert.match(sent.submission_id, /^[0-9a-f]{32}$/, 'one random key per payment');
  assert.deepEqual(sent, { token: 'token-Hari', submission_id: sent.submission_id, month, amount_cents: 45050, comment: 'January <b>rent</b>' });
  assert.match(page.rentDialog.innerHTML, /Sending…/);
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* disabled/);
  page.succeed({ ok: true, duplicate: false, payment: rentPayment(9, { month, amount_cents: 45050, comment: 'January <b>rent</b>' }) });
  const html = page.panels.rent.innerHTML;
  assert.match(textOf(html), /Payment reported\. You can cancel it for 24 hours\./);
  assert.equal(page.rentDialog.open, false, 'the dialog closes once the payment is stored');
  assert.equal(page.view('rent.amount'), '', 'the draft is cleared');
  assert.match(textOf(html), /Reported for \w+ \d{4} €450\.50 1 payment/);
  assert.equal(page.storage.has(PENDING_KEY), false, 'a payment stored under the key ends it');
  assert.doesNotMatch(html, /<b>rent<\/b>/, 'the comment is escaped');
  assert.match(html, /January &lt;b&gt;rent&lt;\/b&gt;/);
  assert.equal(rentCalls(page).length, 2, 'the list is updated from the answer, with no refetch');
});

test('a failed rent payment keeps what was typed, an unconfirmed one says to check the list, and no refusal ends the key', () => {
  const page = openRentForm();
  page.rentType('rent-amount', '450');
  page.rentType('rent-comment', 'January');
  page.rentSubmit();
  page.succeed({ ok: false, error: { code: 'RENT_RATE_LIMITED', reference: 'ref-1' } });
  assert.match(page.rentDialog.innerHTML, /You’ve sent a lot of payments just now/);
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* value="450"/);
  assert.match(page.rentDialog.innerHTML, /id="rent-comment"[^>]* value="January"/);
  page.rentSubmit();
  page.fail();
  assert.match(textOf(page.rentDialog.innerHTML), /We couldn’t confirm that\. Check the list before trying again\./);
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* value="450"/);
  page.rentSubmit();
  page.succeed({ ok: false, error: { code: 'RENT_RECENTLY_CANCELLED' } });
  assert.match(textOf(page.rentDialog.innerHTML), /You cancelled that payment a moment ago\. Wait a minute, then press Send/);
  assert.equal(page.view('rent.payments.length'), 0, 'a refused duplicate adds nothing to the list');
  page.rentSubmit();
  page.succeed({ ok: false, error: { code: 'WRITE_FAILED' } });
  assert.match(textOf(page.rentDialog.innerHTML), /couldn’t confirm that was saved\. Check the list/);
  page.rentSubmit();
  page.succeed({ ok: false, error: { code: 'SOMETHING_NEW' } });
  assert.match(textOf(page.rentDialog.innerHTML), /Something went wrong\. Nothing was changed/);
  const keys = page.calls.map((name, i) => (name === 'submitRentPayment' ? page.callArguments[i][0].submission_id : null)).filter(Boolean);
  assert.deepEqual([keys.length, new Set(keys).size], [5, 1], 'every attempt went out under the one open key');
  assert.equal(page.storage.get(PENDING_KEY), keys[0]);
});

const PENDING_KEY = 'chorenest-rent-submission:DEV:id-Hari';
const lastArgs = (page) => page.callArguments[page.calls.length - 1][0];
const sendRentDraft = (page, amount, comment) => {
  page.rentType('rent-amount', amount);
  if (comment !== undefined) page.rentType('rent-comment', comment);
  page.rentSubmit();
};

test('an unconfirmed payment keeps its key, stored without amount or comment, and a retry of the same draft reuses it', () => {
  const page = openRentForm();
  sendRentDraft(page, '450', 'January');
  const key = lastArgs(page).submission_id;
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(page.storage.get(PENDING_KEY), key, 'only the key is kept on the device: no amount, comment or token');
  page.fail();
  assert.equal(page.calls[page.calls.length - 1], 'listRentPayments');
  assert.deepEqual(lastArgs(page), { token: 'token-Hari', submission_id: key }, 'the reload asks the server about that attempt');
  page.succeed(rentList([])); // an answer that says nothing about the attempt settles nothing
  assert.equal(page.storage.get(PENDING_KEY), key);
  page.rentSubmit();
  assert.equal(page.calls[page.calls.length - 1], 'submitRentPayment');
  assert.equal(lastArgs(page).submission_id, key, 'a delayed retry of the same payment carries the same key');
  page.succeed({ ok: false, error: { code: 'WRITE_FAILED' } });
  page.succeed(rentList([]));
  page.rentSubmit();
  assert.equal(lastArgs(page).submission_id, key, 'still the same key after a second unconfirmed save');
  page.succeed({ ok: true, duplicate: true, payment: rentPayment(1, { month: NOW_MONTH(page), comment: 'January' }) });
  assert.match(rentText(page), /That payment was already sent a moment ago\./);
  assert.equal(page.storage.get(PENDING_KEY), key, 'a duplicate may be another payment from the last minute, so the key stays');
  assert.deepEqual([page.calls[page.calls.length - 1], lastArgs(page).submission_id], ['listRentPayments', key]);
  page.succeed({ ...rentList([rentPayment(1, { month: NOW_MONTH(page), comment: 'January' })]), submission: { found: true, payment_id: 'pay-1' } });
  assert.equal(page.storage.has(PENDING_KEY), false, 'the server says a payment under the key is stored: it ends');
  assert.match(rentText(page), /That payment was already sent a moment ago\./, 'and the notice stays as it was');
});

test('a changed draft goes out under the unconfirmed key, so the server stores at most one of the two', () => {
  const page = openRentForm();
  const month = NOW_MONTH(page);
  sendRentDraft(page, '450');
  const key = lastArgs(page).submission_id;
  page.fail();
  page.succeed(rentList([])); // the reload itself could not settle it
  sendRentDraft(page, '120');
  assert.deepEqual([page.calls[page.calls.length - 1], lastArgs(page).submission_id, lastArgs(page).amount_cents], ['submitRentPayment', key, 12000], 'the key is not dropped because the draft changed');
  page.succeed({ ok: false, error: { code: 'RENT_SUBMISSION_USED' } }); // the 450 had been stored after all
  assert.match(textOf(page.rentDialog.innerHTML), /Your earlier payment was saved, so this one wasn’t sent\./);
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* value="120"/, 'the new draft is kept');
  assert.deepEqual([page.calls[page.calls.length - 1], lastArgs(page).submission_id], ['listRentPayments', key], 'the list is reloaded to show it');
  page.succeed({ ...rentList([rentPayment(7, { month })]), submission: { found: true, payment_id: 'pay-7' } });
  assert.equal(page.storage.has(PENDING_KEY), false);
  assert.match(textOf(page.rentDialog.innerHTML), /Your earlier payment was saved, so this one wasn’t sent\./, 'the explanation stays');
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* value="120"/, 'a different draft stays for the payer to decide');
  page.rentSubmit();
  assert.equal(page.calls[page.calls.length - 1], 'submitRentPayment');
  assert.notEqual(lastArgs(page).submission_id, key, 'only now does a separate payment get its own key');
  assert.equal(lastArgs(page).amount_cents, 12000);
});

test('"not found" keeps the key: the request may still arrive, so the next send reuses it and no new key is made', () => {
  const page = openRentForm();
  sendRentDraft(page, '450');
  const key = lastArgs(page).submission_id;
  page.fail();
  page.succeed({ ...rentList([]), submission: { found: false } });
  assert.match(rentText(page), /Your last payment wasn’t saved\. You can send it again\./);
  assert.doesNotMatch(rentText(page), /couldn’t confirm/, 'the uncertain message is replaced by the answer');
  assert.equal(page.storage.get(PENDING_KEY), key);
  page.rentSubmit();
  assert.deepEqual([lastArgs(page).submission_id, lastArgs(page).amount_cents], [key, 45000]);
  page.fail();
  page.succeed({ ...rentList([]), submission: { found: false } });
  sendRentDraft(page, '99');
  assert.equal(lastArgs(page).submission_id, key, 'still the same key, whatever the draft');
  page.succeed({ ok: true, duplicate: false, payment: rentPayment(5, { month: NOW_MONTH(page), amount_cents: 9900 }) });
  assert.equal(page.storage.has(PENDING_KEY), false, 'a payment stored under it ends the key');
  page.rentClick('rent-report');
  page.rentType('rent-amount', '10');
  page.rentSubmit();
  assert.notEqual(lastArgs(page).submission_id, key, 'and the next payment gets its own');
});

test('after a browser reload the unconfirmed key is asked about and reused, and ends once its payment is found', () => {
  const first = openRentForm();
  sendRentDraft(first, '450', 'January');
  const key = lastArgs(first).submission_id; // the page goes away before any answer
  const page = loadFrontend({ storage: first.storage, as: 'Hari' });
  page.succeed(schedule());
  page.tabClick('rent');
  assert.deepEqual(lastArgs(page), { token: 'token-Hari', submission_id: key }, 'the first list request carries the old key');
  page.succeed(rentList([])); // no verdict (for example an older server): the attempt stays open
  page.rentClick('rent-report');
  sendRentDraft(page, '450', 'January');
  assert.deepEqual([page.calls[page.calls.length - 1], lastArgs(page).submission_id], ['submitRentPayment', key], 'sent under the old key');
  page.succeed({ ok: true, duplicate: true, payment: rentPayment(3, { month: NOW_MONTH(page), comment: 'January' }) });
  assert.equal(page.storage.get(PENDING_KEY), key);
  page.succeed({ ...rentList([rentPayment(3, { month: NOW_MONTH(page), comment: 'January' })]), submission: { found: true, payment_id: 'pay-3' } });
  assert.match(rentText(page), /already sent a moment ago/, 'the answer to the send stays on screen');
  assert.equal(page.storage.has(PENDING_KEY), false, 'and the key ends once the server finds its payment');
});

test('an unconfirmed attempt survives sign-out and is settled at the next sign-in of the same member only', () => {
  const page = openRentForm();
  sendRentDraft(page, '450');
  const key = lastArgs(page).submission_id;
  page.openProfile();
  page.profileClick('sign-out');
  assert.equal(page.storage.has(SESSION_KEY), false);
  assert.equal(page.storage.get(PENDING_KEY), key, 'signing out keeps the key, and only the key');
  const other = loadFrontend({ storage: page.storage, as: 'Jijo' });
  other.succeed(schedule());
  other.tabClick('rent');
  assert.deepEqual(other.callArguments[other.calls.length - 1], [{ token: 'token-Jijo' }], 'another member never sees or sends it');
  page.authInputs['sign-in-username'].value = 'hari';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-again', expires_at: FAR_FUTURE }, viewer: viewerOf('Hari') });
  page.succeed(schedule());
  page.tabClick('rent');
  assert.deepEqual(lastArgs(page), { token: 'token-again', submission_id: key });
  page.succeed({ ...rentList([]), submission: { found: false } });
  assert.equal(page.storage.get(PENDING_KEY), key, 'not found is not an end: the key waits for the next send');
  assert.match(rentText(page), /Your last payment wasn’t saved/);
});

test('a settled attempt that was cancelled since is reported as saved; resending meets the server’s cancelled rule and keeps the key', () => {
  const page = openRentForm();
  const month = NOW_MONTH(page);
  sendRentDraft(page, '450');
  page.fail();
  page.succeed({ ...rentList([rentPayment(4, { month, status: 'cancelled', cancelled_at: '2026-01-06T10:00:00.000Z', can_cancel: false })]), submission: { found: true, payment_id: 'pay-4' } });
  assert.match(rentText(page), /Your last payment was saved.*Cancelled/);
  assert.equal(page.view('rent.amount'), '', 'the draft that was that payment is cleared');
  page.rentType('rent-amount', '450');
  page.rentSubmit();
  const key = lastArgs(page).submission_id;
  page.succeed({ ok: false, error: { code: 'RENT_RECENTLY_CANCELLED' } });
  assert.match(textOf(page.rentDialog.innerHTML), /You cancelled that payment a moment ago/);
  assert.deepEqual([page.calls[page.calls.length - 1], lastArgs(page).submission_id], ['listRentPayments', key]);
  page.succeed({ ...rentList([rentPayment(4, { month, status: 'cancelled', cancelled_at: '2026-01-06T10:00:00.000Z', can_cancel: false })]), submission: { found: false } });
  assert.equal(page.storage.get(PENDING_KEY), key, 'that key stored nothing, so the next send reuses it');
  assert.match(textOf(page.rentDialog.innerHTML), /You cancelled that payment a moment ago/, 'the refusal stays on screen');
  assert.match(page.rentDialog.innerHTML, /id="rent-amount"[^>]* value="450"/);
});

test('without browser storage an unconfirmed attempt is still kept for this visit', () => {
  const page = loadFrontend({ storageBlocked: true, as: null });
  page.authInputs['sign-in-username'].value = 'hari';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-Hari', expires_at: FAR_FUTURE }, viewer: viewerOf('Hari') });
  page.succeed(schedule());
  openRentForm(page);
  sendRentDraft(page, '450');
  const key = lastArgs(page).submission_id;
  page.fail();
  assert.deepEqual(lastArgs(page), { token: 'token-Hari', submission_id: key });
  page.succeed(rentList([]));
  page.rentSubmit();
  assert.equal(lastArgs(page).submission_id, key);
  assert.equal(page.storage.size, 0);
});

test('a duplicate answer shows a notice instead of a second payment', () => {
  const page = openRentForm();
  const month = NOW_MONTH(page);
  page.rentType('rent-amount', '450');
  page.rentSubmit();
  page.succeed({ ok: true, duplicate: true, payment: rentPayment(1, { month }) });
  assert.match(rentText(page), /That payment was already sent a moment ago\./);
  assert.equal((page.panels.rent.innerHTML.match(/class="card rent-item"/g) || []).length, 1);
  assert.equal(page.calls[page.calls.length - 1], 'listRentPayments', 'the key is checked before it ends');
});

test('a reported payment can be cancelled, and a stale or expired one reloads the list', () => {
  const page = withHari();
  const month = NOW_MONTH(page);
  openRent(page, [rentPayment(1, { month })]);
  page.rentClick('rent-cancel', { 'data-payment-id': 'pay-1' });
  assert.equal(page.calls[page.calls.length - 1], 'cancelRentPayment');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari', payment_id: 'pay-1' }]);
  page.rentClick('rent-cancel', { 'data-payment-id': 'pay-1' });
  assert.equal(rentCalls(page).filter((name) => name === 'cancelRentPayment').length, 1, 'a second tap while cancelling is ignored');
  page.succeed({ ok: true, payment: rentPayment(1, { month, status: 'cancelled', cancelled_at: '2026-01-06T10:00:00.000Z', can_cancel: false }) });
  assert.match(rentText(page), /Payment cancelled\./);
  assert.match(rentText(page), /Cancelled/);
  assert.match(rentText(page), /Reported for \w+ \d{4} €0\.00 None yet/);
  assert.doesNotMatch(page.panels.rent.innerHTML, /data-action="rent-cancel"/);
  const other = withHari();
  openRent(other, [rentPayment(2, { month })]);
  other.rentClick('rent-cancel', { 'data-payment-id': 'pay-2' });
  const before = other.calls.length;
  other.succeed({ ok: false, error: { code: 'RENT_ALREADY_ACKNOWLEDGED' } });
  assert.equal(other.calls[before], 'listRentPayments', 'the list is fetched again when it was out of date');
  assert.match(rentText(other), /was acknowledged, so it can’t be cancelled/, 'the list stays on screen while it reloads');
  other.succeed(rentList([rentPayment(2, { month, status: 'acknowledged', can_cancel: false })]));
  assert.match(rentText(other), /was acknowledged.*Acknowledged/);
  const expired = withHari();
  openRent(expired, [rentPayment(3, { month })]); // the page was left open past the deadline
  expired.rentClick('rent-cancel', { 'data-payment-id': 'pay-3' });
  expired.succeed({ ok: false, error: { code: 'RENT_CANCEL_EXPIRED' } });
  assert.equal(expired.calls[expired.calls.length - 1], 'listRentPayments');
  assert.match(rentText(expired), /can only be cancelled within 24 hours of sending it/);
  expired.succeed(rentList([rentPayment(3, { month, can_cancel: false })]));
  assert.doesNotMatch(expired.panels.rent.innerHTML, /data-action="rent-cancel"/);
  other.tabClick('plans');
  other.view('Date.now = (real => () => real() + 6 * 60 * 1000)(Date.now)');
  other.tabClick('rent');
  other.fail();
  assert.match(rentText(other), /Couldn’t refresh rent\. What is shown may be out of date\..*Acknowledged/);
});

test('the collecting admin gets a read-only household overview with one total', () => {
  const month = '2026-01';
  const sam = { roommate_id: 'id-Sam', name: 'Sam', avatar: null };
  const theirs = { is_yours: false, can_cancel: false, payer: sam };
  const page = openRent(withHari(), [
    rentPayment(7, { month, amount_cents: 52000, comment: 'Rent <script>', ...theirs }),
    rentPayment(8, { month, amount_cents: 1000, status: 'acknowledged', acknowledged_at: '2026-01-04T09:00:00.000Z', ...theirs }),
    rentPayment(9, { month, amount_cents: 7000, status: 'cancelled', cancelled_at: '2026-01-06T10:00:00.000Z', ...theirs }),
    rentPayment(10, { month: '2026-02', amount_cents: 3000, ...theirs }),
  ], true);
  page.view(`rent.month = '${month}'`);
  assert.match(page.panels.rent.innerHTML, /id="rent-section-household" data-action="rent-section" data-section="household" aria-pressed="false"><span>Household<\/span>/);
  page.rentClick('rent-section', { 'data-section': 'household' });
  const text = rentText(page);
  assert.match(text, /Household reported, January 2026 €530\.00 2 payments/, 'reported and acknowledged count, cancelled does not');
  assert.match(text, /Sam/);
  assert.match(text, /Reported.*Acknowledged.*Cancelled/);
  assert.doesNotMatch(text, /€30\.00/, 'another month is not shown');
  assert.doesNotMatch(page.panels.rent.innerHTML, /<script>/, 'the comment is escaped');
  assert.doesNotMatch(page.panels.rent.innerHTML, /data-action="rent-(cancel|ack)/, 'read only');
  assert.equal(rentCalls(page).length, 1, 'switching sections asks for nothing');
});

test('a member cannot reach the household overview, even by sending the action', () => {
  const page = openRent();
  page.rentClick('rent-section', { 'data-section': 'household' });
  assert.doesNotMatch(rentText(page), /Household/);
  page.rentClick('rent-ack-confirm', { 'data-payment-id': 'pay-1' });
  assert.equal(rentCalls(page).length, 1, 'the retired acknowledge action does nothing');
});

test('signing out clears rent data, and an answer for the old session is ignored', () => {
  const page = openRent(withHari(), [rentPayment(1, { amount_cents: 31337 })]);
  page.view("rent.month = '2026-01'");
  page.rentType('rent-amount', '99');
  page.profileClick('sign-out');
  assert.equal(page.panels.rent.innerHTML, '');
  assert.equal(page.view('rent.status'), 'idle');
  assert.equal(page.view('rent.payments.length'), 0);
  assert.equal(page.view('rent.amount'), '');
  const late = withHari();
  late.tabClick('rent');
  late.profileClick('sign-out');
  late.succeed(rentList([rentPayment(1)]));
  assert.equal(late.view('rent.payments.length'), 0, 'a late answer does not refill a signed-out page');
  assert.equal(late.panels.rent.innerHTML, '');
});

test('a Rent feedback report is filed under the rent page', () => {
  const page = openRent();
  page.view("scrollElement.setAttribute && scrollElement.setAttribute('data-view', 'rent')");
  assert.equal(page.view('feedbackPage()'), 'rent');
  assert.ok(page.view('Object.keys(FEEDBACK_PAGE_LABELS)').includes('rent'));
});

// Rent status: asked for after the payments arrive, one month at a time; the form never sends who is asking

const STATUS_MEMBER = { roommate_id: 'id-Sam', name: 'Sam', avatar: null };
const statusEntry = (month, extra = {}, member = { roommate_id: 'id-Hari', name: 'Hari', avatar: null }) => ({
  month, status: 'update_needed', pause_until: null, comment: '', updated_at: null, is_yours: member.roommate_id === 'id-Hari', member, ...extra,
});
const statusAnswer = (month, statuses, isCollector = false) => ({ ok: true, is_collector: isCollector, month, statuses });
const statusCalls = (page) => page.calls.filter((name) => /RentStatus/.test(name));
const lastStatusCall = (page) => ({ name: page.calls[page.calls.length - 1], args: page.callArguments[page.calls.length - 1][0] });
const openStatus = (isCollector = false, others = []) => {
  const page = openRent(withHari(), [], isCollector);
  const month = NOW_MONTH(page);
  page.succeed(statusAnswer(month, [statusEntry(month), ...others.map((entry) => ({ ...entry, month }))], isCollector));
  return { page, month, today: page.view('berlinDateText(Date.now())') };
};
const rentFormSubmit = (page) => page.panels.rent.listeners.submit({ preventDefault() {}, target: { getAttribute: (name) => (name === 'data-form' ? 'rent-status' : null) } });
const rentStatusDraft = (page, change) => page.view(`Object.assign(rent.statusDraft, ${JSON.stringify(change)})`);

test('statuses are asked for once the payments are in, for the month on screen only, and never polled', () => {
  const page = withHari();
  page.tabClick('rent');
  assert.deepEqual(statusCalls(page), [], 'not before the payment list');
  const timers = page.timers.length;
  page.succeed(rentList([]));
  const month = NOW_MONTH(page);
  assert.deepEqual([lastStatusCall(page).name, lastStatusCall(page).args], ['listRentStatuses', { token: 'token-Hari', month }], 'only the session and the month: no roommate id');
  page.rentClick('rent-details');
  assert.match(page.panels.rent.innerHTML, /<section class="card rent-status"[^>]*>.*aria-label="Loading status"/);
  page.succeed(statusAnswer(month, [statusEntry(month)]));
  page.tabClick('plans');
  page.tabClick('rent');
  assert.equal(statusCalls(page).length, 1, 'coming back makes no request');
  page.rentClick('rent-month-prev');
  assert.deepEqual([lastStatusCall(page).name, lastStatusCall(page).args.month], ['listRentStatuses', page.view(`shiftRentMonth('${month}', -1)`)], 'a new month is its own request');
  assert.equal(page.timers.length, timers, 'no timer was started');
});

test('a month starts as "Update needed" with reminders on, and the card says only "Paid in full" confirms the month', () => {
  const { page } = openStatus();
  const text = rentText(page);
  assert.match(text, /Rent status Update needed Reminders on/);
  assert.match(text, /Update rent status/);
  assert.match(text, /Only you and the collecting admin see this\. “Paid in full” is how you confirm the month; a payment alone never does\./);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-resume/, 'nothing to resume');
  assert.doesNotMatch(text, /received/i, 'a status is never described as a payment');
});

test('the reminder line follows the pause: a date, a stopped month, or a pause that has run out', () => {
  const page = withHari();
  const line = (entry, today) => page.view(`rentReminder(${JSON.stringify(entry)}, '${today}').text`);
  const on = (entry, today) => page.view(`rentReminder(${JSON.stringify(entry)}, '${today}').on`);
  const paused = statusEntry('2026-03', { status: 'later_arrangement', pause_until: '2026-03-20' });
  assert.equal(line(paused, '2026-03-10'), 'Reminders paused until 20 Mar 2026');
  assert.equal(on(paused, '2026-03-10'), false);
  assert.equal(line(paused, '2026-03-20'), 'Pause ended 20 Mar 2026. Reminders on', 'the pause date itself is the first day reminders are back');
  assert.equal(on(paused, '2026-04-01'), true);
  const stopped = statusEntry('2026-03', { status: 'landlord_direct' });
  assert.equal(line(stopped, '2026-03-10'), 'Reminders stopped for March 2026');
  assert.equal(on(stopped, '2026-03-10'), false);
  assert.equal(line(statusEntry('2026-03'), '2026-03-10'), 'Reminders on');
});

test('an arrangement can pause until a date or until the end of the month, and the request names no roommate', () => {
  const { page, month, today } = openStatus();
  page.rentClick('rent-status-open');
  assert.match(rentText(page), /Status Paid in full Later arrangement Personal circumstances Settling with the landlord Rent handled Comment \(optional\)/);
  assert.deepEqual([...page.panels.rent.innerHTML.matchAll(/data-state="(\w+)"/g)].map((m) => m[1]), ['paid', 'later_arrangement', 'personal_circumstances', 'landlord_direct', 'rent_handled'], 'the five options');
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-date|Until month end/, 'no pause choices before a status is picked');
  page.rentClick('rent-status-pick', { 'data-state': 'later_arrangement' });
  assert.match(rentText(page), /Pause reminders Until a date Until month end/);
  assert.match(page.panels.rent.innerHTML, /id="rent-pause-month"[^>]*aria-pressed="true"/, 'the end of the month is the default');
  rentFormSubmit(page); // end of month: no pause date is sent
  assert.deepEqual(lastStatusCall(page), { name: 'setRentStatus', args: { token: 'token-Hari', month, status: 'later_arrangement' } });
  const later = page.view(`shiftDay('${today}', 8)`);
  page.succeed({ ok: true, rent_status: statusEntry(month, { status: 'later_arrangement', updated_at: '2026-01-12T10:00:00.000Z' }) });
  assert.match(rentText(page), /Later arrangement Reminders stopped for \w+ \d{4} Status saved\./);
  page.rentClick('rent-status-open');
  page.rentClick('rent-status-pause', { 'data-mode': 'date' });
  page.rentType('rent-status-date', later);
  page.rentType('rent-status-comment', 'Paying next week');
  rentFormSubmit(page);
  assert.deepEqual(lastStatusCall(page), { name: 'setRentStatus', args: { token: 'token-Hari', month, status: 'later_arrangement', pause_until: later, comment: 'Paying next week' } });
  page.succeed({ ok: true, rent_status: statusEntry(month, { status: 'later_arrangement', pause_until: later, comment: 'Paying next week', updated_at: '2026-01-12T10:05:00.000Z' }) });
  assert.match(rentText(page), /Later arrangement Reminders paused until \d+ \w+ \d{4} Paying next week/);
  assert.equal(page.view('rent.statusDraft'), null, 'the form closes after a save');
  assert.doesNotMatch(JSON.stringify(page.callArguments.filter((_, i) => page.calls[i] === 'setRentStatus')), /roommate_id|member/);
});

test('the landlord and rent handled stop reminders for the month without a pause choice', () => {
  const { page, month } = openStatus();
  page.rentClick('rent-status-open');
  page.rentClick('rent-status-pick', { 'data-state': 'landlord_direct' });
  assert.match(rentText(page), /Reminders stop for \w+ \d{4}\./);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-pause-date|rent-status-date/);
  rentFormSubmit(page);
  assert.deepEqual(lastStatusCall(page).args, { token: 'token-Hari', month, status: 'landlord_direct' });
});

test('the form needs a status, and a pause date must be after today and within a year', () => {
  const { page, today } = openStatus();
  page.rentClick('rent-status-open');
  const before = page.calls.length;
  rentFormSubmit(page);
  assert.match(rentText(page), /Choose a status first\./);
  page.rentClick('rent-status-pick', { 'data-state': 'personal_circumstances' });
  assert.doesNotMatch(rentText(page), /Choose a status first/, 'picking clears the message');
  page.rentClick('rent-status-pause', { 'data-mode': 'date' });
  for (const date of ['', today, page.view(`shiftDay('${today}', -3)`), page.view(`shiftDay('${today}', 367)`), 'soon']) {
    rentStatusDraft(page, { date });
    rentFormSubmit(page);
    assert.match(rentText(page), /Choose a date after today and within a year\./, date || 'empty');
  }
  assert.equal(page.calls.length, before, 'nothing was sent');
  rentStatusDraft(page, { date: page.view(`shiftDay('${today}', 366)`) });
  rentFormSubmit(page);
  assert.equal(lastStatusCall(page).name, 'setRentStatus', 'a year ahead is the limit');
});

test('a save is sent once, the form is locked meanwhile, and a failed save keeps what was typed and reloads the month', () => {
  const { page, month } = openStatus();
  page.rentClick('rent-status-open');
  page.rentClick('rent-status-pick', { 'data-state': 'rent_handled' });
  page.rentType('rent-status-comment', 'Sent to the landlord');
  rentFormSubmit(page);
  rentFormSubmit(page);
  assert.equal(statusCalls(page).filter((name) => name === 'setRentStatus').length, 1, 'a second tap sends nothing');
  assert.match(page.panels.rent.innerHTML, /Saving…/);
  assert.match(page.panels.rent.innerHTML, /id="rent-state-rent_handled"[^>]* disabled/);
  page.fail();
  assert.match(rentText(page), /We couldn’t confirm that was saved\. Check the status before trying again\./);
  assert.equal(page.view('rent.statusDraft.comment'), 'Sent to the landlord', 'what was typed is kept');
  assert.deepEqual([lastStatusCall(page).name, lastStatusCall(page).args.month], ['listRentStatuses', month], 'the stored status is fetched again');
  assert.doesNotMatch(rentText(page), /Status saved/);
  page.succeed(statusAnswer(month, [statusEntry(month)]));
  rentFormSubmit(page);
  page.succeed({ ok: false, error: { code: 'RENT_PAUSE_INVALID', message: 'x', reference: 'ref-1' } });
  assert.match(rentText(page), /Choose a date after today and within a year\./, 'a refused save explains itself');
  assert.equal(statusCalls(page).filter((name) => name === 'listRentStatuses').length, 2, 'a refusal does not reload');
});

test('resume reminders sends the default status and keeps the rest of Rent untouched', () => {
  const page = openRent(withHari(), [rentPayment(1)]);
  const month = NOW_MONTH(page);
  page.succeed(statusAnswer(month, [statusEntry(month, { status: 'personal_circumstances', comment: 'Away' })]));
  assert.match(rentText(page), /Personal circumstances Reminders stopped for .* Away/);
  page.rentClick('rent-status-resume');
  assert.deepEqual(lastStatusCall(page), { name: 'setRentStatus', args: { token: 'token-Hari', month, status: 'update_needed' } });
  page.succeed({ ok: true, rent_status: statusEntry(month) });
  assert.match(rentText(page), /Update needed Reminders on Reminders are on again\./);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-resume/);
  assert.equal(rentCalls(page).length, 1, 'payments were not reloaded or changed');
});

test('an expired pause reads as reminders on, with nothing to resume', () => {
  const page = openRent(withHari());
  const month = NOW_MONTH(page);
  page.succeed(statusAnswer(month, [statusEntry(month, { status: 'later_arrangement', pause_until: '2020-01-05' })]));
  assert.match(rentText(page), /Later arrangement Pause ended 5 Jan 2020\. Reminders on/);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-resume/);
});

test('changing the month drops the open form, asks for that month, and ignores a late answer for the old one', () => {
  const { page, month } = openStatus();
  page.rentClick('rent-status-open');
  page.rentClick('rent-month-prev');
  const previous = page.view(`shiftRentMonth('${month}', -1)`);
  assert.equal(page.view('rent.statusDraft'), null);
  assert.match(page.panels.rent.innerHTML, /Rent status<\/h3>.*aria-label="Loading status"/);
  page.rentClick('rent-month-next'); // back before the first answer arrives
  const current = lastStatusCall(page);
  assert.deepEqual([current.name, current.args.month], ['listRentStatuses', month]);
  page.succeedCall(page.calls.length - 2, statusAnswer(previous, [statusEntry(previous, { status: 'rent_handled' })]));
  assert.doesNotMatch(rentText(page), /Rent handled/, 'the older month never fills the newer one');
  page.succeed(statusAnswer(month, [statusEntry(month, { status: 'landlord_direct' })]));
  assert.match(rentText(page), /Settling with the landlord/);
});

test('a malformed status answer is not trusted, and the card offers a retry', () => {
  const page = openRent(withHari());
  const month = NOW_MONTH(page);
  page.succeed(statusAnswer(month, [statusEntry(month, { status: 'settled' })]));
  assert.match(rentText(page), /Try again in a moment/);
  page.rentClick('retry-rent-status');
  page.succeed(statusAnswer(month, [statusEntry(month, { is_yours: false })]));
  assert.match(rentText(page), /Try again in a moment/, 'an answer without your own status is refused');
  page.rentClick('retry-rent-status');
  page.fail();
  assert.match(rentText(page), /Check your connection and try again/);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-open/, 'no form without a status to start from');
  page.rentClick('retry-rent-status');
  page.succeed(statusAnswer(month, [statusEntry(month)]));
  assert.match(rentText(page), /Update needed Reminders on/);
});

test('the collecting admin sees every roommate on a separate Status page with no payment actions', () => {
  const { page, month } = openStatus(true, [
    statusEntry('2026-01', { status: 'later_arrangement', pause_until: '2099-01-31', comment: 'After <b>payday</b>', updated_at: '2026-01-09T08:00:00.000Z' }, STATUS_MEMBER),
  ]);
  assert.match(page.panels.rent.innerHTML, /id="rent-section-status"/);
  page.rentClick('rent-section', { 'data-section': 'status' });
  const html = page.panels.rent.innerHTML;
  const text = rentText(page);
  assert.match(text, /Everyone’s status Hari Update needed Reminders on Sam Later arrangement Reminders paused until 31 Jan 2099 After <b>payday<\/b> Updated/);
  assert.doesNotMatch(html, /<b>payday/, 'comments are escaped');
  assert.doesNotMatch(html, /data-action="rent-ack|rent-cancel|rent-status-open|rent-status-resume/, 'read only, and no payment actions');
  assert.match(text, /Payments are under Household/);
  assert.equal(statusCalls(page).length, 1, 'switching sections makes no request');
  page.rentClick('rent-section', { 'data-section': 'mine' });
  assert.match(rentText(page), /Rent status/, 'the collector also has a status of their own');
  void month;
});

test('a member cannot reach the Status page, even by sending the action', () => {
  const { page } = openStatus(false);
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-section-status/);
  page.rentClick('rent-section', { 'data-section': 'status' });
  assert.equal(page.view('rent.section'), 'mine');
});

test('a status comment is shown as text', () => {
  const page = openRent(withHari());
  const month = NOW_MONTH(page);
  page.succeed(statusAnswer(month, [statusEntry(month, { status: 'rent_handled', comment: '<img src=x onerror=alert(1)>' })]));
  assert.doesNotMatch(page.panels.rent.innerHTML, /<img/);
  assert.match(page.panels.rent.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
// A transport that drops null-valued properties: the live google.script.run hands over `{ a: 1 }` for `{ a: 1, b: null }`
const withoutNulls = (answer) => JSON.parse(JSON.stringify(answer, (key, value) => (value === null ? undefined : value)));
test('the null-dropping transport helper really leaves the keys out', () => {
  const sent = withoutNulls(rentList([rentPayment(1)]));
  assert.equal('acknowledged_at' in sent.payments[0], false);
  assert.equal('name' in sent.payments[0].payer, true, 'only null values are dropped');
  assert.equal('avatar' in sent.payments[0].payer, false);
});
test('Rent shows payments whose null dates were dropped in transit, and still refuses a wrong or missing required field', () => {
  const page = withHari();
  const month = NOW_MONTH(page);
  page.tabClick('rent');
  page.succeed(withoutNulls(rentList([
    rentPayment(1, { month, amount_cents: 45000 }),
    rentPayment(2, { month, amount_cents: 1000, status: 'acknowledged', acknowledged_at: '2026-01-06T09:00:00.000Z', can_cancel: false }),
    rentPayment(3, { month, amount_cents: 500, status: 'cancelled', cancelled_at: '2026-01-07T09:00:00.000Z', can_cancel: false, payer: { roommate_id: 'id-Hari', name: null, avatar: null } }),
  ])));
  page.rentClick('rent-details');
  assert.doesNotMatch(rentText(page), /Couldn’t load rent/);
  assert.match(rentText(page), /Reported for \w+ \d{4} €460\.00 2 payments/, 'reported and acknowledged count, cancelled does not');
  assert.match(rentText(page), /Acknowledged/);
  for (const broken of [{ created_at: undefined }, { comment: undefined }, { acknowledged_at: 'not a date' }, { cancelled_at: 'not a date' }, { status: 'lost' }]) {
    const bad = openRent(withHari(), []);
    bad.view('loadRent(false)');
    bad.succeed(withoutNulls(rentList([rentPayment(4, broken)])));
    assert.match(rentText(bad), /Couldn’t load rent Try again in a moment/, JSON.stringify(broken));
  }
});
test('a rent payment answer and the status answers still work when their null properties were dropped', () => {
  const page = openRentForm();
  const month = NOW_MONTH(page);
  page.rentType('rent-amount', '450,50');
  page.rentSubmit();
  page.succeed(withoutNulls({ ok: true, duplicate: false, payment: rentPayment(9, { month, amount_cents: 45050 }) }));
  assert.match(textOf(page.panels.rent.innerHTML), /Payment reported\./);
  page.view('loadRentStatus()');
  page.succeed(withoutNulls(statusAnswer(month, [statusEntry(month)])));
  assert.equal(page.view('rent.statusData.status'), 'ready');
  const withHole = withoutNulls(statusAnswer(month, [statusEntry(month)]));
  delete withHole.statuses[0].comment;
  page.view('loadRentStatus()');
  page.succeed(withHole);
  assert.equal(page.view('rent.statusData.status'), 'error', 'a missing required status field is still refused');
});
test('the league shows zero-point standings when on_time_percent and month were dropped in transit', () => {
  const zeros = leaderboard([leagueEntry('Hari', 0, 1), leagueEntry('Jijo', 0, 1)]);
  const page = openLeague(withoutNulls(zeros));
  assert.doesNotMatch(historyText(page), /Couldn’t load the league/);
  assert.match(historyText(page), /A fresh month, a clean slate/);
  assert.match(historyText(page), /Done 0 On time – Streak 0 0 pts/);
  const all = openLeague(withoutNulls(leaderboard(zeros.entries, { period: 'all', month: null })));
  all.historyClick('league-period', { 'data-period': 'all' });
  all.succeedCall(leagueCall(all), withoutNulls(leaderboard(zeros.entries, { period: 'all', month: null })));
  assert.doesNotMatch(historyText(all), /Couldn’t load the league/);
  const noMonth = withoutNulls(leaderboard(STANDINGS));
  delete noMonth.month;
  assert.match(historyText(openLeague(noMonth)), /Couldn’t load the league/, 'a month-period answer without its month is still refused');
});
test('feedback and member answers whose null properties were dropped are still read', () => {
  const page = openAdminPage();
  page.adminPanelClick('admin-section', { 'data-section': 'feedback' });
  page.succeed(withoutNulls({ ok: true, feedback: [feedbackItem('f1', { author: { roommate_id: 'id-Jijo', name: null, avatar: null } })] }));
  assert.match(adminText(page), /Open \(1\)/);
  page.succeed({ ok: true, feedback: [feedbackItem('f1', { app_version: '' })] });
  assert.match(adminText(page), /Bug Plans version unknown The list is empty/);
  const member = withHari();
  member.cardClick('id-Jijo');
  member.succeedCall(2, withoutNulls(memberResult('Jijo', { stats: { completed: 0, on_time: 0, on_time_percent: null }, recent: [], next: null })));
  assert.match(textOf(member.memberDialog.innerHTML), /On time – No cleanings yet Next turn – Nothing in the coming months/);
});

// Telegram step and invitation links

const NO_TELEGRAM = { telegram_required: true, telegram_connected: false };
const signInWith = (viewer) => {
  const page = loadFrontend({ as: null });
  page.authInputs['sign-in-username'].value = 'hari';
  page.authInputs['sign-in-password'].value = 'a long enough passphrase';
  page.authSubmit('sign-in');
  page.succeed({ ok: true, session: { token: 'token-new', expires_at: FAR_FUTURE }, viewer });
  return page;
};

test('until Telegram is connected the app stays closed, with install help, Help & Guide and Sign out within reach', () => {
  const page = signInWith(viewerOf('Jijo', NO_TELEGRAM));
  assert.equal(page.signedIn(), false);
  assert.deepEqual(page.calls, ['signIn'], 'the schedule is not even asked for');
  assert.equal(page.profileButton.hidden, true);
  const text = textOf(page.authScreen.innerHTML);
  assert.match(text, /^Connect Telegram .*Install Telegram .*Open the ChoreNest bot .*Get my connection link /);
  assert.match(page.authScreen.innerHTML, /data-action="open-help"/);
  assert.match(page.authScreen.innerHTML, /data-action="sign-out"/);
  assert.doesNotMatch(page.authScreen.innerHTML, /phone number\W*<\/|type="tel"/);
  page.authClick('telegram-start');
  page.authClick('telegram-start'); // a second tap while busy sends nothing
  assert.deepEqual(page.calls, ['signIn', 'startTelegramPairing']);
  assert.deepEqual(page.callArguments[1], [{ token: 'token-new' }], 'only the session token goes up');
  page.succeed({ ok: true, link: 'https://t.me/chorenest_dev_bot?start=ABCDEFGH23456789', expires_at: '2099-01-01T00:00:00.000Z' });
  assert.match(page.authScreen.innerHTML, /data-action="telegram-open"[^>]*>Open Telegram<[^]*data-action="telegram-check"[^>]*>Check connection</);
  assert.match(page.authScreen.innerHTML, /data-action="telegram-copy"[^>]*>Copy \/start command<[^]*data-action="telegram-start"[^>]*>Get a new link</, 'a copyable command and a fresh link are always offered');
  assert.doesNotMatch(page.authScreen.innerHTML, /ABCDEFGH23456789/, 'the token is only used when the link opens');
  page.authClick('telegram-check');
  assert.equal(page.calls[2], 'checkTelegramPairing');
  page.succeed({ ok: true, status: 'waiting' });
  assert.match(textOf(page.authScreen.innerHTML), /Not connected yet\. In Telegram, press Start \(or send the copied command\), then check again\./);
  assert.equal(page.signedIn(), false);
  page.authClick('telegram-check');
  page.succeed({ ok: true, status: 'code' });
  assert.match(textOf(page.authScreen.innerHTML), /The bot sent you a code\. Enter it below\./);
  assert.match(page.authScreen.innerHTML, /data-form="telegram-code"[^]*id="telegram-code"[^>]*autocomplete="one-time-code"/);
  assert.equal(page.signedIn(), false, 'pressing Start alone opens nothing');
  const callsBefore = page.calls.length;
  page.authClick('telegram-check'); // the check button is gone; nothing more is asked of the server
  assert.equal(page.calls.length, callsBefore);

  const code = page.authInputs['telegram-code'];
  code.value = '12ab';
  page.authSubmit('telegram-code');
  assert.equal(page.calls.length, callsBefore, 'a code that is not six digits is not sent');
  assert.match(textOf(page.authScreen.innerHTML), /Type the six digits from the bot\./);
  code.value = ' 123456 ';
  page.authSubmit('telegram-code');
  page.authSubmit('telegram-code'); // a second Enter while busy sends nothing
  assert.equal(page.calls[page.calls.length - 1], 'confirmTelegramPairing');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-new', code: '123456' }]);
  page.succeed({ ok: false, error: { code: 'TELEGRAM_CODE_INVALID' } });
  assert.match(textOf(page.authScreen.innerHTML), /That code isn’t right\./);
  assert.match(page.authScreen.innerHTML, /data-form="telegram-code"/, 'a wrong code can be retyped');
  page.authSubmit('telegram-code');
  page.succeed({ ok: true, status: 'connected' });
  assert.equal(page.calls[page.calls.length - 1], 'getRotationSchedule', 'once connected the app opens');
  assert.equal(page.signedIn(), true);
});

test('an expired or used-up code starts over with a new link instead of letting the code be retried', () => {
  const page = signInWith(viewerOf('Jijo', NO_TELEGRAM));
  page.authClick('telegram-start');
  page.succeed({ ok: true, link: 'https://t.me/chorenest_dev_bot?start=ABCDEFGH23456789' });
  page.authClick('telegram-check');
  page.succeed({ ok: true, status: 'code' });
  page.authInputs['telegram-code'].value = '123456';
  page.authSubmit('telegram-code');
  page.succeed({ ok: false, error: { code: 'TELEGRAM_CODE_EXPIRED' } });
  assert.match(textOf(page.authScreen.innerHTML), /That code has expired or was used up\. Start again/);
  assert.doesNotMatch(page.authScreen.innerHTML, /data-form="telegram-code"/);
  assert.match(page.authScreen.innerHTML, /data-action="telegram-start"/);
  assert.equal(page.signedIn(), false);
});

test('an expired link asks for a new one, an unusable link is never opened, and refusals use fixed words', () => {
  const page = signInWith(viewerOf('Jijo', NO_TELEGRAM));
  page.authClick('telegram-start');
  page.succeed({ ok: false, error: { code: 'TELEGRAM_NOT_CONFIGURED' } });
  assert.match(textOf(page.authScreen.innerHTML), /Telegram isn’t set up for this app yet/);
  page.authClick('telegram-start');
  page.succeed({ ok: true, link: 'https://evil.example/x?start=ABCDEFGH23456789' });
  assert.doesNotMatch(page.authScreen.innerHTML, /telegram-open/, 'only a t.me bot link is offered');
  page.authClick('telegram-start');
  page.succeed({ ok: true, link: 'https://t.me/chorenest_dev_bot?start=ABCDEFGH23456789' });
  page.authClick('telegram-check');
  page.succeed({ ok: true, status: 'expired' });
  assert.match(textOf(page.authScreen.innerHTML), /That link has expired or was already used\. Get a new link\./);
  assert.match(page.authScreen.innerHTML, /data-action="telegram-start"/);
});

test('the /start command is copied, or shown to select when copying is refused, and never for an unusable link', async () => {
  const page = signInWith(viewerOf('Jijo', NO_TELEGRAM));
  page.authClick('telegram-start');
  page.succeed({ ok: true, link: 'https://t.me/chorenest_dev_bot?start=ABCDEFGH23456789' });
  assert.doesNotMatch(page.authScreen.innerHTML, /telegram-command/, 'the token is not on screen until it has to be');
  page.setClipboard(() => Promise.reject(new Error('no')));
  page.authClick('telegram-copy');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(textOf(page.authScreen.innerHTML), /Copying isn’t allowed here\. Send this to @chorenest_dev_bot: \/start ABCDEFGH23456789/);
  page.setClipboard(() => Promise.resolve());
  page.authClick('telegram-copy');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(textOf(page.authScreen.innerHTML), /Copied\. Send it to @chorenest_dev_bot in Telegram\./);
  assert.doesNotMatch(page.authScreen.innerHTML, /telegram-command/);
  page.authClick('telegram-start');
  page.succeed({ ok: true, link: 'https://t.me/chorenest_dev_bot?start=ZYXWVUTS23456789' });
  assert.doesNotMatch(page.authScreen.innerHTML, /ABCDEFGH23456789/, 'a new link drops the old command');
});

test('a session restored from storage reaches the same step, and a connected or unconfigured household goes straight in', () => {
  const restored = loadFrontend({ as: 'Jijo' });
  restored.succeed(schedule({ viewer: viewerOf('Jijo', NO_TELEGRAM) }));
  assert.equal(restored.signedIn(), false);
  assert.match(textOf(restored.authScreen.innerHTML), /^Connect Telegram/);
  for (const flags of [{ telegram_required: true, telegram_connected: true }, { telegram_required: false, telegram_connected: false }]) {
    const page = signInWith(viewerOf('Jijo', flags));
    assert.equal(page.signedIn(), true, JSON.stringify(flags));
  }
});

test('Sign out works from the Telegram step', () => {
  const page = signInWith(viewerOf('Jijo', NO_TELEGRAM));
  page.authClick('sign-out');
  assert.equal(page.calls[page.calls.length - 1], 'signOut');
  assert.match(textOf(page.authScreen.innerHTML), /Sign in/);
});

test('a connected roommate can reconnect from the profile menu and back out without changes', () => {
  const page = loadFrontend({ as: 'Jijo' });
  page.succeed(schedule({ viewer: viewerOf('Jijo', { telegram_required: true, telegram_connected: true }) }));
  page.openProfile();
  assert.match(page.profileDialog.innerHTML, /data-action="telegram-reconnect"[^>]*>[^]*Reconnect Telegram/);
  page.profileClick('telegram-reconnect');
  assert.match(textOf(page.authScreen.innerHTML), /^Reconnect Telegram/);
  page.authClick('telegram-cancel');
  assert.equal(page.signedIn(), true);
});

test('a personal invitation link opens the sign-up form with the code filled in, only when signed out', () => {
  const page = loadFrontend({ as: null, invite: 'aCdEfGhJkMnPqRtU' });
  assert.match(page.authScreen.innerHTML, /id="register-code"[^>]*value="aCdEfGhJkMnPqRtU"/);
  assert.match(textOf(page.authScreen.innerHTML), /Your invitation link filled in the code/);
  assert.deepEqual(page.calls, []);
  assert.doesNotMatch(loadFrontend({ as: null }).authScreen.innerHTML, /register-code/);
  const signedIn = loadFrontend({ as: 'Jijo', invite: 'aCdEfGhJkMnPqRtU' });
  assert.doesNotMatch(signedIn.authScreen.innerHTML, /register-code/, 'a signed-in browser is not sent to sign-up');
});

test('the admin can copy the invitation link, and link a known private Telegram chat', () => {
  const html = loadFrontend({ as: 'Hari' }).view('renderInvitationCode')({ name: 'Kim' }, 'aCdEfGhJkMnPqRtU', '2099-01-01T00:00:00.000Z', 'https://example.test/exec?invite=aCdEfGhJkMnPqRtU');
  assert.match(html, /id="temp-password"[^>]*>https:\/\/example\.test\/exec\?invite=aCdEfGhJkMnPqRtU</);
  assert.match(textOf(html), /The link fills in the code/);
  const bare = loadFrontend({ as: 'Hari' }).view('renderInvitationCode')({ name: 'Kim' }, 'aCdEfGhJkMnPqRtU', '2099-01-01T00:00:00.000Z', null);
  assert.match(bare, /id="temp-password"[^>]*>aCdEfGhJkMnPqRtU</);
  const account = { roommate_id: 'r1', name: 'Kim', status: 'active', role: 'ROOMMATE', chat_connected: false };
  const actions = loadFrontend({ as: 'Hari' }).view('renderAccountActions');
  assert.match(actions(account), /data-action="admin-chat"/);
  assert.doesNotMatch(actions({ ...account, chat_connected: true }), /admin-chat/);
});

// Rent overview and the report dialog

const overviewAnswer = (month, members, dueDay = null) => ({ ok: true, is_collector: false, month, due_day: dueDay, members });
const overviewMember = (name, paid, isYou = false) => ({ roommate_id: `id-${name}`, name, avatar: null, is_you: isYou, paid });
const openOverview = (members, dueDay) => {
  const page = withHari();
  page.tabClick('rent');
  page.succeed(rentList([]));
  const month = NOW_MONTH(page);
  assert.equal(page.calls[page.calls.length - 2], 'getRentOverview');
  const index = page.calls.length - 2;
  page.succeedCall(index, overviewAnswer(month, members, dueDay));
  return { page, month };
};

test('Rent opens on the month: paid count, due date, who has confirmed, one main action, and the details folded', () => {
  const { page, month } = openOverview([overviewMember('Hari', false, true), overviewMember('Sam', true), overviewMember('Jijo', false)], 3);
  const index = page.calls.indexOf('getRentOverview');
  assert.deepEqual(page.callArguments[index], [{ token: 'token-Hari', month }], 'only the session and the month');
  const text = rentText(page);
  assert.match(text, /^Rent .* 1 of 3 confirmed paid Due 3 \w{3} \d{4} Roommate Rent Hari \(you\) Not confirmed Sam Paid Jijo Not confirmed Report my rent Payments and status$/);
  assert.match(page.panels.rent.innerHTML, /<button class="button rent-report" type="button" id="rent-report-open" data-action="rent-report">Report my rent<\/button>/);
  assert.doesNotMatch(text, /€|Your payments|Rent status/, 'amounts, payments and the status card stay folded away');
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-amount|<form/, 'the form is in a dialog, not on the page');
  assert.equal(page.rentDialog.open, false);
});

test('the overview says so while loading, offers a retry, and refuses a malformed answer', () => {
  const page = withHari();
  page.tabClick('rent');
  page.succeed(rentList([]));
  assert.match(page.panels.rent.innerHTML, /aria-label="Loading the month"/);
  const index = page.calls.indexOf('getRentOverview');
  page.failCall(index);
  assert.match(rentText(page), /Check your connection and try again/);
  page.rentClick('retry-rent-overview');
  page.succeed({ ok: true, month: NOW_MONTH(page), due_day: null, members: [{ roommate_id: 'x' }] });
  assert.match(rentText(page), /Try again in a moment/);
  page.rentClick('retry-rent-overview');
  page.succeed(overviewAnswer(NOW_MONTH(page), [overviewMember('Hari', true, true)]));
  assert.match(rentText(page), /1 of 1 confirmed paid Roommate Rent Hari \(you\) Paid/);
});

test('Report my rent opens a dialog; Cancel and Escape close it, keeping the draft', () => {
  const { page } = openOverview([overviewMember('Hari', false, true)]);
  page.rentClick('rent-report');
  assert.equal(page.rentDialog.open, true);
  assert.match(textOf(page.rentDialog.innerHTML), /^Report your rent for \w+ \d{4} Amount in euros .* Comment \(optional\) This completes my rent for the month .* Send Cancel/);
  assert.match(page.rentDialog.innerHTML, /id="rent-paid-full"/);
  assert.doesNotMatch(page.rentDialog.innerHTML, /id="rent-paid-full"[^>]*checked/, 'not ticked unless the roommate says so');
  page.rentType('rent-amount', '200');
  page.rentDialogClick('rent-report-close');
  assert.equal(page.rentDialog.open, false);
  page.rentClick('rent-report');
  assert.match(page.rentDialog.innerHTML, /value="200"/);
  page.rentDialogEscape();
  assert.equal(page.rentDialog.open, false);
});

test('a payment alone never marks the month paid; ticking "completes my rent" adds one explicit status write', () => {
  const { page, month } = openOverview([overviewMember('Hari', false, true)]);
  page.rentClick('rent-report');
  page.rentType('rent-amount', '200');
  page.rentSubmit();
  assert.deepEqual(page.calls.filter((name) => name === 'setRentStatus'), []);
  page.succeed({ ok: true, duplicate: false, payment: rentPayment(1, { month, amount_cents: 20000 }) });
  assert.equal(page.calls.includes('setRentStatus'), false, 'a partial payment says nothing about the month being settled');
  assert.equal(page.rentDialog.open, false);

  page.rentClick('rent-report');
  page.rentType('rent-amount', '250');
  page.rentCheck(true);
  page.rentSubmit();
  assert.equal(page.callArguments[page.calls.length - 1][0].amount_cents, 25000);
  page.succeed({ ok: true, duplicate: false, payment: rentPayment(2, { month, amount_cents: 25000 }) });
  assert.equal(page.calls[page.calls.length - 1], 'setRentStatus');
  assert.deepEqual(page.callArguments[page.calls.length - 1], [{ token: 'token-Hari', month, status: 'paid' }], 'the session and the month only');
  page.succeed({ ok: true, rent_status: statusEntry(month, { status: 'paid', updated_at: '2026-01-12T10:00:00.000Z' }) });
  assert.match(rentText(page), /Payment reported and your rent for the month is marked as paid\./);
  assert.equal(page.calls[page.calls.length - 1], 'getRentOverview', 'the overview is asked again after the status');
  page.succeed(overviewAnswer(month, [overviewMember('Hari', true, true)]));
  assert.match(rentText(page), /1 of 1 confirmed paid/);
  assert.equal(page.view('rent.paidFull'), false, 'the tick is used once');
});

test('"Paid in full" can also be set from the status form, without a payment', () => {
  const { page, month } = openStatus();
  page.rentClick('rent-status-open');
  page.rentClick('rent-status-pick', { 'data-state': 'paid' });
  assert.doesNotMatch(page.panels.rent.innerHTML, /rent-status-date|Until month end/, 'no pause choices for a settled month');
  assert.match(textOf(page.panels.rent.innerHTML), /Reminders stop for \w+ \d{4}\./);
  rentFormSubmit(page);
  assert.deepEqual(lastStatusCall(page), { name: 'setRentStatus', args: { token: 'token-Hari', month, status: 'paid' } });
  page.succeed({ ok: true, rent_status: statusEntry(month, { status: 'paid', updated_at: '2026-01-12T10:00:00.000Z' }) });
  assert.match(rentText(page), /Rent status Paid in full Reminders stopped for \w+ \d{4}/);
});

test('names in the overview are escaped, and the household table carries no amounts for a member', () => {
  const { page } = openOverview([overviewMember('<img src=x onerror=alert(1)>', true), overviewMember('Hari', false, true)]);
  assert.doesNotMatch(page.panels.rent.innerHTML, /<img/);
  assert.match(page.panels.rent.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(rentText(page), /€/);
});
