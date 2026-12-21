const { test, expect } = require('@playwright/test');
const { openApp, calls, expectHealthyLayout, shot, schedule, vacations } = require('./support/page');
const { person } = require('./support/mock');

// Signed in as Hari, whose turn is current in the mocked schedule.
const HARI = 'Hari';
const TABS = ['schedule', 'plans', 'history', 'rent'];
// A loaded page has asked for the schedule, then once for the household vacations.
const LOADED = ['getRotationSchedule', 'listVacations'];
const callNames = async (page) => (await calls(page)).map((call) => call.name);
const panel = (page, name) => page.locator(`#panel-${name}`);
const tab = (page, name) => page.locator(`.tab[data-tab="${name}"]`);
// Swaps and Vacation are sections of the Plans tab: open the tab, then the section.
const openSection = async (page, section) => {
  await tab(page, 'plans').click();
  await page.locator(`#plans-sections .segment[data-section="${section}"]`).click();
};

test.describe('tab navigation', () => {
  test('switching tabs is instant, sends nothing, and replays no animation', async ({ page }, testInfo) => {
    const { problems } = await openApp(page);
    await expect(page.locator('#current-turn')).toBeVisible();
    await page.waitForTimeout(700); // the first entrance animation finishes
    await expect.poll(() => callNames(page)).toEqual(LOADED);

    for (const name of ['plans', 'history', 'schedule', 'history', 'schedule']) {
      const timing = await page.evaluate(async (target) => {
        const start = performance.now();
        document.querySelector(`.tab[data-tab="${target}"]`).click();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { ms: performance.now() - start, animating: document.getAnimations().map((a) => a.animationName || a.transitionProperty) };
      }, name);
      expect(timing.ms, `${name}: click to painted`).toBeLessThan(150);
      expect(timing.animating, `${name}: nothing animates after a switch`).toEqual([]);
      for (const other of TABS) {
        if (other === name) await expect(panel(page, other)).toBeVisible();
        else await expect(panel(page, other)).toBeHidden();
      }
      await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
      await expectHealthyLayout(page, `tab ${name}`);
    }
    expect(await callNames(page), 'switching only loads History, once').toEqual([...LOADED, 'listCleaningHistory']);
    await shot(page, testInfo, 'schedule-default');
    expect(problems).toEqual([]);
  });

  test('Plans switches between Vacation and Swaps, remembers the section and loads Swaps once', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await expect(page.locator('#current-turn')).toBeVisible();
    await tab(page, 'plans').click();
    const switcher = page.locator('#plans-sections .segment');
    await expect(switcher).toHaveText(['Vacation', 'Swaps']);
    await expect(switcher.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page, 'vacation')).toBeVisible();
    await expect(panel(page, 'swaps')).toBeHidden();
    for (const button of await switcher.all()) expect((await button.boundingBox()).height, 'a 44px tap target').toBeGreaterThanOrEqual(44);
    await expectHealthyLayout(page, 'plans vacation');

    await switcher.nth(1).click();
    await expect(switcher.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page, 'swaps')).toBeVisible();
    await expect(panel(page, 'vacation')).toBeHidden();
    await expect(panel(page, 'swaps').getByRole('heading', { name: 'Swaps' })).toBeVisible();
    await expectHealthyLayout(page, 'plans swaps');
    await shot(page, testInfo, 'plans-swaps');

    await tab(page, 'history').click();
    await tab(page, 'plans').click();
    await expect(panel(page, 'swaps'), 'the section you left is the one you come back to').toBeVisible();
    await switcher.nth(0).click();
    await switcher.nth(1).click();
    expect(await callNames(page), 'switching sections sends nothing; Swaps load once, on first use').toEqual([...LOADED, 'listSwaps', 'listCleaningHistory']);
    expect(problems).toEqual([]);
  });

  // Regression: DEV v19 read event.target, so a tap on a tab's icon or label (or on the broom inside "Mark as cleaned")
  // did nothing, and coming back to Schedule replayed the entrance animation.
  test('a real tap on a tab\'s icon or label switches, and Mark as cleaned opens the dialog', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI });
    await expect(page.locator('#current-turn')).toBeVisible();
    await page.waitForTimeout(700); // the first entrance animation finishes
    for (const name of ['plans', 'history', 'schedule']) {
      for (const part of ['.tab-icon', 'span:not(.tab-icon)']) {
        const inner = tab(page, 'schedule' === name ? 'history' : 'schedule').locator(part);
        await inner.click(); // leave first, so every tap below is a real switch
        await tab(page, name).locator(part).click();
        await expect(panel(page, name), `${name} via ${part}`).toBeVisible();
        await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
      }
    }
    await tab(page, 'history').locator('.tab-icon').click();
    await tab(page, 'schedule').locator('.tab-icon').click();
    const animating = await page.evaluate(() => document.getAnimations().map((a) => a.animationName || a.transitionProperty));
    expect(animating, 'returning to Schedule replays no entrance animation').toEqual([]);

    await page.locator('.mark-button').click();
    await expect(page.locator('#confirm-dialog')).toBeVisible();
    expect(await calls(page, 'getRotationSchedule'), 'tapping tabs sends nothing').toHaveLength(1);
    expect(problems).toEqual([]);
  });

  test('coming back to a stale schedule fetches a fresh copy, a recent one does not', async ({ page }) => {
    await openApp(page);
    await expect(page.locator('#current-turn')).toBeVisible();
    await tab(page, 'history').click();
    await tab(page, 'schedule').click();
    expect(await calls(page, 'getRotationSchedule'), 'a recent schedule is kept').toHaveLength(1);

    await tab(page, 'history').click();
    await page.evaluate(() => {
      const real = Date.now;
      Date.now = () => real() + 6 * 60 * 1000;
    });
    await tab(page, 'schedule').click();
    await expect.poll(async () => (await calls(page, 'getRotationSchedule')).length).toBe(2);
    await expect(page.locator('#current-turn')).toBeVisible();
  });
});

test.describe('household vacations', () => {
  const card = (page, name) => panel(page, 'vacation').locator('.vacation-card', { hasText: name });

  test('the Vacation tab shows every roommate’s vacation inline, grouped as Away now, Upcoming and Recently back', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await openSection(page, 'vacation');
    const overview = panel(page, 'vacation');
    await expect(overview.getByRole('heading', { name: 'Vacations' })).toBeVisible();
    await expect(page.locator('#vacation-dialog')).toBeHidden();
    for (const [heading, name, status] of [['Away now', 'Arun', 'Away now'], ['Upcoming', 'Hari', 'Upcoming'], ['Recently back', 'Jijo', 'Returned']]) {
      await expect(overview.getByRole('heading', { name: heading })).toBeVisible();
      await expect(card(page, name).locator('.badge')).toHaveText(status);
      await expect(card(page, name)).toContainText('First day away');
      await expect(card(page, name)).toContainText('First day back');
    }
    // The cleaning impact is folded away until asked for.
    await expect(card(page, 'Arun').locator('.chip')).toBeHidden();
    await card(page, 'Arun').getByText('Cleaning impact').click();
    await expect(card(page, 'Arun').locator('.chip')).toBeVisible();
    await expect(card(page, 'Arun').locator('.chip')).toContainText('Turn skipped');
    await card(page, 'Arun').getByText('Cleaning impact').click();
    await expect(card(page, 'Arun').locator('.chip')).toBeHidden();
    await expect(card(page, 'Jijo').locator('summary')).toHaveText('Cleaning impact');

    // Only Hari's own upcoming vacation has actions: Edit dates and Delete.
    await expect(card(page, 'Arun').locator('button')).toHaveCount(0);
    await expect(card(page, 'Jijo').locator('button')).toHaveCount(0);
    await expect(card(page, 'Hari').getByRole('button', { name: 'Delete vacation' })).toBeEnabled();
    await expect(card(page, 'Hari').getByRole('button', { name: 'Edit dates' })).toBeEnabled();
    await expect(overview.getByRole('button', { name: /Plan vacation/ })).toBeVisible();

    const columns = await overview.locator('.vacation-grid').first().evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
    expect(columns, 'two columns of cards on wide screens, one on phones').toBe(page.viewportSize().width >= 760 ? 2 : 1);
    await expectHealthyLayout(page, 'vacation overview');
    await shot(page, testInfo, 'vacation-tab');
    expect(await callNames(page)).toEqual(LOADED);
    expect(problems).toEqual([]);
  });

  test('vacations that come with the schedule need no second request at startup', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, scheduleResponses: [{ ...schedule(), vacations: vacations().vacations }] });
    await expect(page.locator('.away-card')).toContainText('Away · back');
    await openSection(page, 'vacation');
    await expect(card(page, 'Arun').locator('.badge')).toHaveText('Away now');
    expect(await callNames(page)).toEqual(['getRotationSchedule']);
    expect(problems).toEqual([]);
  });

  test('"Who’s away" sits under the current turn with real vacation data, and the turn itself is unchanged', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const hero = page.locator('#current-turn');
    const away = page.locator('.away-card');
    await expect(away).toContainText('Arun');
    await expect(away).toContainText('Away · back');
    await expect(away).toContainText('Hari');
    await expect(away).toContainText('Leaves');
    await expect(away).not.toContainText('Jijo');
    await expect(hero).toContainText('Your turn'); // Hari is signed in and holds the current turn
    await expect(hero).toContainText('Pending');
    const [heroBox, awayBox] = [await hero.boundingBox(), await away.boundingBox()];
    expect(awayBox.y, 'the current cleaner comes first').toBeGreaterThan(heroBox.y + heroBox.height - 1);

    // On a phone the cleaner, the dates and the button fit on the first screen, above the bottom bar.
    const mark = page.getByRole('button', { name: /Mark as cleaned/ });
    const markBox = await mark.boundingBox();
    const barTop = (await page.locator('#tabs').boundingBox()).y;
    expect(markBox.y + markBox.height, 'Mark as cleaned is visible without scrolling').toBeLessThanOrEqual(page.viewportSize().width < 760 ? barTop : page.viewportSize().height);
    await expectHealthyLayout(page, 'schedule with who is away');
    await shot(page, testInfo, 'schedule-away');
    expect(problems).toEqual([]);
  });

  test('every signed-in roommate can plan a vacation; there is no name picker anywhere', async ({ page }) => {
    const { problems } = await openApp(page); // Jijo, whose turn it is not
    await expect(page.locator('#who-select')).toHaveCount(0);
    await expect(page.getByText(/Pick your name|Not verified|Just looking/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Mark as cleaned/ })).toHaveCount(0);
    await openSection(page, 'vacation');
    await expect(panel(page, 'vacation').getByRole('button', { name: /Plan vacation/ })).toBeVisible();
    for (const call of await calls(page)) expect(JSON.stringify(call.args)).not.toContain('roommate_id');
    expect(problems).toEqual([]);
  });

  test('Plan vacation opens a focused form that fits the screen, and the overview confirms the save', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await openSection(page, 'vacation');
    await panel(page, 'vacation').getByRole('button', { name: /Plan vacation/ }).click();
    const dialog = page.locator('#vacation-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Plan a vacation for Hari' })).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    await shot(page, testInfo, 'vacation-form');

    await dialog.getByRole('button', { name: 'Save vacation' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Pick both dates.');
    await page.fill('#vacation-start', '2027-03-01');
    await page.fill('#vacation-return', '2027-03-08');
    await dialog.getByRole('button', { name: 'Save vacation' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'vacation').locator('.notice-success')).toContainText('Vacation saved.');
    const saved = (await calls(page, 'saveVacation')).map((call) => call.args);
    expect(saved).toEqual([[{ token: 'token-Hari', start_date: '2027-03-01', return_date: '2027-03-08' }]]);
    await expect.poll(() => callNames(page)).toEqual([...LOADED, 'saveVacation', 'getRotationSchedule', 'listVacations']);
    await expectHealthyLayout(page, 'after saving a vacation');
    expect(problems).toEqual([]);
  });

  test('a vacation load failure is explained on the tab and on the schedule, and Try again recovers', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, vacationsResponse: { ok: false, error: { code: 'DATABASE_NOT_SET_UP', message: 'Secret server detail' } } });
    await expect(page.locator('.away-card')).toContainText('Couldn’t load vacations.');
    await expect(page.locator('#current-turn')).toContainText('Your turn');
    await openSection(page, 'vacation');
    await expect(panel(page, 'vacation').getByRole('heading', { name: 'Couldn’t load vacations' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Secret server detail');
    await expectHealthyLayout(page, 'vacation error');
    await shot(page, testInfo, 'vacation-error');

    await page.evaluate((good) => {
      window.__mock.vacationsResponse = good;
    }, vacations());
    await panel(page, 'vacation').getByRole('button', { name: 'Try again' }).click();
    await expect(card(page, 'Arun')).toBeVisible();
    await tab(page, 'schedule').click();
    await expect(page.locator('.away-card')).toContainText('Arun');
    expect(problems).toEqual([]);
  });

  test('a network failure while loading vacations asks to check the connection', async ({ page }) => {
    await openApp(page, { as: HARI, vacationsResponse: { __network: true } });
    await openSection(page, 'vacation');
    await expect(panel(page, 'vacation')).toContainText('Check your connection and try again.');
    await expect(panel(page, 'vacation').getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

test.describe('changing a vacation', () => {
  const card = (page, name) => panel(page, 'vacation').locator('.vacation-card', { hasText: name });
  const ARUN = 'Arun';
  const berlinDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(iso));
  const listed = (page, id) => page.evaluate((wanted) => window.__mock.vacationsResponse.vacations.find((v) => v.vacation_id === wanted), id);

  test('Edit dates opens a filled form; saving refreshes the overview and the schedule without blanking it', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await openSection(page, 'vacation');
    const hari = await listed(page, 'v1');
    await card(page, 'Hari').getByRole('button', { name: 'Edit dates' }).click();
    const dialog = page.locator('#vacation-dialog');
    await expect(dialog.getByRole('heading', { name: 'Change your vacation dates' })).toBeVisible();
    await expect(page.locator('#vacation-start')).toHaveValue(berlinDate(hari.start_date));
    await expect(page.locator('#vacation-return')).toHaveValue(berlinDate(hari.return_date));
    const box = await dialog.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    await shot(page, testInfo, 'vacation-edit');

    await page.evaluate(() => {
      window.__mock.delay = 400; // slow answers, so the refresh can be watched
    });
    await page.fill('#vacation-start', '2027-04-01');
    await page.fill('#vacation-return', '2027-04-06');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await tab(page, 'schedule').click();
    await expect.poll(() => callNames(page)).toEqual([...LOADED, 'updateVacation', 'getRotationSchedule', 'listVacations']);
    await expect(page.locator('.skeleton-hero'), 'the schedule is never replaced by a loading state').toHaveCount(0);
    await expect(page.locator('#current-turn')).toBeVisible();
    const [sent] = (await calls(page, 'updateVacation')).map((call) => call.args[0]);
    expect(sent).toEqual({ token: 'token-Hari', vacation_id: 'v1', start_date: '2027-04-01', return_date: '2027-04-06', seen_start: hari.start_date, seen_return: hari.return_date });
    await openSection(page, 'vacation');
    await expect(panel(page, 'vacation').locator('.notice-success')).toContainText('Vacation dates updated.');
    expect(problems).toEqual([]);
  });

  test('a started vacation keeps its first day away, and I’m back ends it today after a confirmation', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: ARUN });
    await openSection(page, 'vacation');
    const arun = card(page, 'Arun');
    await expect(arun.getByRole('button', { name: 'Delete vacation' }), 'it already skipped a turn').toHaveCount(0);
    await arun.getByRole('button', { name: 'Edit dates' }).click();
    await expect(page.locator('#vacation-start')).toBeDisabled();
    await expect(page.locator('#vacation-dialog')).toContainText('Your vacation has started, so the first day away stays.');
    await page.locator('#vacation-dialog').getByRole('button', { name: 'Not now' }).click();

    await arun.getByRole('button', { name: 'I’m back' }).click();
    const dialog = page.locator('#vacation-dialog');
    await expect(dialog.getByRole('heading', { name: 'Back already?' })).toBeVisible();
    await expect(dialog).toContainText('becomes your first day back');
    await expect(dialog.getByRole('button', { name: 'Not yet' })).toBeFocused();
    await shot(page, testInfo, 'vacation-end');
    await dialog.getByRole('button', { name: 'Yes, I’m back' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'vacation').locator('.notice-success')).toContainText('Welcome back! Today is your first day back.');
    const arunRow = await listed(page, 'v-arun');
    expect((await calls(page, 'endVacation')).map((call) => call.args)).toEqual([[{ token: 'token-Arun', vacation_id: 'v-arun', seen_start: arunRow.start_date, seen_return: arunRow.return_date }]]);
    await expect.poll(() => callNames(page)).toEqual([...LOADED, 'endVacation', 'getRotationSchedule', 'listVacations']);
    expect(problems).toEqual([]);
  });

  test('Delete asks first with Keep it focused, sends only the vacation, and a refusal is explained', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await openSection(page, 'vacation');
    await card(page, 'Hari').getByRole('button', { name: 'Delete vacation' }).click();
    const dialog = page.locator('#vacation-dialog');
    await expect(dialog.getByRole('heading', { name: 'Delete this vacation?' })).toBeVisible();
    await expect(dialog).toContainText('Your turns in that time count again.');
    await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await shot(page, testInfo, 'vacation-delete');
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await expect(dialog).toBeHidden();
    expect(await callNames(page), 'keeping it sends nothing').toEqual(LOADED);

    await card(page, 'Hari').getByRole('button', { name: 'Delete vacation' }).click();
    await dialog.getByRole('button', { name: 'Delete vacation' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'vacation').locator('.notice-success')).toContainText('Vacation deleted.');
    expect((await calls(page, 'cancelVacation')).map((call) => call.args)).toEqual([[{ token: 'token-Hari', vacation_id: 'v1' }]]);

    await page.evaluate(() => {
      window.__mock.responses.cancelVacation = { ok: false, error: { code: 'VACATION_IN_USE', message: 'Secret detail' } };
    });
    await card(page, 'Hari').getByRole('button', { name: 'Delete vacation' }).click();
    await dialog.getByRole('button', { name: 'Delete vacation' }).click();
    await expect(panel(page, 'vacation').locator('.notice-error')).toHaveText('This vacation already skipped a turn, so it stays on record and can’t be deleted.');
    await expect(page.locator('body')).not.toContainText('Secret detail');
    await expectHealthyLayout(page, 'after a refused delete');
    expect(problems).toEqual([]);
  });

  test('a conflict with the current turn is explained in the form; a stale page reloads the list', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, responses: { updateVacation: { ok: false, error: { code: 'VACATION_TURN_CONFLICT', message: 'Secret detail' } } } });
    await openSection(page, 'vacation');
    await card(page, 'Hari').getByRole('button', { name: 'Edit dates' }).click();
    const dialog = page.locator('#vacation-dialog');
    await page.fill('#vacation-start', '2027-04-01');
    await page.fill('#vacation-return', '2027-04-06');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('This change would affect the current cleaning turn, so it can’t be made here. Ask the app owner to sort it out.');
    await expect(page.locator('#vacation-start')).toHaveValue('2027-04-01');
    await expect(page.locator('body')).not.toContainText('Secret detail');
    await shot(page, testInfo, 'vacation-conflict');

    await page.evaluate(() => {
      window.__mock.responses.updateVacation = { ok: false, error: { code: 'VACATION_CHANGED' } };
    });
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'vacation').locator('.notice-error')).toHaveText('This vacation changed since you loaded it. Here’s the latest.');
    expect((await callNames(page)).slice(-1)).toEqual(['listVacations']);
    await expectHealthyLayout(page, 'after a stale edit');
    expect(problems).toEqual([]);
  });

  test('I’m back that would change a processed turn is explained in the dialog, and nothing changes', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: 'Arun', responses: { endVacation: { ok: false, error: { code: 'VACATION_SKIP_RECORDED' } } } });
    await openSection(page, 'vacation');
    await card(page, 'Arun').getByRole('button', { name: 'I’m back' }).click();
    const dialog = page.locator('#vacation-dialog');
    await expect(dialog).toContainText('Turns that are already done or skipped stay as they are.');
    await dialog.getByRole('button', { name: 'Yes, I’m back' }).click();
    await expect(dialog.getByRole('heading', { name: 'Your vacation wasn’t changed' })).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveText('A turn was already skipped for this vacation, and the new dates no longer cover it. Ask the app owner to change it.');
    await expect(dialog.getByRole('button', { name: 'OK' })).toBeFocused();
    await shot(page, testInfo, 'vacation-end-refused');
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect(dialog).toBeHidden();
    expect(await callNames(page)).toEqual([...LOADED, 'endVacation'], 'nothing is reloaded, because nothing changed');
    expect(problems).toEqual([]);
  });

  test('impossible dates are caught before anything is sent', async ({ page }) => {
    await openApp(page, { as: HARI });
    await openSection(page, 'vacation');
    await card(page, 'Hari').getByRole('button', { name: 'Edit dates' }).click();
    const dialog = page.locator('#vacation-dialog');
    await page.fill('#vacation-start', '2027-04-06');
    await page.fill('#vacation-return', '2027-04-06');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The first day back must be after the first day away.');
    await page.fill('#vacation-return', '');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Pick both dates.');
    expect(await calls(page, 'updateVacation')).toEqual([]);
  });
});

test.describe('profile', () => {
  test('there is no beta notice, only the DEV indicator and the profile entry', async ({ page }) => {
    const { problems } = await openApp(page, { seed: {} });
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#beta-notice')).toHaveCount(0);
    await expect(page.getByText(/in beta|patience/i)).toHaveCount(0);
    await expectHealthyLayout(page, 'no notice');
    expect(problems).toEqual([]);
  });

  test('the profile shows the signed-in name and role from the server, and survives a reload', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const profile = page.locator('#profile-button');
    await expect(profile).toContainText('Hari');
    await expect(profile).toHaveAttribute('aria-label', 'Profile: Hari, Admin');

    await profile.click();
    const dialog = page.locator('#profile-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.badge-role')).toHaveText('Admin');
    await expect(dialog).toContainText('Signed in');
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'My profile and avatar' })).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'System' })).toBeVisible();
    await expect(dialog.locator('select')).toHaveCount(0);
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    await shot(page, testInfo, 'profile-dialog');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#auth-screen')).toBeHidden();
    await expect(profile).toContainText('Hari');
    expect(await callNames(page)).toEqual(LOADED);
    expect(problems).toEqual([]);
  });

  test('Coming up shows the next three distinct turns, not the current one; the current cleaner may return on a later weekend', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const items = page.locator('.upcoming .member-card'); // Coming up: one card per turn, in order
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText('Jijo');
    await expect(items.nth(1)).toContainText('Arun');
    await expect(items.nth(2)).toContainText('Hari');
    const weekends = await items.locator('.when').allInnerTexts();
    expect(new Set(weekends).size, 'three different weekends').toBe(3);
    expect(weekends, 'the current weekend is not listed again').not.toContain('Sat 17 – Sun 18 Jan');
    await expect(page.locator('#current-turn')).toContainText('17–18 Jan');
    await expect(page.locator('#current-turn .note')).toHaveCount(0);
    await expect(page.getByText('Your next turn')).toHaveCount(0);
    await expectHealthyLayout(page, 'schedule with three coming up');
    await shot(page, testInfo, 'schedule-no-repeat');
    expect(problems).toEqual([]);
  });
});

test.describe('themes', () => {
  // The header has one sun/moon button (Light <-> Dark); System, with the other two, is in the profile menu.
  const chooseInMenu = async (page, name) => {
    await page.locator('#profile-button').click();
    await page.locator('#profile-dialog').getByRole('button', { name, exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#profile-dialog')).toBeHidden();
  };

  test('a first visit is Dark; the header button flips Light and Dark, System is in the profile menu; all persist and keep the layout healthy', async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'light' });
    const { problems } = await openApp(page);
    const toggle = page.locator('#theme-toggle');
    await expect(page.locator('html'), 'Dark even on a light system').toHaveAttribute('data-theme', 'dark');
    await expect(toggle).toHaveAttribute('aria-label', 'Switch to light theme');
    await expect(toggle.locator('.theme-sun'), 'a sun while dark').toBeVisible();
    await expect(toggle.locator('.theme-moon')).toBeHidden();
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(toggle).toHaveAttribute('aria-label', 'Switch to dark theme');
    await expect(toggle.locator('.theme-moon'), 'a moon while light').toBeVisible();
    await expect(toggle.locator('.theme-sun')).toBeHidden();
    const lightBackground = await background();
    await expectHealthyLayout(page, 'light');
    await shot(page, testInfo, 'schedule-light');
    await page.reload();
    await expect(page.locator('html'), 'a saved Light wins over the default').toHaveAttribute('data-theme', 'light');

    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(background).not.toBe(lightBackground);
    await expectHealthyLayout(page, 'dark');
    await shot(page, testInfo, 'schedule-dark');
    await openSection(page, 'swaps');
    await shot(page, testInfo, 'swaps-dark');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.locator('#profile-button').click();
    await expect(page.locator('#profile-dialog').getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await chooseInMenu(page, 'System');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await chooseInMenu(page, 'Light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(problems).toEqual([]);
  });

  test('the header is one row with the theme button and the profile at the far right, in both themes', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const phone = page.viewportSize().width < 480;
    for (const theme of ['dark', 'light']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.locator('#theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const layout = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const brand = box('.brand');
        const toggle = box('#theme-toggle');
        const profile = box('#profile-button');
        const top = box('.top');
        const content = box('#panel-schedule .layout');
        return { contentRight: content.right, brandTop: brand.top, brandBottom: brand.bottom, toggleTop: toggle.top, toggleBottom: toggle.bottom, profileTop: profile.top, profileBottom: profile.bottom,
          brandRight: brand.right, toggleLeft: toggle.left, toggleRight: toggle.right, profileLeft: profile.left, profileRight: profile.right, width: window.innerWidth, headerHeight: top.height,
          text: document.querySelector('#profile-button .profile-text') ? getComputedStyle(document.querySelector('#profile-button .profile-text')).display : null };
      });
      const centre = (top, bottom) => (top + bottom) / 2;
      expect(Math.abs(centre(layout.brandTop, layout.brandBottom) - centre(layout.toggleTop, layout.toggleBottom)), theme + ': one row').toBeLessThan(6);
      expect(Math.min(layout.profileRight - layout.profileLeft, layout.profileBottom - layout.profileTop), theme + ': the profile button is a 44px target').toBeGreaterThanOrEqual(44);
      expect(Math.abs(centre(layout.toggleTop, layout.toggleBottom) - centre(layout.profileTop, layout.profileBottom)), theme + ': one row').toBeLessThan(6);
      expect(layout.brandRight, theme + ': the brand ends before the controls').toBeLessThanOrEqual(layout.toggleLeft);
      expect(layout.toggleRight, theme + ': the theme button is left of the profile').toBeLessThanOrEqual(layout.profileLeft + 0.5);
      expect(Math.abs(layout.profileRight - layout.contentRight), theme + ': the profile lines up with the right edge of the content column').toBeLessThanOrEqual(1);
      expect(layout.profileRight).toBeLessThanOrEqual(layout.width);
      expect(layout.text, theme + ': the name shows on a wide screen, just the avatar on a phone').toBe(phone ? 'none' : 'grid');
      await shot(page, testInfo, 'header-' + theme);
    }

    // The menu drops down under the profile button, at the right edge, with Theme, profile, admin and sign-out.
    await page.locator('#profile-button').click();
    const menu = page.locator('#profile-dialog');
    await expect(menu).toBeVisible();
    for (const name of ['Light', 'Dark', 'System', 'My profile and avatar', 'Manage household', 'Sign out']) await expect(menu.getByRole('button', { name, exact: true })).toBeVisible();
    const placed = await page.evaluate(() => {
      const m = document.getElementById('profile-dialog').getBoundingClientRect();
      const p = document.getElementById('profile-button').getBoundingClientRect();
      return { menuTop: m.top, menuRight: m.right, menuLeft: m.left, buttonBottom: p.bottom, buttonRight: p.right, width: window.innerWidth };
    });
    expect(placed.menuTop, 'under the button').toBeGreaterThanOrEqual(placed.buttonBottom);
    expect(placed.menuTop - placed.buttonBottom).toBeLessThan(24);
    expect(Math.abs(placed.menuRight - placed.buttonRight), 'aligned to its right edge').toBeLessThan(3);
    expect(placed.menuLeft).toBeGreaterThanOrEqual(0);
    await shot(page, testInfo, 'profile-menu');
    await page.mouse.click(10, page.viewportSize().height - 10); // outside the menu
    await expect(menu).toBeHidden();
    expect(problems).toEqual([]);
  });
});

test.describe('loading and error states', () => {
  test('a skeleton shows while loading, then the schedule', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { hold: true });
    await expect(page.locator('.skeleton-hero')).toBeVisible();
    await expect(page.locator('#app')).toHaveAttribute('aria-busy', 'true');
    await expectHealthyLayout(page, 'loading');
    await shot(page, testInfo, 'loading');
    await page.evaluate(() => window.__mock.release());
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#app')).toHaveAttribute('aria-busy', 'false');
    expect(problems).toEqual([]);
  });

  test('a network failure offers Try again, which recovers', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { scheduleResponses: [{ __network: true }] });
    await expect(page.getByRole('heading', { name: 'Couldn’t reach the server' })).toBeVisible();
    await expectHealthyLayout(page, 'network error');
    await shot(page, testInfo, 'error-network');
    await tab(page, 'history').click();
    await tab(page, 'schedule').click();
    await expect(page.getByRole('heading', { name: 'Couldn’t reach the server' })).toBeVisible();
    await page.evaluate((ok) => {
      window.__mock.scheduleResponses = [ok];
    }, schedule());
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('#current-turn')).toBeVisible();
    expect(await calls(page, 'getRotationSchedule')).toHaveLength(2);
    expect(problems.filter((p) => !/network/i.test(p))).toEqual([]);
  });

  test('a server problem shows a plain message and its code, never the server text', async ({ page }, testInfo) => {
    await openApp(page, { scheduleResponses: [{ ok: false, error: { code: 'DATABASE_NOT_SET_UP', message: 'Secret server detail' } }] });
    await expect(page.getByRole('heading', { name: 'ChoreNest isn’t set up correctly' })).toBeVisible();
    await expect(page.locator('#app')).toContainText('DATABASE_NOT_SET_UP');
    await expect(page.locator('body')).not.toContainText('Secret server detail');
    await expectHealthyLayout(page, 'config error');
    await shot(page, testInfo, 'error-config');
  });
});

test.describe('cleaning confirmation', () => {
  test('only the picked roommate on their open turn can mark it, after a confirmation', async ({ page }, testInfo) => {
    const next = schedule({ current: { ...schedule().upcoming[0], status: 'pending' }, upcoming: [schedule().upcoming[1], schedule().upcoming[2], schedule().upcoming[0]] });
    const { problems } = await openApp(page, { as: HARI, scheduleResponses: [schedule(), next] });
    const mark = page.getByRole('button', { name: /Mark as cleaned/ });
    await expect(mark).toBeVisible();
    await mark.scrollIntoViewIfNeeded();
    const reachable = await mark.evaluate((button) => {
      const r = button.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return button.contains(top);
    });
    expect(reachable, 'the bottom bar never covers the button').toBe(true);

    await mark.click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Mark Entire Home as cleaned?');
    const box = await dialog.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    await shot(page, testInfo, 'confirm-dialog');
    await dialog.getByRole('button', { name: 'Not yet' }).click();
    await expect(dialog).toBeHidden();
    expect(await calls(page, 'markCleaned'), 'Not yet sends nothing').toHaveLength(0);

    await mark.click();
    await dialog.getByRole('button', { name: /Yes, it’s clean/ }).click();
    await expect(page.locator('.notice-success')).toContainText('Nice work, Hari!');
    const sent = await calls(page, 'markCleaned');
    expect(sent).toHaveLength(1);
    expect(sent[0].args).toEqual([{ token: 'token-Hari', rotation_id: 'slot-Hari', due_at: schedule().current.due_at }]);
    expect(await calls(page, 'getRotationSchedule'), 'the schedule is refreshed after saving').toHaveLength(2);
    await expect(page.locator('#current-turn')).toContainText('Jijo');
    await expect(mark).toHaveCount(0);
    await shot(page, testInfo, 'cleaned');
    expect(problems).toEqual([]);
  });

  test('another roommate does not see the button on Hari’s turn', async ({ page }) => {
    await openApp(page); // Jijo
    await expect(page.locator('#current-turn')).toContainText('Hari');
    await expect(page.getByRole('button', { name: /Mark as cleaned/ })).toHaveCount(0);
    expect(await calls(page, 'markCleaned')).toHaveLength(0);
  });

  test('long names and many roommates keep the layout healthy', async ({ page }, testInfo) => {
    const long = 'Bartholomew-Maximilian Featherstonehaugh-Wolfeschlegelsteinhausen';
    const roommates = [person('Arun'), person(long), person('Jijo')];
    const turn = (name, n) => ({ ...schedule().upcoming[0], owner: person(name), assignee: person(name), rotation_id: `slot-${name}`, weekend_starts_at: schedule().upcoming[0].weekend_starts_at, due_at: schedule().upcoming[0].due_at, n });
    await openApp(page, {
      as: long,
      scheduleResponses: [schedule({ current: { ...turn(long), status: 'overdue' }, upcoming: [turn('Arun'), turn(long), turn('Jijo')], roommates })],
    });
    await expect(page.locator('#current-turn')).toContainText('Your turn is overdue');
    await expect(page.locator('#profile-button')).toHaveAttribute('aria-label', new RegExp(long)); // the signed-in roommate is the long name
    await expectHealthyLayout(page, 'long name');
    await shot(page, testInfo, 'long-name');
  });
});

// Sign-in, the first password, sessions and sign-out

/** The sign-in card fits the screen without sideways scrolling, and its controls are large enough to tap. */
async function expectHealthyAuthLayout(page, label) {
  const report = await page.evaluate(() => {
    const doc = document.documentElement;
    const card = document.querySelector('.auth-card').getBoundingClientRect();
    const controls = Array.from(document.querySelectorAll('.auth-card input, .auth-card button')).map((element) => element.getBoundingClientRect());
    return {
      overflowX: doc.scrollWidth - doc.clientWidth,
      cardInside: card.left >= 0 && card.right <= doc.clientWidth + 0.5,
      smallestControl: Math.min(...controls.map((r) => r.height)),
      tabsHidden: document.getElementById('tabs').hidden,
      mainHidden: document.getElementById('main-content').hidden,
    };
  });
  expect(report.overflowX, `${label}: no sideways scrolling`).toBeLessThanOrEqual(0);
  expect(report.cardInside, `${label}: card inside the screen`).toBe(true);
  expect(report.smallestControl, `${label}: tap targets`).toBeGreaterThanOrEqual(36);
  expect(report.tabsHidden && report.mainHidden, `${label}: no household data or navigation before sign-in`).toBe(true);
}

test.describe('sign in and sessions', () => {
  test('signed out: only the sign-in card shows, in every theme, and nothing is loaded', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: null });
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    await expect(page.getByLabel('Username')).toBeFocused();
    await expect(page.locator('#tabs')).toBeHidden();
    await expect(page.locator('#profile-button')).toBeHidden();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expectHealthyAuthLayout(page, 'sign-in dark');
    await shot(page, testInfo, 'sign-in-dark');
    await page.locator('#theme-toggle').click(); // the sun/moon button: Dark to Light
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectHealthyAuthLayout(page, 'sign-in light');
    await shot(page, testInfo, 'sign-in-light');
    expect(await calls(page)).toEqual([]);
    expect(problems).toEqual([]);
  });

  test('the password can be shown and hidden, by mouse and keyboard', async ({ page }) => {
    await openApp(page, { as: null });
    const password = page.locator('#sign-in-password');
    const toggle = page.getByRole('button', { name: 'Show password' });
    await password.fill('secret words here');
    await expect(password).toHaveAttribute('type', 'password');
    await toggle.click();
    await expect(password).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Hide password' }).press('Enter');
    await expect(password).toHaveAttribute('type', 'password');
  });

  test('signing in shows clear progress while the password is checked, then opens the app with the session', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: null, hold: true });
    await page.getByLabel('Username').fill('hari');
    await page.getByLabel('Password', { exact: true }).fill('a long enough passphrase');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toContainText('Checking your password');
    await expect(page.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    await expect(page.getByLabel('Username')).toBeDisabled();
    await expectHealthyAuthLayout(page, 'signing in');
    await shot(page, testInfo, 'sign-in-busy');
    await page.evaluate(() => window.__mock.release());
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#profile-button')).toContainText('Hari');
    const all = await calls(page);
    expect(all.map((call) => call.name)).toEqual(['signIn', ...LOADED]);
    expect(all[0].args[0]).toEqual({ username: 'hari', password: 'a long enough passphrase' });
    expect(all[1].args[0]).toEqual({ token: 'token-hari' });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chorenest-session')).token)).toBe('token-hari');
    expect(problems).toEqual([]);
  });

  test('a wrong password says so in plain words, keeps the username and clears the password', async ({ page }) => {
    await openApp(page, { as: null, responses: { signIn: { ok: false, error: { code: 'LOGIN_FAILED', message: 'Server detail' } } } });
    await page.getByLabel('Username').fill('hari');
    await page.getByLabel('Password', { exact: true }).fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('Check your username and password');
    await expect(page.getByText('Server detail')).toHaveCount(0);
    await expect(page.getByLabel('Username')).toHaveValue('hari');
    await expect(page.locator('#sign-in-password')).toHaveValue('');
    await expect(page.locator('#sign-in-password')).toBeFocused();
    await expect(page.locator('#tabs')).toBeHidden();
  });

  test('a temporary password leads to a required password change before anything else', async ({ page }, testInfo) => {
    const firstLogin = { ok: true, session: { token: 'token-temp', expires_at: '2099-01-01T00:00:00.000Z' }, viewer: { roommate_id: 'id-Jijo', name: 'Jijo', role: 'ROOMMATE', must_change_password: true } };
    const { problems } = await openApp(page, { as: null, responses: { signIn: firstLogin } });
    await page.getByLabel('Username').fill('jijo');
    await page.getByLabel('Password', { exact: true }).fill('TempPassw0rdXyzK');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
    await expect(page.locator('#tabs')).toBeHidden();
    await expect(page.locator('#current-password')).toBeFocused();
    await expectHealthyAuthLayout(page, 'password change');
    await shot(page, testInfo, 'password-change');

    await page.locator('#current-password').fill('TempPassw0rdXyzK');
    await page.locator('#new-password').fill('short');
    await page.locator('#repeat-password').fill('short');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByRole('alert')).toContainText('at least 10 characters');
    await page.locator('#current-password').fill('TempPassw0rdXyzK');
    await page.locator('#new-password').fill('our cosy flat 2026');
    await page.locator('#repeat-password').fill('our cosy flat 2027');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByRole('alert')).toContainText('don’t match');
    expect(await calls(page, 'changePassword')).toEqual([]);

    await page.locator('#current-password').fill('TempPassw0rdXyzK');
    await page.locator('#new-password').fill('our cosy flat 2026');
    await page.locator('#repeat-password').fill('our cosy flat 2026');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.locator('#current-turn')).toBeVisible();
    const [change] = await calls(page, 'changePassword');
    expect(change.args[0]).toEqual({ token: 'token-temp', current_password: 'TempPassw0rdXyzK', new_password: 'our cosy flat 2026' });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chorenest-session')).token)).toBe('token-changed');
    expect(problems).toEqual([]);
  });

  test('the server can still demand the password change, and its refusals are explained', async ({ page }) => {
    await openApp(page, {
      scheduleResponses: [{ ok: false, error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'x' } }],
      responses: { changePassword: { ok: false, error: { code: 'PASSWORD_CHANGE_FAILED', message: 'x' } } },
    });
    await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
    await page.locator('#current-password').fill('wrong temporary');
    await page.locator('#new-password').fill('our cosy flat 2026');
    await page.locator('#repeat-password').fill('our cosy flat 2026');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByRole('alert')).toContainText('too many attempts');
    await expect(page.locator('#tabs')).toBeHidden();
  });

  test('an ended or expired session goes back to sign-in, forgets the session and shows nothing of the household', async ({ page }) => {
    await openApp(page, { scheduleResponses: [{ ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }] });
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Your session has ended');
    await expect(page.locator('#main-content')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('chorenest-session'))).toBeNull();

    await page.evaluate(() => localStorage.setItem('chorenest-session', JSON.stringify({ token: 't', expires_at: '2000-01-01T00:00:00.000Z' })));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    expect((await callNames(page)).filter((name) => name !== 'getRotationSchedule')).toEqual([]);
  });

  test('switching to another app and back keeps the session, with or without the page being reloaded', async ({ page }) => {
    await openApp(page, { as: HARI });
    await expect(page.locator('#current-turn')).toBeVisible();
    const before = (await calls(page)).length;
    await page.evaluate(() => {
      const hide = (hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event(hidden ? 'pagehide' : 'pageshow'));
      };
      hide(true);
      hide(false);
      window.dispatchEvent(new Event('focus'));
    });
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#sign-in-username')).toHaveCount(0);
    expect((await calls(page)).length).toBe(before);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chorenest-session')).token)).toBe('token-Hari');
    await page.reload(); // the system dropped the page while it was away
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#sign-in-username')).toHaveCount(0);
  });

  test('a session that ends during a save goes back to sign-in instead of showing an error', async ({ page }) => {
    await openApp(page, { as: HARI, cleanResponse: { ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } } });
    await page.getByRole('button', { name: /Mark as cleaned/ }).click();
    await page.getByRole('button', { name: /Yes, it’s clean/ }).click();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    await expect(page.locator('#confirm-dialog')).toBeHidden();
  });

  test('signing out ends the session on the server, forgets it here and clears the page', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await expect(page.locator('#current-turn')).toBeVisible();
    await page.locator('#profile-button').click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    await expect(page.getByText('You’re signed out everywhere.')).toBeVisible();
    await expect(page.locator('#profile-dialog')).toBeHidden();
    await expect(page.locator('#app')).toBeEmpty();
    expect(await page.evaluate(() => localStorage.getItem('chorenest-session'))).toBeNull();
    await expect.poll(async () => (await calls(page, 'signOut')).length).toBe(1);
    expect((await calls(page, 'signOut'))[0].args[0]).toEqual({ token: 'token-Hari' });
    await shot(page, testInfo, 'signed-out');
    expect(problems).toEqual([]);
  });
});

// Admin section: opened from Profile, only for ADMIN

async function openHousehold(page) {
  await page.locator('#profile-button').click();
  await page.getByRole('button', { name: 'Manage household' }).click();
  await expect(page.getByRole('heading', { name: 'Household' })).toBeVisible();
}

test.describe('admin section', () => {
  test('roommates never see it; an admin opens it from Profile and sees every account', async ({ page }, testInfo) => {
    await openApp(page); // Jijo
    await page.locator('#profile-button').click();
    await expect(page.getByRole('button', { name: 'Manage household' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await calls(page, 'adminListAccounts')).toEqual([]);

    const admin = await page.context().browser().newPage({ baseURL: testInfo.project.use.baseURL, viewport: page.viewportSize() });
    const { problems } = await openApp(admin, { as: HARI });
    await openHousehold(admin);
    const cards = admin.locator('.account-card');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText('Hari (you)');
    await expect(cards.nth(0).getByRole('button', { name: 'Disable sign-in' })).toHaveCount(0);
    await expect(cards.nth(1)).toContainText('Waiting for first sign-in');
    await expect(cards.nth(2).getByRole('button', { name: 'Create account' })).toBeVisible();
    await expect(admin.locator('.tab[aria-current="page"]')).toHaveCount(0);
    expect((await calls(admin, 'adminListAccounts'))[0].args[0]).toEqual({ token: 'token-Hari' });
    await expectHealthyLayout(admin, 'admin list');
    await shot(admin, testInfo, 'admin-list');
    await admin.getByRole('button', { name: 'Back to the schedule' }).click();
    await expect(admin.locator('#current-turn')).toBeVisible();
    expect(problems).toEqual([]);
    await admin.close();
  });

  test('adding a roommate shows the temporary password once; Done removes it from the page', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await openHousehold(page);
    await page.getByRole('button', { name: /Add roommate/ }).click();
    const dialog = page.locator('#admin-dialog');
    await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused();
    await dialog.getByLabel('Name', { exact: true }).fill('Kim Lee');
    await dialog.getByLabel('Email').fill('kim@example.com');
    await dialog.getByLabel('Username', { exact: true }).fill('kim');
    await dialog.getByLabel(/Admin/).check();
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width + 0.5);
    await shot(page, testInfo, 'admin-add');
    await dialog.getByRole('button', { name: 'Add and create account' }).click();
    await expect(dialog.locator('.temp-password')).toHaveText('Xy7kP3qRt9mWb2Nc');
    await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
    await shot(page, testInfo, 'admin-temp-password');
    const [add] = await calls(page, 'adminAddRoommate');
    expect(add.args[0]).toEqual({ token: 'token-Hari', name: 'Kim Lee', email: 'kim@example.com', telegram: '', username: 'kim', role: 'ADMIN' });
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Xy7kP3qRt9mWb2Nc')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Xy7kP3qRt9mWb2Nc');
    await expect(page.locator('#panel-admin .notice')).toContainText('Kim Lee was added to the rotation.');
    expect(problems).toEqual([]);
  });

  test('a password reset is confirmed first, and Escape also wipes the one-time password', async ({ page }) => {
    await openApp(page, { as: HARI });
    await openHousehold(page);
    await page.locator('.account-card').nth(1).getByRole('button', { name: 'New temporary password' }).click();
    const dialog = page.locator('#admin-dialog');
    await expect(dialog.getByRole('heading', { name: 'New temporary password for Jijo?' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Create temporary password' }).click();
    await expect(dialog.locator('.temp-password')).toBeVisible();
    expect((await calls(page, 'adminResetSignIn'))[0].args[0]).toEqual({ token: 'token-Hari', roommate_id: 'id-Jijo' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await dialog.innerHTML()).toBe('');
  });

  test('when the server refuses because you are no longer an admin, the section closes', async ({ page }) => {
    await openApp(page, { as: HARI, responses: { adminDisableSignIn: { ok: false, error: { code: 'FORBIDDEN', message: 'x' } } } });
    await openHousehold(page);
    await page.locator('.account-card').nth(1).getByRole('button', { name: 'Disable sign-in' }).click();
    // Meanwhile another admin made Hari a roommate: from now on the server reports that.
    await page.evaluate(() => {
      window.__mock.viewer = { ...window.__mock.viewer, role: 'ROOMMATE' };
    });
    await page.locator('#admin-dialog').getByRole('button', { name: 'Disable sign-in' }).click();
    await expect(page.locator('#panel-admin')).toBeHidden();
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(page.locator('#profile-button')).toContainText('Roommate');
  });
});

test.describe('history', () => {
  test('the History tab shows the last 14 days as a table, newest first, with range filters', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page);
    await expect(page.locator('#current-turn')).toBeVisible();
    await tab(page, 'history').click();
    const rows = panel(page, 'history').locator('tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Jijo');
    await expect(rows.nth(0)).toContainText('Cleaned');
    await expect(rows.nth(1)).toContainText('Skipped: away');
    await expect(rows.nth(2)).toContainText('Closed by the app owner');
    const chips = panel(page, 'history').locator('.filter-bar .chip');
    await expect(chips).toHaveText(['14 days', '30 days', '90 days', 'All time']);
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page, 'history').locator('input, form, select')).toHaveCount(0);
    expect((await calls(page, 'listCleaningHistory'))[0].args[0]).toEqual({ token: 'token-Jijo', range: '14d', page: 1 });
    await expectHealthyLayout(page, 'history');
    await shot(page, testInfo, 'history');

    await chips.nth(2).click();
    await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'false');
    const all = await calls(page, 'listCleaningHistory');
    expect(all[all.length - 1].args[0]).toEqual({ token: 'token-Jijo', range: '90d', page: 1 });
    await expect(rows).toHaveCount(3);
    await expectHealthyLayout(page, 'history');
    expect(problems).toEqual([]);
  });

  test('Download CSV saves the file for the chosen range', async ({ page }) => {
    const csv = '﻿Weekend start,Weekend end,Roommate,Status,Resolved (Berlin time),Swapped turn\r\n2026-01-10,2026-01-11,Jijo,Cleaned,2026-01-11 18:30,No\r\n';
    const { problems } = await openApp(page, { responses: { exportCleaningHistory: { ok: true, filename: 'chorenest-history-14d-2026-01-13.csv', csv, count: 1 } } });
    await tab(page, 'history').click();
    const button = panel(page, 'history').getByRole('button', { name: 'Download CSV' });
    await expect(button).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe('chorenest-history-14d-2026-01-13.csv');
    expect(require('node:fs').readFileSync(await download.path(), 'utf8')).toBe(csv);
    expect((await calls(page, 'exportCleaningHistory'))[0].args[0]).toEqual({ token: 'token-Jijo', range: '14d' });
    await expect(button).toBeEnabled();
    expect(problems).toEqual([]);
  });

  test('an empty range explains itself, offers longer ranges and has nothing to download', async ({ page }) => {
    const empty = { ok: true, entries: [], range: '14d', page: 1, page_size: 25, total: 0, pages: 1 };
    await openApp(page, { history: empty });
    await tab(page, 'history').click();
    await expect(panel(page, 'history')).toContainText('No cleanings in the last 14 days');
    await expect(panel(page, 'history').getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
    await expect(panel(page, 'history').locator('.filter-bar .chip')).toHaveCount(4);
    await expectHealthyLayout(page, 'history');
  });
});

test.describe('swaps', () => {
  test('the Swaps tab shows the request asked of me and the explanation', async ({ page }, testInfo) => {
    const { problems } = await openApp(page); // Jijo
    await openSection(page, 'swaps');
    const swaps = panel(page, 'swaps');
    await expect(swaps).toContainText('Nothing changes until they accept');
    await expect(swaps.locator('.account-card')).toHaveCount(1);
    await expect(swaps.locator('.account-card')).toContainText('Hari');
    await expect(swaps.locator('.account-card')).toContainText('You clean');
    await expect(swaps.getByRole('button', { name: 'Accept' })).toBeVisible();
    await expect(swaps.getByRole('button', { name: 'Decline' })).toBeVisible();
    await expect(swaps.getByRole('button', { name: 'Cancel request' })).toHaveCount(0);
    expect((await calls(page, 'listSwaps'))[0].args[0]).toEqual({ token: 'token-Jijo' });
    await expectHealthyLayout(page, 'swaps');
    await shot(page, testInfo, 'swaps');
    expect(problems).toEqual([]);
  });

  test('requesting a swap previews the two weekends, then sends the choice and says nothing changes yet', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page);
    await openSection(page, 'swaps');
    await panel(page, 'swaps').getByRole('button', { name: 'Request a swap' }).click();
    const dialog = page.locator('#swap-dialog');
    await expect(dialog.getByLabel('Your turn to give away')).toBeFocused();
    await dialog.getByLabel('Their turn to take').selectOption({ index: 0 });
    await expect(dialog.locator('.swap-preview')).toContainText('You clean');
    await expect(dialog.locator('.swap-preview')).toContainText('Nothing changes until Arun accepts.');
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width + 0.5);
    await shot(page, testInfo, 'swap-request');
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'swaps').locator('.notice')).toContainText('Nothing changes until they accept.');
    const [sent] = await calls(page, 'requestSwap');
    expect(Object.keys(sent.args[0]).sort()).toEqual(['partner_id', 'their_due_at', 'token', 'your_due_at']);
    expect(sent.args[0].partner_id).toBe('id-Arun');
    expect(problems).toEqual([]);
  });

  test('accepting asks first, then refreshes the schedule without a loading state', async ({ page }) => {
    const { problems } = await openApp(page);
    await expect(page.locator('#current-turn')).toBeVisible();
    await openSection(page, 'swaps');
    await panel(page, 'swaps').getByRole('button', { name: 'Accept' }).click();
    const dialog = page.locator('#swap-dialog');
    await expect(dialog.getByRole('heading', { name: 'Accept Hari’s swap?' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Not now' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Accept swap' }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page, 'swaps').locator('.notice')).toContainText('Swap accepted');
    expect((await calls(page, 'acceptSwap'))[0].args[0]).toEqual({ token: 'token-Jijo', swap_id: 'swap-1' });
    await expect.poll(async () => (await calls(page, 'getRotationSchedule')).length).toBe(2);
    await expect(page.locator('.skeleton-hero')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('a stale request is explained in plain words and the list reloads', async ({ page }) => {
    await openApp(page, { responses: { acceptSwap: { ok: false, error: { code: 'SWAP_STALE', message: 'Server detail' } } } });
    await openSection(page, 'swaps');
    await panel(page, 'swaps').getByRole('button', { name: 'Accept' }).click();
    await page.locator('#swap-dialog').getByRole('button', { name: 'Accept swap' }).click();
    await expect(panel(page, 'swaps').locator('.notice')).toContainText('so this swap no longer fits');
    await expect(page.getByText('Server detail')).toHaveCount(0);
    expect(await calls(page, 'listSwaps')).toHaveLength(2);
  });
});

test.describe('member cards and avatars', () => {
  test('Coming up shows avatar cards; a card opens a profile, and your own profile lets you pick an avatar', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const cards = page.locator('.member-card');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText('Jijo');
    await expect(cards.nth(0)).toContainText('Up next');
    await expectHealthyLayout(page, 'member cards');
    await shot(page, testInfo, 'member-cards');

    await cards.nth(0).click();
    const dialog = page.locator('#member-dialog');
    await expect(dialog.getByRole('heading', { name: 'Jijo' })).toBeVisible();
    await expect(dialog).toContainText('Cleanings done');
    await expect(dialog).toContainText('92%');
    await expect(dialog).toContainText('Skipped: away');
    await expect(dialog.getByRole('button', { name: 'Change avatar' })).toHaveCount(0);
    await shot(page, testInfo, 'member-profile');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    await cards.nth(2).click(); // Hari, later on
    await expect(dialog.getByRole('heading', { name: 'Hari' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Change avatar' }).click();
    await expect(dialog.locator('.avatar-choice')).toHaveCount(23);
    await shot(page, testInfo, 'avatar-picker');
    await dialog.getByRole('button', { name: 'Flame' }).click();
    await expect(dialog).toContainText('Avatar updated.');
    expect((await calls(page, 'setMyAvatar')).map((call) => call.args)).toEqual([[{ token: 'token-Hari', avatar: 'flame' }]]);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(cards.nth(2).locator('.avatar svg')).toHaveCount(1);
    await expect(page.locator('#profile-button .avatar svg')).toHaveCount(1);
    expect(problems).toEqual([]);
  });

  test('your own profile opens from Profile, and an unreachable profile can be retried', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, responses: { getMemberProfile: { __network: true } } });
    await page.locator('#profile-button').click();
    await page.getByRole('button', { name: 'My profile and avatar' }).click();
    const dialog = page.locator('#member-dialog');
    await expect(dialog).toContainText('Couldn’t load this profile');
    await page.evaluate(() => {
      delete window.__mock.responses.getMemberProfile;
    });
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('button', { name: 'Change avatar' })).toBeVisible();
    await expect(page.locator('#profile-dialog')).toBeHidden();
    expect(problems.filter((p) => !/network/i.test(p))).toEqual([]);
  });
});

test.describe('the Clean League', () => {
  const openLeague = async (page, options = {}) => {
    const { problems } = await openApp(page, { as: HARI, ...options });
    await tab(page, 'history').click();
    await panel(page, 'history').getByRole('button', { name: 'Leaderboard' }).click();
    return problems;
  };

  test('Leaderboard shows the podium and standings with shared ranks; This month and All time switch; a row opens the profile', async ({ page }, testInfo) => {
    const problems = await openLeague(page);
    const league = panel(page, 'history');
    await expect(league.getByRole('heading', { name: 'The Clean League' })).toBeVisible();
    await expect(league.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true');
    await expect(league).toContainText('March 2026');
    await expect(league.locator('.podium-place')).toHaveCount(3);
    await expect(league.locator('.league-row')).toHaveCount(4);
    await expect(league.locator('.league-row').nth(1)).toContainText('Jijo');
    await expect(league.locator('.league-rank')).toHaveText(['1', '2', '2', '4']);
    await expect(league.locator('.league-row.is-static')).toContainText('moved out');
    await expectHealthyLayout(page, 'league');
    await shot(page, testInfo, 'league');
    expect((await calls(page, 'getLeaderboard')).map((call) => call.args)).toEqual([[{ token: 'token-Hari', period: 'month' }]]);

    await league.getByRole('button', { name: 'All time' }).click();
    await expect(league).toContainText('Since the beginning');
    await expect(league.locator('.league-points').first()).toContainText('180');
    await expectHealthyLayout(page, 'league all time');

    await league.locator('.league-row', { hasText: 'Jijo' }).click();
    const dialog = page.locator('#member-dialog');
    await expect(dialog.getByRole('heading', { name: 'Jijo' })).toBeVisible();
    await expect(dialog).toContainText('Cleanings done');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await league.locator('.podium-card', { hasText: 'Hari' }).click();
    await expect(dialog.getByRole('button', { name: 'Change avatar' })).toBeVisible();

    await dialog.getByRole('button', { name: 'Close' }).click();
    await league.getByRole('button', { name: 'History', exact: true }).click();
    await expect(league.locator('tbody tr')).toHaveCount(3);
    expect(problems).toEqual([]);
  });

  test('with no points nobody is crowned, and a failed load can be retried', async ({ page }) => {
    const zero = (name, active = true) => ({ rank: 1, roommate: { roommate_id: 'id-' + name, name, avatar: null, active }, is_you: name === 'Hari', points: 0, completed: 0, on_time: 0, late: 0, missed: 0, skipped: 0, on_time_percent: null, best_streak: 0, current_streak: 0 });
    const problems = await openLeague(page, { responses: { getLeaderboard: { ok: true, period: 'month', month: '2026-03', entries: [zero('Arun'), zero('Hari'), zero('Jijo')] } } });
    const league = panel(page, 'history');
    await expect(league).toContainText('A fresh month, a clean slate');
    await expect(league.locator('.podium')).toHaveCount(0);
    await expect(league.locator('.league-rank')).toHaveText(['–', '–', '–']);
    await expect(league.locator('.league-stats').first()).toContainText('On time –');
    await expectHealthyLayout(page, 'league without points');

    await page.evaluate(() => {
      window.__mock.responses.getLeaderboard = { __network: true };
    });
    await league.getByRole('button', { name: 'All time' }).click();
    await expect(league).toContainText('Couldn’t load the league');
    await page.evaluate(() => {
      delete window.__mock.responses.getLeaderboard;
    });
    await league.getByRole('button', { name: 'Try again' }).click();
    await expect(league.locator('.podium-place')).toHaveCount(3);
    expect(problems.filter((p) => !/network/i.test(p))).toEqual([]);
  });
});

test.describe('Coming up rows', () => {
  test('the three turns are compact rows that need no sideways scrolling, and a row still opens the profile', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    const rows = page.locator('.member-card');
    await expect(rows).toHaveCount(3);
    const report = await page.evaluate(() => {
      const grid = document.querySelector('.member-grid');
      const boxes = Array.from(document.querySelectorAll('.member-card')).map((card) => card.getBoundingClientRect());
      return {
        scrollable: grid.scrollWidth > grid.clientWidth + 1,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        lefts: boxes.map((box) => Math.round(box.left)),
        heights: boxes.map((box) => Math.round(box.height)),
        stacked: boxes.every((box, index) => index === 0 || box.top >= boxes[index - 1].bottom - 1),
        inViewport: boxes.every((box) => box.right <= window.innerWidth + 1),
      };
    });
    expect(report.scrollable, 'the list does not scroll sideways').toBe(false);
    expect(report.pageOverflow).toBeLessThanOrEqual(0);
    expect(report.stacked, 'one row under the other at every width').toBe(true);
    expect(new Set(report.lefts).size, 'rows line up on one edge').toBe(1);
    expect(report.heights.every((height) => height >= 44), 'each row is a 44px target').toBe(true);
    expect(report.inViewport).toBe(true);
    await expect(page.locator('#panel-schedule .panel-title')).toHaveText('Schedule');
    await expectHealthyLayout(page, 'coming up');
    await shot(page, testInfo, 'coming-up');
    await rows.nth(0).click(); // the profile is still one tap away
    await expect(page.locator('#member-dialog').getByRole('heading', { name: 'Jijo' })).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test.describe('cleaning photos', () => {
  const CLEANED = { ok: true, completed_at: '2026-01-14T12:00:00.000Z', log_id: 'log-new' };
  // Puts a large, noisy picture (hard to compress) into a file input, as the camera or gallery would.
  const chooseBigPhoto = (page, input) => page.evaluate(async (id) => {
    const canvas = document.createElement('canvas');
    canvas.width = 3200;
    canvas.height = 2400;
    const context = canvas.getContext('2d');
    const image = context.createImageData(3200, 2400);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = Math.random() * 255;
      image.data[i + 1] = Math.random() * 255;
      image.data[i + 2] = Math.random() * 255;
      image.data[i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'big.jpg', { type: 'image/jpeg' }));
    const target = document.getElementById(id);
    target.files = transfer.files;
    target.dispatchEvent(new Event('change'));
    return blob.size;
  }, input);

  test('after a cleaning the photo is optional: a big picture is shrunk in the browser, previewed and uploaded within the limits', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, cleanResponse: CLEANED });
    await page.locator('.mark-button').click();
    await page.locator('#confirm-dialog').getByRole('button', { name: /Yes, it’s clean/ }).click();
    const prompt = page.locator('.photo-prompt');
    await expect(prompt).toContainText('Show off the shine?');
    await expect(page.locator('.notice-success')).toContainText('Nice work, Hari!');
    await expectHealthyLayout(page, 'photo offer');
    await shot(page, testInfo, 'photo-prompt');
    expect(await calls(page, 'attachCleaningPhoto'), 'nothing is uploaded unless asked for').toHaveLength(0);

    await prompt.getByRole('button', { name: 'Add photo' }).click();
    const dialog = page.locator('#photo-dialog');
    await expect(dialog.getByRole('button', { name: 'Take a photo' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Choose from gallery' })).toBeVisible();
    await shot(page, testInfo, 'photo-choose');
    const original = await chooseBigPhoto(page, 'photo-gallery');
    await expect(dialog.getByRole('button', { name: 'Upload photo' })).toBeVisible({ timeout: 20000 });
    const preview = dialog.locator('.photo-img');
    await expect(preview).toBeVisible();
    const shown = await preview.evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }));
    expect(Math.max(shown.w, shown.h), 'the longest edge is at most 1280').toBeLessThanOrEqual(1280);
    expect(original, 'the original really was big').toBeGreaterThan(1.5 * 1024 * 1024);
    await expectHealthyLayout(page, 'photo preview');
    await shot(page, testInfo, 'photo-preview');

    await dialog.getByRole('button', { name: 'Upload photo' }).click();
    await expect(dialog).toBeHidden();
    await expect(prompt).toHaveCount(0);
    const [call] = await calls(page, 'attachCleaningPhoto');
    expect(Object.keys(call.args[0]).sort()).toEqual(['log_id', 'photo', 'token']);
    const sent = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + base64;
      await image.decode();
      return { size: bytes.length, start: Array.from(bytes.slice(0, 3)), end: Array.from(bytes.slice(-2)), w: image.naturalWidth, h: image.naturalHeight };
    }, call.args[0].photo);
    expect(sent.size, 'at most 500 KB decoded').toBeLessThanOrEqual(500 * 1024);
    expect(sent.start).toEqual([0xff, 0xd8, 0xff]);
    expect(sent.end).toEqual([0xff, 0xd9]);
    expect(Math.max(sent.w, sent.h)).toBeLessThanOrEqual(1280);
    expect(call.args[0].log_id).toBe('log-new');
    await expect(page.locator('#current-turn')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('a failed upload leaves the cleaning alone and can be retried; Not now keeps the cleaning without a photo', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, cleanResponse: CLEANED, responses: { attachCleaningPhoto: { ok: false, error: { code: 'PHOTO_UPLOAD_FAILED', message: 'Secret detail' } } } });
    await page.locator('.mark-button').click();
    await page.locator('#confirm-dialog').getByRole('button', { name: /Yes, it’s clean/ }).click();
    await page.locator('.photo-prompt').getByRole('button', { name: 'Add photo' }).click();
    const dialog = page.locator('#photo-dialog');
    await chooseBigPhoto(page, 'photo-camera');
    await dialog.getByRole('button', { name: 'Upload photo' }).click({ timeout: 20000 });
    await expect(dialog.getByRole('alert')).toContainText('Your cleaning is safe and still counts');
    await expect(page.locator('body')).not.toContainText('Secret detail');
    await page.evaluate(() => {
      delete window.__mock.responses.attachCleaningPhoto;
    });
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog).toBeHidden();
    expect(await calls(page, 'attachCleaningPhoto')).toHaveLength(2);
    expect(await calls(page, 'markCleaned'), 'the cleaning was recorded once and never repeated').toHaveLength(1);

    const second = await openApp(page, { as: HARI, cleanResponse: CLEANED });
    await page.locator('.mark-button').click();
    await page.locator('#confirm-dialog').getByRole('button', { name: /Yes, it’s clean/ }).click();
    await page.locator('.photo-prompt').getByRole('button', { name: 'Not now' }).click();
    await expect(page.locator('.photo-prompt')).toHaveCount(0);
    expect(await calls(page, 'attachCleaningPhoto')).toHaveLength(0);
    expect(problems.concat(second.problems)).toEqual([]);
  });

  test('History marks photos and opens one on demand; the right to delete follows the server; profile gallery loads only when asked', async ({ page }, testInfo) => {
    const entry = (n, who, extra = {}) => ({
      log_id: 'log-' + n, roommate: { roommate_id: 'id-' + who, name: who }, weekend_starts_at: new Date(Date.now() - (10 + 7 * n) * 864e5).toISOString(), due_at: new Date(Date.now() - (8 + 7 * n) * 864e5).toISOString(),
      outcome: 'completed', completed_at: new Date(Date.now() - (9 + 7 * n) * 864e5).toISOString(), resolved_at: new Date(Date.now() - (9 + 7 * n) * 864e5).toISOString(), swapped: false, has_photo: false, can_add_photo: false, can_delete_photo: false, ...extra,
    });
    const history = { ok: true, range: '14d', page: 1, page_size: 25, total: 3, pages: 1, entries: [entry(1, 'Jijo', { has_photo: true, can_delete_photo: true }), entry(2, 'Hari', { can_add_photo: true }), entry(3, 'Arun')] };
    const { problems } = await openApp(page, { as: HARI, history });
    await tab(page, 'history').click();
    const rows = panel(page, 'history').locator('tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByRole('button', { name: 'Photo' })).toBeVisible();
    await expect(rows.nth(1).getByRole('button', { name: 'Add photo' })).toBeVisible();
    await expect(rows.nth(2).getByRole('button')).toHaveCount(0);
    await expectHealthyLayout(page, 'history with photos');
    await shot(page, testInfo, 'history-photos');
    expect(await calls(page, 'getCleaningPhoto'), 'listing History fetched no image').toHaveLength(0);

    await rows.nth(0).getByRole('button', { name: 'Photo' }).click();
    const dialog = page.locator('#photo-dialog');
    await expect(dialog.locator('.photo-img')).toBeVisible();
    expect(await dialog.locator('.photo-img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(dialog.getByRole('heading', { name: /^Jijo · / })).toBeVisible();
    await expectHealthyLayout(page, 'photo viewer');
    await shot(page, testInfo, 'photo-viewer');
    await dialog.getByRole('button', { name: 'Delete photo' }).click();
    await expect(dialog.getByRole('heading', { name: 'Delete this photo?' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(await calls(page, 'getCleaningPhoto')).toHaveLength(1);

    await page.locator('.tab[data-tab="schedule"]').click();
    await page.locator('.member-card').first().click();
    const profile = page.locator('#member-dialog');
    await expect(profile.getByRole('button', { name: /Show 2 photos/ })).toBeVisible();
    expect(await calls(page, 'getCleaningPhoto'), 'opening a profile fetched no image').toHaveLength(1);
    await profile.getByRole('button', { name: /Show 2 photos/ }).click();
    await expect(profile.locator('.photo-tile .photo-img')).toHaveCount(2);
    expect(await calls(page, 'getCleaningPhoto')).toHaveLength(3);
    await expectHealthyLayout(page, 'profile gallery');
    await shot(page, testInfo, 'photo-gallery');
    await profile.locator('.photo-tile').first().click();
    await expect(dialog.locator('.photo-img')).toBeVisible();
    expect(await calls(page, 'getCleaningPhoto'), 'a tapped tile reuses the loaded photo').toHaveLength(3);
    expect(problems).toEqual([]);
  });

  test('deleting a photo sends only the log, closes the viewer and refreshes History', async ({ page }) => {
    const history = { ok: true, range: '14d', page: 1, page_size: 25, total: 1, pages: 1, entries: [{ log_id: 'log-1', roommate: { roommate_id: 'id-Hari', name: 'Hari' }, weekend_starts_at: new Date(Date.now() - 12 * 864e5).toISOString(), due_at: new Date(Date.now() - 10 * 864e5).toISOString(), outcome: 'completed', completed_at: new Date(Date.now() - 11 * 864e5).toISOString(), resolved_at: new Date(Date.now() - 11 * 864e5).toISOString(), swapped: false, has_photo: true, can_add_photo: false, can_delete_photo: true }] };
    const { problems } = await openApp(page, { as: HARI, history });
    await tab(page, 'history').click();
    await panel(page, 'history').getByRole('button', { name: 'Photo' }).click();
    const dialog = page.locator('#photo-dialog');
    await dialog.getByRole('button', { name: 'Delete photo' }).click();
    await dialog.getByRole('button', { name: 'Delete photo' }).click();
    await expect(dialog).toBeHidden();
    expect((await calls(page, 'deleteCleaningPhoto')).map((call) => call.args)).toEqual([[{ token: 'token-Hari', log_id: 'log-1' }]]);
    await expect.poll(async () => (await calls(page, 'listCleaningHistory')).length).toBe(2);
    expect(problems).toEqual([]);
  });
});

test.describe('app shell fits the viewport', () => {
  const tallHistory = () => {
    const entry = (n) => ({
      log_id: 'log-' + n, roommate: { roommate_id: 'id-Jijo', name: 'Jijo' }, weekend_starts_at: new Date(Date.now() - (10 + 7 * n) * 864e5).toISOString(), due_at: new Date(Date.now() - (8 + 7 * n) * 864e5).toISOString(),
      outcome: 'completed', completed_at: new Date(Date.now() - (9 + 7 * n) * 864e5).toISOString(), resolved_at: new Date(Date.now() - (9 + 7 * n) * 864e5).toISOString(), swapped: false,
    });
    return { ok: true, range: '14d', page: 1, page_size: 25, total: 25, pages: 1, entries: Array.from({ length: 25 }, (_, i) => entry(i + 1)) };
  };

  test('the document never scrolls: the header and the section bar stay put and only the content moves', { tag: '@smoke' }, async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, history: tallHistory() });
    await tab(page, 'history').click();
    await expect(panel(page, 'history').locator('tbody tr')).toHaveCount(25);
    const measure = () => page.evaluate(() => {
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return [Math.round(r.top), Math.round(r.bottom)];
      };
      const doc = document.documentElement;
      const scroller = document.getElementById('scroll');
      return {
        header: box('.top'), bar: box('#tabs'), top: scroller.scrollTop, canScroll: scroller.scrollHeight > scroller.clientHeight,
        docScrollable: doc.scrollHeight > doc.clientHeight || document.body.scrollHeight > document.body.clientHeight || doc.scrollWidth > doc.clientWidth,
        windowY: window.scrollY, body: document.body.getBoundingClientRect().height, viewport: window.innerHeight,
      };
    });
    const before = await measure();
    expect(before.canScroll, 'the content is taller than the screen').toBe(true);
    expect(before.docScrollable).toBe(false);
    expect(Math.abs(before.body - before.viewport), 'the shell is exactly the viewport').toBeLessThanOrEqual(1);

    await page.evaluate(() => {
      document.getElementById('scroll').scrollTo(0, 400);
      window.scrollTo(0, 400); // the document itself has nowhere to go
    });
    const after = await measure();
    expect(after.top, 'the content scrolled').toBeGreaterThan(0);
    expect(after.windowY).toBe(0);
    expect(after.header, 'the header did not move').toEqual(before.header);
    expect(after.bar, 'the section bar did not move').toEqual(before.bar);
    await expectHealthyLayout(page, 'tall history');
    expect(problems).toEqual([]);
  });

  test('phone widths, short and tall screens, both themes: the header and the section bar stay, only the content scrolls, nothing overflows or scrolls twice', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, history: tallHistory() });
    await tab(page, 'history').click();
    await expect(panel(page, 'history').locator('tbody tr')).toHaveCount(25);
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const width of [320, 375, 390, 414, 430]) {
        for (const height of [480, 932]) {
          await page.setViewportSize({ width, height });
          const label = `${scheme} ${width}x${height}`;
          await expectHealthyLayout(page, label);
          const report = await page.evaluate(() => {
            const scroller = document.getElementById('scroll');
            const doc = document.documentElement;
            scroller.scrollTo(0, 99999);
            window.scrollTo(0, 400);
            const box = (selector) => document.querySelector(selector).getBoundingClientRect();
            // Anything inside the content that scrolls vertically on its own would trap a swipe (dialogs are separate layers).
            const nested = Array.from(document.querySelectorAll('#scroll *'))
              .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1 && !element.closest('dialog'))
              .map((element) => element.className || element.tagName);
            const result = {
              header: Math.round(box('.top').top), barBottom: Math.round(box('#tabs').bottom), height: window.innerHeight,
              moved: scroller.scrollTop > 0, windowY: window.scrollY, body: Math.round(document.body.getBoundingClientRect().height),
              sideways: Math.max(scroller.scrollWidth - scroller.clientWidth, doc.scrollWidth - doc.clientWidth), nested,
            };
            scroller.scrollTo(0, 0);
            return result;
          });
          expect(report.header, `${label}: the header stays at the top`).toBe(0);
          expect(report.barBottom, `${label}: the section bar stays at the bottom`).toBe(report.height);
          expect(report.body, `${label}: the shell is the viewport`).toBe(report.height);
          expect(report.moved, `${label}: the content scrolls`).toBe(true);
          expect(report.windowY, `${label}: the document does not`).toBe(0);
          expect(report.sideways, `${label}: no sideways scrolling`).toBeLessThanOrEqual(0);
          expect(report.nested, `${label}: no scrolling region inside the scrolling content`).toEqual([]);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('a phone keyboard that pans the visual viewport carries the shell with it, and a pinch zoom is not a keyboard', async ({ page }) => {
    await page.addInitScript(() => {
      const fake = Object.assign(new EventTarget(), { height: window.innerHeight, width: window.innerWidth, offsetTop: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true });
    });
    await openApp(page, { as: HARI });
    const shell = () => page.evaluate(() => {
      const top = (selector) => Math.round(document.querySelector(selector).getBoundingClientRect().top);
      const root = document.documentElement;
      return { keyboard: root.getAttribute('data-keyboard'), height: Math.round(document.body.getBoundingClientRect().height), header: top('.top'), bodyTop: top('body'), barShown: getComputedStyle(document.getElementById('tabs')).display !== 'none' };
    });
    const move = (change) => page.evaluate((patch) => {
      Object.assign(window.visualViewport, patch);
      window.visualViewport.dispatchEvent(new Event('resize'));
    }, change);
    const full = await page.evaluate(() => window.innerHeight);

    await move({ height: 300, offsetTop: 120 }); // the keyboard is up and the browser panned down to the field
    expect(await shell()).toEqual({ keyboard: 'open', height: 300, header: 120, bodyTop: 120, barShown: false });

    await move({ height: full, offsetTop: 0 });
    await expect.poll(shell, 'back in place once the short slide ends').toMatchObject({ keyboard: 'closed', height: full, header: 0, bodyTop: 0, barShown: true });

    await move({ height: 300, offsetTop: 0, scale: 2 }); // zoomed in
    expect(await shell()).toMatchObject({ keyboard: 'closed', height: full, header: 0, barShown: true });
  });

  test('the root, the body and every theme paint the page colour, so nothing white shows above or behind the app', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openApp(page, { as: HARI });
    const colours = () => page.evaluate(() => {
      const bg = (element) => getComputedStyle(element).backgroundColor;
      const token = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      const probe = document.createElement('i');
      probe.style.background = token;
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { html: bg(document.documentElement), body: bg(document.body), expected, scheme: getComputedStyle(document.documentElement).colorScheme };
    });
    for (const [choice, scheme, system] of [['dark', 'dark', 'dark'], ['light', 'light', 'dark'], ['system', 'dark', 'dark'], ['system', 'light', 'light']]) {
      await page.emulateMedia({ colorScheme: system });
      await page.locator('#profile-button').click();
      await page.locator(`#profile-dialog [data-choice="${choice}"]`).click();
      await page.keyboard.press('Escape');
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      await expect.poll(async () => (await colours()).body, `${choice}/${system}: body (after its short colour transition)`).toBe((await colours()).expected);
      const seen = await colours();
      expect(seen.html, `${choice}/${system}: root`).toBe(seen.expected);
      expect(seen.scheme).toBe(scheme);
      if (scheme === 'dark') expect(seen.html).not.toBe('rgb(255, 255, 255)');
    }
  });

  test('short screens: the content scrolls inside the shell, the sign-in button stays reachable, and tall dialogs scroll inside themselves', async ({ page }) => {
    await openApp(page, { as: null });
    await page.setViewportSize({ width: 320, height: 260 }); // roughly what is left above an open keyboard
    await page.locator('#sign-in-password').focus();
    await page.locator('.auth-submit').scrollIntoViewIfNeeded();
    const report = await page.evaluate(() => {
      const button = document.querySelector('.auth-submit').getBoundingClientRect();
      const doc = document.documentElement;
      return { inside: button.top >= 0 && button.bottom <= window.innerHeight, scrollable: doc.scrollHeight > doc.clientHeight, overflowX: doc.scrollWidth - doc.clientWidth, headerTop: document.querySelector('.top').getBoundingClientRect().top };
    });
    expect(report.inside, 'the Sign in button can be scrolled into view').toBe(true);
    expect(report.scrollable, 'the document did not scroll').toBe(false);
    expect(report.overflowX).toBeLessThanOrEqual(0);
    expect(report.headerTop).toBeGreaterThanOrEqual(0);

    await openApp(page, { as: HARI });
    await page.setViewportSize({ width: 320, height: 360 });
    await openSection(page, 'vacation');
    await panel(page, 'vacation').getByRole('button', { name: /Plan vacation/ }).click();
    const dialog = await page.evaluate(() => {
      const box = document.getElementById('vacation-dialog').getBoundingClientRect();
      const inner = document.querySelector('#vacation-dialog .dialog-scroll');
      return { fits: box.top >= 0 && box.bottom <= window.innerHeight, scrolls: inner.scrollHeight > inner.clientHeight, doc: document.documentElement.scrollHeight > document.documentElement.clientHeight };
    });
    expect(dialog.fits, 'the dialog stays inside the screen').toBe(true);
    expect(dialog.scrolls, 'and scrolls inside itself').toBe(true);
    expect(dialog.doc).toBe(false);
  });
});

test.describe('illustrated avatars', () => {
  test('a picked person is drawn the same way in Schedule, Profile and Leaderboard; older picks and initials still work; nothing is requested from outside', async ({ page }, testInfo) => {
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol.startsWith('http')) outside.push(request.url());
    });
    const { problems } = await openApp(page, { as: HARI, avatars: { 'id-Hari': 'fatima', 'id-Jijo': 'ben', 'id-Arun': 'sun' } });
    await expect(page.locator('#profile-button .avatar-art svg')).toHaveCount(1);
    const cards = page.locator('.member-card');
    await expect(cards.locator('.avatar-art svg')).toHaveCount(2); // Jijo and Hari are people; Arun keeps his older symbol
    await expect(cards.locator('.avatar.tone-1 svg.icon'), 'an older pick still draws').toHaveCount(1);
    await expectHealthyLayout(page, 'schedule with people');
    await shot(page, testInfo, 'people-schedule');

    await tab(page, 'history').click();
    await panel(page, 'history').getByRole('button', { name: 'Leaderboard' }).click();
    await expect(panel(page, 'history').locator('.avatar-art svg').first()).toBeVisible();
    await expectHealthyLayout(page, 'leaderboard with people');
    await shot(page, testInfo, 'people-leaderboard');

    // The picker offers fourteen people and the older symbols; one tap sends just the id.
    await tab(page, 'schedule').click();
    await cards.nth(2).click();
    const dialog = page.locator('#member-dialog');
    await dialog.getByRole('button', { name: 'Change avatar' }).click();
    await expect(dialog.locator('.avatar-choice')).toHaveCount(23);
    await expect(dialog.locator('.avatar-choice .avatar-art')).toHaveCount(14);
    await shot(page, testInfo, 'people-picker');
    await dialog.getByRole('button', { name: 'Ana', exact: true }).click();
    await expect(dialog).toContainText('Avatar updated.');
    expect((await calls(page, 'setMyAvatar')).map((call) => call.args)).toEqual([[{ token: 'token-Hari', avatar: 'ana' }]]);
    expect(outside, 'no request leaves the app').toEqual([]);
    expect(await page.locator('img').count(), 'no image elements: everything is inline SVG').toBe(0);
    expect(problems).toEqual([]);
  });
});

// Monitoring: a section of Manage household, ADMIN only

test.describe('monitoring', () => {
  const openMonitoring = async (page, mock = {}) => {
    const { problems } = await openApp(page, { as: HARI, ...mock });
    await openHousehold(page);
    await page.getByRole('button', { name: 'Monitoring', exact: true }).click();
    return problems;
  };

  test('shows requests, success rate, latency, errors, member activity and recent events, in both themes', async ({ page }, testInfo) => {
    const problems = await openMonitoring(page);
    const admin = panel(page, 'admin');
    await expect(admin.getByRole('heading', { name: 'Monitoring', exact: true })).toBeVisible();
    expect((await calls(page, 'adminMonitoringSummary'))[0].args[0]).toEqual({ token: 'token-Hari', range: '24h' });
    const stats = admin.locator('.stat');
    await expect(stats).toHaveCount(5);
    await expect(stats.nth(0)).toContainText('95%'); // Success rate and Errors lead
    await expect(stats.nth(1)).toContainText('2 server faults');
    await expect(stats.nth(2)).toContainText('120');
    await expect(stats.nth(3)).toContainText('180 ms');
    await expect(stats.nth(4)).toContainText('2.4 s');
    await expect(admin.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-expanded', 'false');
    await expect(admin.getByLabel('Operation', { exact: true })).toBeHidden();
    const boxes = await stats.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()).map((box) => ({ left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), height: Math.round(box.height) })));
    expect(boxes[0].top, 'Success rate and Errors share a row').toBe(boxes[1].top);
    expect(new Set([boxes[2].top, boxes[3].top, boxes[4].top]).size, 'the three quiet figures share a row below').toBe(1);
    expect(boxes[2].top).toBeGreaterThan(boxes[0].top + boxes[0].height - 1);
    expect(Math.abs((boxes[0].right - boxes[0].left) - (boxes[1].right - boxes[1].left)), 'the two cards are equally wide').toBeLessThanOrEqual(1);
    expect(boxes[4].right, 'the quiet row spans the width of the cards above it, give or take its padding').toBeLessThanOrEqual(boxes[1].right);
    // Neutral controls at 44px: the range chips, Filters, Refresh and the Household/Feedback/Monitoring switch.
    const targets = await admin.locator('.monitor-filters .chip, .monitor-filters .button-small, .segmented-quiet .segment, .monitor-actions .button-small').evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
    expect(targets.length, "three range chips, Filters, Refresh, three switch options, Run health checks").toBe(9);
    expect(Math.min(...targets), 'every Monitoring control is at least 44px tall').toBeGreaterThanOrEqual(44);
    // The operations table: six columns on wider screens; on phones each operation is a block with labelled figures and no sideways scroll.
    const ops = admin.locator('.monitor-ops');
    const wrap = await ops.evaluate((table) => ({ scroll: table.parentElement.scrollWidth, client: table.parentElement.clientWidth }));
    const labels = ops.locator('tbody tr').first().locator('.cell-label');
    if (page.viewportSize().width < 640) {
      expect(wrap.scroll, 'no sideways scroll on a phone').toBeLessThanOrEqual(wrap.client);
      await expect(labels).toHaveText(['Requests', 'Success', 'Errors', 'Average', 'Slowest']);
      await expect(labels.first()).toBeVisible();
    } else {
      await expect(labels.first()).toBeHidden();
      await expect(ops.locator('thead th')).toHaveCount(6);
    }
    const quality = admin.locator('.monitor-quality');
    await expect(quality, 'the notes are folded away at first').not.toHaveAttribute('open', '');
    await expect(quality.locator('summary')).toContainText('About these figures');
    await expect(quality).toContainText('Request figures are approximate');
    await quality.locator('summary').click();
    await expect(quality.locator('li').first()).toBeVisible();
    await quality.locator('summary').click();
    await expect(admin.getByRole('row', { name: /markCleaned 30 80% 6/ })).toBeVisible();
    await expect(admin.getByRole('row', { name: /Hari 80 5/ })).toBeVisible();
    await expect(admin.locator('.monitor-event').first()).toContainText('markCleaned');
    await expect(admin.locator('.monitor-event').first()).toContainText('Reference abcdef012345');
    await expectHealthyLayout(page, 'monitoring dark');
    await shot(page, testInfo, 'monitoring-dark');

    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectHealthyLayout(page, 'monitoring light');
    await shot(page, testInfo, 'monitoring-light');
    expect(problems).toEqual([]);
  });

  test('the filters and Refresh ask the server again; nothing refreshes by itself', async ({ page }) => {
    const problems = await openMonitoring(page);
    const admin = panel(page, 'admin');
    await admin.getByRole('button', { name: '7 days' }).click();
    await expect(admin.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
    await admin.getByRole('button', { name: 'Filters' }).click();
    await expect(admin.getByRole('button', { name: /^Filters/ })).toHaveAttribute('aria-expanded', 'true');
    await admin.getByLabel('Operation', { exact: true }).selectOption('markCleaned');
    await expect(admin.getByLabel('Operation', { exact: true })).toHaveValue('markCleaned');
    await admin.getByLabel('From (UTC day)').fill('2026-01-10');
    await admin.getByLabel('To (UTC day)').fill('2026-01-12');
    await admin.getByRole('button', { name: 'Refresh' }).click();
    const sent = (await calls(page, 'adminMonitoringSummary')).map((call) => call.args[0]);
    expect(sent).toEqual([
      { token: 'token-Hari', range: '24h' },
      { token: 'token-Hari', range: '7d' },
      { token: 'token-Hari', range: '7d', operation: 'markCleaned' },
      { token: 'token-Hari', from: '2026-01-10', operation: 'markCleaned' },
      { token: 'token-Hari', from: '2026-01-10', to: '2026-01-12', operation: 'markCleaned' },
      { token: 'token-Hari', from: '2026-01-10', to: '2026-01-12', operation: 'markCleaned' },
    ]);
    await page.waitForTimeout(500);
    expect((await calls(page, 'adminMonitoringSummary')).length, 'no polling').toBe(6);
    expect(await calls(page, 'adminHealthCheck')).toEqual([]);
    expect(problems).toEqual([]);
  });

  test('Run health checks groups configuration, live services and the monitoring pipeline', async ({ page }, testInfo) => {
    const problems = await openMonitoring(page);
    const admin = panel(page, 'admin');
    await admin.getByRole('button', { name: 'Run health checks' }).click();
    const groups = admin.locator('.health-group');
    await expect(groups).toHaveCount(3);
    await expect(groups.nth(0)).toContainText('Configuration');
    await expect(groups.nth(0)).toContainText('Telegram settings');
    await expect(groups.nth(1)).toContainText('Live services');
    await expect(groups.nth(1)).toContainText('PHOTO_NOT_CONFIGURED');
    await expect(groups.nth(1)).toContainText('Skipped');
    await expect(groups.nth(2)).toContainText('Monitoring pipeline');
    await expect(admin.locator('.health-overall')).toContainText('Failing');
    expect((await calls(page, 'adminHealthCheck'))[0].args[0]).toEqual({ token: 'token-Hari' });
    await expectHealthyLayout(page, 'health checks');
    await shot(page, testInfo, 'monitoring-health');
    expect(problems).toEqual([]);
  });

  test('a server fault shows its request reference; a missing monitoring Sheet shows no figures', async ({ page }) => {
    await openMonitoring(page, { responses: { adminMonitoringSummary: { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Server detail', request_id: 'abcdef012345' } } } });
    const admin = panel(page, 'admin');
    await expect(admin).toContainText('Couldn’t load monitoring');
    await expect(admin).toContainText('Reference: abcdef012345.');
    await expect(admin).not.toContainText('Server detail');

    const unset = await page.context().browser().newPage({ baseURL: page.url(), viewport: page.viewportSize() });
    await openApp(unset, { as: HARI, monitoring: { ok: true, generated_at: '2026-01-13T12:10:00.000Z', environment: 'DEV', window: { from: '2026-01-12T13:00:00.000Z', to: '2026-01-13T13:00:00.000Z' }, filter: { operation: '' }, operations_available: [], monitoring: { state: 'not_configured', code: '' }, quality: {}, totals: { calls: 0, errors: 0, faults: 0, success_rate: null, avg_ms: null, max_ms: null }, operations: [], members: [], events: [] } });
    await openHousehold(unset);
    await unset.getByRole('button', { name: 'Monitoring', exact: true }).click();
    await expect(panel(unset, 'admin')).toContainText('Monitoring isn’t set up yet');
    await expect(panel(unset, 'admin').locator('.stat')).toHaveCount(0);
    await unset.close();
  });
});

// Password recovery: signed out, three steps, then back to sign-in

test.describe('password recovery', () => {
  test('email, code and new password, then sign-in with a confirmation, in both themes', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: null });
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    await expect(page.getByLabel('Email', { exact: true })).toBeFocused();
    await shot(page, testInfo, 'reset-email-dark');
    await page.getByLabel('Email', { exact: true }).fill('Sam@Example.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
    await expect(page.locator('#auth-screen')).toContainText('If sam@example.com belongs to a ChoreNest account');
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await shot(page, testInfo, 'reset-code-light');
    await page.getByLabel('Code', { exact: true }).fill('123456');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await page.getByLabel('New password', { exact: true }).fill('a long new sentence 42');
    await page.getByLabel('Repeat new password').fill('a long new sentence 42');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    await expect(page.locator('#auth-screen .notice-success')).toContainText('Your password was changed');
    expect((await calls(page)).map((c) => [c.name, c.args[0]])).toEqual([
      ['requestPasswordReset', { email: 'sam@example.com' }],
      ['verifyPasswordReset', { email: 'sam@example.com', code: '123456' }],
      ['completePasswordReset', { email: 'sam@example.com', code: '123456', new_password: 'a long new sentence 42' }],
    ]);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/123456|sentence|sam@example/);
    expect(problems).toEqual([]);
  });

  test('a rejected code is explained and the code can be entered again', async ({ page }) => {
    await openApp(page, { as: null, responses: { verifyPasswordReset: { ok: false, error: { code: 'RESET_CODE_INVALID', message: 'x' } } } });
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.getByLabel('Email', { exact: true }).fill('sam@example.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByLabel('Code', { exact: true }).fill('000000');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('#auth-screen .form-error')).toContainText('That code isn’t right');
    await expect(page.getByLabel('Code', { exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
  });
});

// Feedback: the profile action, the report form, and the admin list

test.describe('feedback', () => {
  const menuFeedback = (page) => page.locator('#profile-dialog').getByRole('button', { name: 'Send feedback' });
  async function openReport(page) {
    await page.locator('#profile-button').click();
    await menuFeedback(page).click();
  }
  const feedbackItem = (id, extra = {}) => ({ feedback_id: id, category: 'bug', message: 'The list is empty', page: 'plans', app_version: '1.1.0-dev', status: 'open', created_at: '2026-01-12T09:00:00.000Z', resolved_at: null, author: { roommate_id: 'id-Jijo', name: 'Jijo', avatar: null }, ...extra });
  test('signed out users cannot access the feedback menu', async ({ page }) => {
    await openApp(page, { as: null });
    await expect(page.locator('#profile-button')).toBeHidden();
    await expect(menuFeedback(page)).toHaveCount(0);
  });

  for (const theme of ['dark', 'light']) {
    test('mobile navigation and profile feedback in ' + theme, async ({ page }) => {
      const { problems } = await openApp(page, { as: HARI, welcome: true });
      await expect(page.locator('#current-turn')).toBeVisible();
      if (theme === 'light') await page.locator('#theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('#feedback-button, .feedback-fab')).toHaveCount(0);

      const scroll = page.locator('#scroll');
      if (page.viewportSize().width < 760) {
        const offset = await scroll.evaluate((el) => {
          el.scrollTop = 90;
          return el.scrollTop;
        });
        expect(offset).toBeGreaterThan(0);
        await tab(page, 'schedule').click();
        await expect(scroll).toHaveJSProperty('scrollTop', offset);
      }
      for (const name of ['plans', 'history', 'schedule']) {
        await tab(page, name).click();
        await expect(scroll).toHaveJSProperty('scrollTop', 0);
        if (name === 'plans') {
          for (const section of ['swaps', 'vacation']) {
            const button = page.locator('[data-action="plans-section"][data-section="' + section + '"]');
            await button.press('Enter');
            await expect(button).toBeFocused();
            await expect(button).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('[data-action="plans-section"][aria-pressed="false"]')).toHaveCount(1);
          }
        }
        await page.locator('#profile-button').press('Enter');
        const action = menuFeedback(page);
        await expect(action).toBeVisible();
        expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await action.press('Enter');
        await expect(page.locator('#profile-dialog')).toBeHidden();
        await expect(page.locator('#feedback-dialog')).toContainText('Sent with the page (' + name[0].toUpperCase() + name.slice(1) + ')');
        await page.keyboard.press('Escape');
        await expect(page.locator('#profile-button')).toBeFocused();
      }
      expect(problems).toEqual([]);
    });
  }

  test('sending: pick a category, write, send; the page and version go with it; empty text is refused; a repeat is safe', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: 'Jijo' });
    await tab(page, 'plans').click();
    await openReport(page);
    const dialog = page.locator('#feedback-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^(Bug|Performance|Suggestion|Other)$/ })).toHaveText(['Bug', 'Performance', 'Suggestion', 'Other']);
    for (const segment of await dialog.locator('.segment').all()) expect((await segment.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect((await dialog.getByRole('button', { name: 'Send', exact: true }).boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(dialog).toContainText('Sent with the page (Plans) and the app version (');
    await shot(page, testInfo, 'feedback-form');

    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog.locator('.form-error')).toBeVisible();
    expect(await calls(page, 'submitFeedback')).toEqual([]);

    await dialog.getByRole('button', { name: 'Performance' }).click();
    await dialog.getByLabel('Your message').fill('The Plans tab is slow to open');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog).toContainText('Thank you');
    const sent = await calls(page, 'submitFeedback');
    expect(sent).toHaveLength(1);
    expect(sent[0].args[0]).toMatchObject({ token: 'token-Jijo', category: 'performance', message: 'The Plans tab is slow to open', page: 'plans' });
    expect(Object.keys(sent[0].args[0]).sort()).toEqual(['app_version', 'category', 'message', 'page', 'token']);
    expect(sent[0].args[0].app_version).toMatch(/^[A-Za-z0-9._-]{1,32}$/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    expect(problems).toEqual([]);
  });

  test('a failed send keeps the text so sending again is possible', async ({ page }) => {
    await openApp(page, { as: 'Jijo', responses: { submitFeedback: { ok: false, error: { code: 'FEEDBACK_RATE_LIMITED', message: 'x' } } } });
    await openReport(page);
    const dialog = page.locator('#feedback-dialog');
    await dialog.getByLabel('Your message').fill('Keep this text');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog.locator('.form-error')).toContainText('You’ve sent a lot of feedback');
    await expect(dialog.getByLabel('Your message')).toHaveValue('Keep this text');
  });

  test('an admin sees Open and Resolved feedback under Manage household and can resolve and reopen', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, feedback: [feedbackItem('f1'), feedbackItem('f2', { category: 'suggestion', message: 'Add a dark chart', status: 'resolved', resolved_at: '2026-01-13T09:00:00.000Z' })] });
    await openHousehold(page);
    const switcher = page.locator('.segment[data-action="admin-section"]');
    await expect(switcher).toHaveText(['Household', 'Feedback', 'Monitoring']);
    for (const button of await switcher.all()) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(36);
    await page.getByRole('button', { name: 'Feedback', exact: true }).click();
    await expect(page.getByRole('button', { name: /Open \(1\)/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Resolved \(1\)/ })).toBeVisible();
    await expect(page.locator('.feedback-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.feedback-table tbody tr')).toContainText('The list is empty');
    await expect(page.locator('.feedback-table tbody tr')).toContainText('Plans');
    await expect(page.locator('.feedback-table tbody tr')).toContainText('v1.1.0-dev');
    await expectHealthyLayout(page, 'admin feedback');
    await shot(page, testInfo, 'admin-feedback');

    await page.getByRole('button', { name: 'Mark resolved' }).click();
    await expect(page.getByText('Marked as resolved.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Open \(0\)/ })).toBeVisible();
    await page.getByRole('button', { name: /Resolved \(2\)/ }).click();
    await expect(page.locator('.feedback-table tbody tr')).toHaveCount(2);
    await page.getByRole('button', { name: 'Reopen' }).first().click();
    await expect(page.getByText('Reopened.')).toBeVisible();
    const changes = await calls(page, 'adminSetFeedbackStatus');
    expect(changes.map((call) => call.args[0])).toEqual([
      { token: 'token-Hari', feedback_id: 'f1', status: 'resolved' },
      expect.objectContaining({ token: 'token-Hari', status: 'open' }),
    ]);
    expect(problems).toEqual([]);
  });
});

// Help & Guide and the welcome card

test.describe('help and welcome', () => {
  const welcome = (page) => page.locator('#welcome-card');
  const help = (page) => page.locator('#help-dialog');
  const openHelp = async (page) => {
    await page.locator('#profile-button').click();
    await page.getByRole('button', { name: 'Help & Guide' }).click();
    await expect(help(page)).toBeVisible();
  };

  test('a first visit shows the welcome card in both themes; Got it removes it and it stays gone after a reload', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: 'Jijo', welcome: true });
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(welcome(page)).toBeVisible();
    await expect(welcome(page)).toContainText('Welcome to ChoreNest, Jijo.');
    await expect(welcome(page)).toContainText('Help & Guide');
    for (const button of await welcome(page).getByRole('button').all()) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    for (const theme of ['dark', 'light']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.locator('#theme-toggle').click();
      await expect(welcome(page)).toBeVisible();
      await expectHealthyLayout(page, `welcome ${theme}`);
      await shot(page, testInfo, `welcome-${theme}`);
    }
    await welcome(page).getByRole('button', { name: 'Got it' }).click();
    await expect(welcome(page)).toBeHidden();
    await expect.poll(async () => (await calls(page, 'dismissWelcome')).length).toBe(1);
    expect((await calls(page, 'dismissWelcome'))[0].args[0]).toEqual({ token: 'token-Jijo' });
    await page.reload();
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(welcome(page)).toBeHidden();
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('chorenest-welcome')))).toEqual([]);
    expect(problems).toEqual([]);
  });

  test('a member who dismissed the card on this device before it moved to the server is moved over and sees no card', async ({ page }) => {
    await openApp(page, { as: 'Jijo', welcome: true, seed: { 'chorenest-welcome:DEV:id-Jijo': 'dismissed' } });
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(welcome(page)).toBeHidden();
    await expect.poll(async () => (await calls(page, 'dismissWelcome')).length).toBe(1);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('chorenest-welcome:DEV:id-Jijo'))).toBeNull();
  });

  test('Open Help & Guide from the welcome card opens the guide and dismisses the card', async ({ page }) => {
    await openApp(page, { as: 'Jijo', welcome: true });
    await welcome(page).getByRole('button', { name: 'Open Help & Guide' }).click();
    await expect(help(page)).toBeVisible();
    await expect(welcome(page)).toBeHidden();
  });

  test('Help & Guide opens from the profile menu, folds eight topics at 44px and fits the screen in both themes', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await expect(page.locator('#current-turn')).toBeVisible();
    await expect(welcome(page)).toBeHidden();
    for (const theme of ['dark', 'light']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.locator('#theme-toggle').click();
      await openHelp(page);
      await expect(help(page).locator('summary')).toHaveText(['Schedule', 'Cleaning', 'Plans', 'History', 'Leaderboard', 'Rent', 'Profile', 'Feedback']);
      for (const summary of await help(page).locator('summary').all()) expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await expect(help(page).locator('details[open]')).toHaveCount(0);
      const topic = help(page).locator('details').nth(2);
      await topic.locator('summary').click();
      await expect(topic.locator('dd').first()).toBeVisible();
      await expect(topic).toContainText('Plan a vacation');
      const box = await help(page).boundingBox();
      const size = page.viewportSize();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect((box.x + box.width)).toBeLessThanOrEqual(size.width);
      expect((box.y + box.height)).toBeLessThanOrEqual(size.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await shot(page, testInfo, `help-${theme}`);
      await help(page).getByRole('button', { name: 'Close' }).click();
      await expect(help(page)).toBeHidden();
    }
    expect(problems).toEqual([]);
  });

  test('Escape closes the guide and the menu button still works afterwards', async ({ page }) => {
    await openApp(page, { as: 'Jijo' });
    await openHelp(page);
    await page.keyboard.press('Escape');
    await expect(help(page)).toBeHidden();
    await openHelp(page);
  });
});

// My Weekend: the signed-in roommate's turn first, then the household. Fixtures follow docs/BUSINESS_RULES.md: a turn
// opens Monday 00:00 Berlin and is due by the next Monday 00:00; in winter both are 23:00 UTC the evening before.

test.describe('my weekend', () => {
  const LONG = 'Maximiliana Grünewald-Okonkwo';
  const utc = (day) => new Date(Date.UTC(2026, 0, day, 23)).toISOString();
  const slot = (name, w, extra = {}) => ({
    rotation_id: `slot-${name}`, owner: person(name), assignee: person(name), swap_id: null, skipped: [], vacation_conflict_id: null,
    opens_at: utc(11 + 7 * w), weekend_starts_at: utc(16 + 7 * w), due_at: utc(18 + 7 * w), ...extra,
  });
  const week = (generatedAt, current, upcoming, roster = ['Arun', 'Hari', 'Jijo']) => ({ ok: true, environment: 'DEV', generated_at: generatedAt, current, upcoming, roommates: roster.map(person) });
  const TUE = '2026-01-13T11:00:00.000Z';
  const SAT = '2026-01-17T15:00:00.000Z';
  const awayFor = (now) => ({
    ok: true,
    vacations: [
      { vacation_id: 'v-arun', roommate_id: 'id-Arun', name: 'Arun', start_date: '2026-01-08T23:00:00.000Z', return_date: '2026-01-15T23:00:00.000Z', state: Date.parse(now) < Date.parse('2026-01-15T23:00:00.000Z') ? 'away' : 'returned', cancellable: false, weekends: [] },
      { vacation_id: 'v-jijo', roommate_id: 'id-Jijo', name: 'Jijo', start_date: '2026-01-26T23:00:00.000Z', return_date: '2026-01-30T23:00:00.000Z', state: 'upcoming', cancellable: true, weekends: [] },
    ],
  });
  const pending = week(TUE, { ...slot('Hari', 0), status: 'pending' }, [slot('Jijo', 1), slot('Arun', 2), slot('Hari', 3)]);
  const overdue = week(TUE, { ...slot('Hari', -1), status: 'overdue' }, [slot('Jijo', 0), slot('Arun', 1), slot('Hari', 2)]);
  const waiting = week(SAT, { ...slot('Jijo', 1), status: 'waiting' }, [slot('Arun', 2), slot('Hari', 3), slot('Jijo', 4)]);
  const before = week(SAT, { ...slot('Hari', 0), status: 'pending' }, [slot('Jijo', 1), slot('Arun', 2), slot('Hari', 3)]);
  const five = week(TUE, { ...slot(LONG, 0), status: 'pending' }, [slot('Arun', 1), slot('Hari', 2), slot('Jijo', 3)], ['Arun', 'Hari', 'Jijo', LONG, 'Sam']);
  const skipped = week(TUE, { ...slot('Hari', 0), status: 'pending' }, [slot('Jijo', 1, { vacation_conflict_id: 'v-jijo' }), slot('Arun', 2), slot('Hari', 3)]);
  // Each state: who is signed in, when, what the server answers, and what the first card must say.
  const STATES = {
    'own turn': { as: HARI, now: TUE, schedules: [pending], first: /^Your turn Pending 17–18 Jan Entire Home · due end of Sun 18 Jan/ },
    upcoming: { as: 'Jijo', now: TUE, schedules: [pending], first: /^Your next turn Forecast Sat 24 – Sun 25 Jan Entire Home · due end of Sun 25 Jan This date can move/ },
    'own overdue': { as: HARI, now: TUE, schedules: [overdue], first: /^Your turn is overdue Overdue 10–11 Jan Entire Home · was due end of Sun 11 Jan/ },
    'another roommate overdue': { as: 'Jijo', now: TUE, schedules: [overdue], first: /^Current turn Overdue Hari’s turn is overdue Entire Home · Sat 10 – Sun 11 Jan · was due end of Sun 11 Jan/ },
    waiting: { as: 'Jijo', now: SAT, schedules: [waiting], first: /^Your next turn Upcoming Sat 24 – Sun 25 Jan Entire Home · due end of Sun 25 Jan It opens Mon 19 Jan\.$/ },
    completed: { as: HARI, now: SAT, schedules: [before, waiting], complete: true, first: /^Your next turn Forecast Sat 7 – Sun 8 Feb/ },
    'outside the forecast': { as: 'Sam', now: TUE, schedules: [five], first: /^Your next turn Not in the forecast yet The schedule forecasts the current turn and the next 3\. Yours isn’t among them\.$/ },
    'skipped for vacation': { as: 'Jijo', now: TUE, schedules: [skipped], first: /^Your next turn Not in the forecast yet The schedule forecasts the current turn and the next 3\. Yours among them will be skipped while you’re away\.$/ },
  };

  async function openState(page, name) {
    const state = STATES[name];
    await page.clock.setFixedTime(new Date(state.now));
    const opened = await openApp(page, { as: state.as, scheduleResponses: state.schedules, vacationsResponse: awayFor(state.now) });
    await expect(page.locator('#current-turn')).toBeVisible();
    if (state.complete) {
      await page.locator('.mark-button').click();
      await page.getByRole('button', { name: /Yes, it’s clean/ }).click();
      await expect(page.locator('.notice-success')).toContainText('Nice work, Hari!');
    }
    return opened.problems;
  }
  const firstCard = (page) => page.locator('#app .layout > section').first();
  // The card's DOM text without its aria-hidden glyphs and avatar initials, whitespace collapsed (not what a screen reader announces).
  const cardText = (locator) => locator.evaluate((node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) parts.push(walker.currentNode.nodeValue.trim());
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ');
  });

  for (const name of Object.keys(STATES)) {
    test(`${name}: the first card, both themes, a healthy layout`, async ({ page }, testInfo) => {
      const problems = await openState(page, name);
      expect(await cardText(firstCard(page))).toMatch(STATES[name].first);
      // Phones are checked at both common heights; the other projects at their own size.
      const heights = testInfo.project.name === 'mobile-375' ? [667, 812] : [page.viewportSize().height];
      for (const height of heights) {
        await page.setViewportSize({ width: page.viewportSize().width, height });
        for (const theme of ['dark', 'light']) {
          if ((await page.locator('html').getAttribute('data-theme')) !== theme) await page.locator('#theme-toggle').click();
          await expectHealthyLayout(page, `${name} ${theme} ${height}`);
          await shot(page, testInfo, `my-weekend-${name.replace(/\s+/g, '-')}-${height}-${theme}`);
        }
      }
      expect(problems).toEqual([]);
    });
  }

  test('one yellow card at most: only your own open turn takes the hero, and only you carry the You tag', async ({ page }) => {
    await openState(page, 'upcoming');
    await expect(page.locator('.hero')).toHaveCount(0);
    await expect(page.locator('.step.is-you')).toHaveCount(1);
    await expect(page.locator('.member-card').filter({ has: page.locator('.step.is-you') })).toContainText('Jijo');
    await expect(page.locator('.mark-button')).toHaveCount(0);
    const order = await page.locator('#app .layout > section').evaluateAll((nodes) => nodes.map((node) => node.className));
    expect(order.slice(0, 2)).toEqual(['card mine-card', 'card current-card']);
  });

  test('another roommate’s overdue turn comes before your own card', async ({ page }) => {
    await openState(page, 'another roommate overdue');
    const order = await page.locator('#app .layout > section').evaluateAll((nodes) => nodes.map((node) => node.className));
    expect(order.slice(0, 2)).toEqual(['card current-card is-overdue', 'card mine-card']);
  });

  test('cleaning: Mark as cleaned confirms, sends only the turn, and the next roommate’s turn waits for Monday', { tag: '@smoke' }, async ({ page }) => {
    await openState(page, 'completed');
    const sent = await calls(page, 'markCleaned');
    expect(sent).toHaveLength(1);
    expect(sent[0].args).toEqual([{ token: 'token-Hari', rotation_id: 'slot-Hari', due_at: utc(18) }]);
    await expect(page.locator('#current-turn .name')).toHaveText('Jijo’s turn opens Mon 19 Jan');
    await expect(page.locator('.mark-button')).toHaveCount(0);
  });

  test('keyboard: Mark as cleaned comes before Coming up, with a focus ring, and Enter asks first', async ({ page }) => {
    await openState(page, 'own turn');
    const seen = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      seen.push(await page.evaluate(() => ({ action: document.activeElement.getAttribute('data-action'), outline: getComputedStyle(document.activeElement).outlineStyle })));
    }
    const mark = seen.findIndex((e) => e.action === 'mark-cleaned');
    expect(mark).toBeGreaterThan(-1);
    expect(seen.findIndex((e) => e.action === 'open-member')).toBeGreaterThan(mark);
    expect(seen[mark].outline).not.toBe('none');
    await page.locator('.mark-button').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#confirm-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#confirm-dialog')).toBeHidden();
    expect(await calls(page, 'markCleaned')).toHaveLength(0);
  });

  test('profile: your own Coming up card opens your profile, another opens theirs', async ({ page }) => {
    await openState(page, 'upcoming');
    await page.locator('.member-card').filter({ has: page.locator('.step.is-you') }).click();
    await expect(page.locator('#member-dialog')).toBeVisible();
    expect((await calls(page, 'getMemberProfile')).at(-1).args[0]).toMatchObject({ roommate_id: 'id-Jijo' });
    await page.keyboard.press('Escape');
    await page.locator('.member-card').nth(1).click();
    expect((await calls(page, 'getMemberProfile')).at(-1).args[0]).toMatchObject({ roommate_id: 'id-Arun' });
  });

  test('a long name and 200% text stay inside the schedule column', async ({ page }) => {
    await openState(page, 'outside the forecast');
    await expect(page.locator('#current-turn .name')).toHaveText(`${LONG}’s turn`);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const report = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clipped: Array.from(document.querySelectorAll('#app *')).filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length,
    }));
    expect(report.overflow).toBeLessThanOrEqual(0);
    expect(report.clipped).toBe(0); // the header is tracked separately: its DEV badge overlaps the theme button at 200%
  });
});

test.describe('rent', () => {
  const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit' }).format(new Date());
  const row = (n, extra = {}) => ({
    payment_id: `seed-${n}`, month: thisMonth(), amount_cents: 45000, comment: '', status: 'pending', created_at: new Date(Date.now() - 3600000).toISOString(),
    payer: { roommate_id: 'id-Hari', name: 'Hari', avatar: null }, ...extra,
  });
  const sam = { roommate_id: 'id-Sam', name: 'Sam', avatar: null };
  const rentNames = async (page) => (await callNames(page)).filter((name) => /RentPayment/.test(name));
  const reportDialog = (page) => page.locator('#rent-dialog');
  const openReport = async (page) => {
    await panel(page, 'rent').getByRole('button', { name: 'Report my rent' }).click();
    await expect(reportDialog(page)).toBeVisible();
    return reportDialog(page);
  };
  const showDetails = (page) => panel(page, 'rent').getByRole('button', { name: 'Payments and status' }).click();

  test('Rent is the fourth tab, loads once on its first visit and never polls', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, rentPayments: [row(1, { amount_cents: 45050, comment: 'March share' }), row(2, { amount_cents: 12000, status: 'acknowledged', acknowledged_at: new Date().toISOString() })] });
    await expect(page.locator('.tab')).toHaveText(['Schedule', 'Plans', 'History', 'Rent']);
    await tab(page, 'rent').click();
    await expect(panel(page, 'rent'), 'the month first: who confirmed, no amounts').toContainText('0 of 2 confirmed paid');
    await expect(panel(page, 'rent').locator('.rent-table tbody tr')).toHaveText([/Hari.*Not confirmed/, /Sam.*Not confirmed/]);
    await expect(panel(page, 'rent')).not.toContainText('€');
    await expect(panel(page, 'rent').getByRole('button', { name: 'Report my rent' })).toBeVisible();
    await showDetails(page);
    await expect(panel(page, 'rent').locator('.stat-value'), 'one total: reported and legacy acknowledged').toHaveText(['€570.50']);
    await expect(panel(page, 'rent').locator('.rent-item')).toHaveCount(2);
    await expect(panel(page, 'rent')).toContainText('March share');
    await expect(panel(page, 'rent').locator('.segmented')).toHaveCount(0);
    expect((await calls(page, 'listRentPayments'))[0].args[0]).toEqual({ token: 'token-Hari' });
    expect(await callNames(page).then((names) => names.filter((name) => name === 'getRentOverview')), 'the overview is asked for once').toEqual(['getRentOverview']);
    await expectHealthyLayout(page, 'rent');
    await shot(page, testInfo, 'rent');
    await panel(page, 'rent').locator('#rent-prev').click();
    await panel(page, 'rent').locator('#rent-next').click();
    await tab(page, 'schedule').click();
    await tab(page, 'rent').click();
    await page.waitForTimeout(1200);
    expect(await rentNames(page), 'one request in total').toEqual(['listRentPayments']);
    expect(problems).toEqual([]);
  });

  test('a payment is sent with whole cents, shows as reported and can be cancelled', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI });
    await tab(page, 'rent').click();
    await showDetails(page);
    await expect(panel(page, 'rent')).toContainText('Nothing sent yet');
    const form = await openReport(page);
    await form.locator('#rent-amount').fill('450,50');
    await form.locator('#rent-comment').fill('Rent share');
    await expect(form.locator('#rent-paid-full'), 'a payment alone is not a settlement').not.toBeChecked();
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(reportDialog(page)).toBeHidden();
    await expect(panel(page, 'rent').getByText('Payment reported')).toBeVisible();
    await expect(panel(page, 'rent').locator('.rent-item')).toHaveCount(1);
    await expect(panel(page, 'rent').locator('.rent-item')).toContainText('€450.50');
    await expect(panel(page, 'rent').locator('.rent-item .badge')).toHaveText('Reported');
    await expect(panel(page, 'rent').locator('.stat-value')).toHaveText(['€450.50']);
    expect((await calls(page, 'submitRentPayment'))[0].args[0]).toMatchObject({ token: 'token-Hari', amount_cents: 45050, comment: 'Rent share' });
    expect(await callNames(page).then((names) => names.filter((name) => name === 'setRentStatus')), 'a payment alone never settles the month').toEqual([]);
    await expectHealthyLayout(page, 'rent after sending');
    await shot(page, testInfo, 'rent-sent');

    await panel(page, 'rent').getByRole('button', { name: /Cancel payment of €450\.50/ }).click();
    await expect(panel(page, 'rent').locator('.rent-item .badge')).toHaveText('Cancelled');
    await expect(panel(page, 'rent').locator('.stat-value')).toHaveText(['€0.00']);
    await expect(panel(page, 'rent').getByRole('button', { name: /Cancel payment/ })).toHaveCount(0);
    expect(await rentNames(page)).toEqual(['listRentPayments', 'submitRentPayment', 'cancelRentPayment']);
    expect(problems).toEqual([]);
  });

  test('a payment older than 24 hours and a legacy acknowledged one offer no cancel', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, rentPayments: [row(1, { created_at: new Date(Date.now() - 25 * 3600000).toISOString() }), row(2, { status: 'acknowledged', acknowledged_at: new Date().toISOString() })] });
    await tab(page, 'rent').click();
    await showDetails(page);
    await expect(panel(page, 'rent').locator('.rent-item .badge')).toHaveText(['Reported', 'Acknowledged']);
    await expect(panel(page, 'rent').getByRole('button', { name: /Cancel payment/ })).toHaveCount(0);
    await expect(panel(page, 'rent').locator('.stat-value')).toHaveText(['€900.00']);
    expect(problems).toEqual([]);
  });

  test('a wrong amount is explained and the draft stays', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI });
    await tab(page, 'rent').click();
    const form = await openReport(page);
    await form.locator('#rent-amount').fill('12.345');
    await form.locator('#rent-comment').fill('keep me');
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(form.locator('.form-error')).toContainText('Enter an amount from 0.01 to 10,000.00 euros');
    await expect(form.locator('#rent-amount')).toBeFocused();
    await expect(form.locator('#rent-amount')).toHaveValue('12.345');
    await expect(form.locator('#rent-comment')).toHaveValue('keep me');
    expect(await rentNames(page), 'nothing was sent').toEqual(['listRentPayments']);
    expect(problems).toEqual([]);
  });

  test('a member never sees other payments or the household overview', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, rentPayments: [row(1), row(2, { payer: sam, amount_cents: 31337 })] });
    await tab(page, 'rent').click();
    await showDetails(page);
    await expect(panel(page, 'rent').locator('.rent-item')).toHaveCount(1);
    await expect(panel(page, 'rent')).not.toContainText('313.37');
    await expect(panel(page, 'rent')).not.toContainText('Household');
    expect(problems).toEqual([]);
  });

  test('the collecting admin sees the household’s payments read only, with one total', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, rentCollector: true, rentPayments: [row(1, { payer: sam, amount_cents: 52000, comment: 'Rent <b>March</b>' }), row(2, { payer: sam, amount_cents: 1000, status: 'acknowledged', acknowledged_at: new Date().toISOString() }), row(3, { payer: sam, amount_cents: 7000, status: 'cancelled', cancelled_at: new Date().toISOString() })] });
    await tab(page, 'rent').click();
    await expect(panel(page, 'rent').locator('.segment')).toHaveText(['My rent', 'Household', 'Status']);
    await expect(panel(page, 'rent'), 'the month overview shows names only').not.toContainText('€');
    await panel(page, 'rent').locator('.segment', { hasText: 'Household' }).click();
    await expect(panel(page, 'rent').locator('.stat-value'), 'cancelled is left out').toHaveText(['€530.00']);
    await expect(panel(page, 'rent').locator('.rent-item')).toHaveCount(3);
    await expect(panel(page, 'rent').locator('.rent-item .badge')).toHaveText(['Reported', 'Acknowledged', 'Cancelled']);
    await expect(panel(page, 'rent')).toContainText('Rent <b>March</b>');
    await expect(panel(page, 'rent').locator('.rent-item button')).toHaveCount(0);
    await expectHealthyLayout(page, 'rent household');
    await shot(page, testInfo, 'rent-household');
    expect(await rentNames(page), 'switching sections asks for nothing more').toEqual(['listRentPayments']);
    expect(problems).toEqual([]);
  });

  test('a lost answer and a reload keep the key, so the retry is stored once', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, responses: { submitRentPayment: { __network: true } } });
    await tab(page, 'rent').click();
    const form = await openReport(page);
    await form.locator('#rent-amount').fill('300');
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(panel(page, 'rent')).toContainText('Your last payment wasn’t saved. You can send it again.');
    const first = (await calls(page, 'submitRentPayment'))[0].args[0].submission_id;
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    await expect.poll(async () => (await calls(page, 'listRentPayments')).at(-1).args[0].submission_id, 'reconciled with the same key').toBe(first);
    await expect(reportDialog(page).locator('#rent-amount'), 'the draft stays').toHaveValue('300');
    await page.reload();
    await tab(page, 'rent').click();
    await expect.poll(async () => (await calls(page, 'listRentPayments')).at(-1)?.args[0].submission_id, 'the key survives a reload').toBe(first);
    expect(problems).toEqual([]);
  });

  const inDays = (days) => new Date(Date.now() + days * 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const statusNames = async (page) => (await callNames(page)).filter((name) => /RentStatus/.test(name));

  for (const theme of ['light', 'dark']) {
    test(`a member updates the rent status, pauses until a date and resumes (${theme})`, async ({ page }, testInfo) => {
      const { problems } = await openApp(page, { as: HARI, seed: { 'chorenest-theme': theme } });
      await tab(page, 'rent').click();
      await showDetails(page);
      const card = panel(page, 'rent').locator('.rent-status');
      await expect(card).toContainText('Update needed');
      await expect(card).toContainText('Reminders on');
      await expect(card).toContainText('a payment alone never does');
      await expect(card.getByRole('button', { name: 'Resume reminders' })).toHaveCount(0);
      expect(await statusNames(page), 'asked for after the payments, once').toEqual(['listRentStatuses']);

      await card.getByRole('button', { name: 'Update rent status' }).click();
      await expect(card.getByRole('button', { name: 'Paid in full' })).toBeFocused();
      await expect(card.locator('.chip')).toHaveText(['Paid in full', 'Later arrangement', 'Personal circumstances', 'Settling with the landlord', 'Rent handled']);
      await card.getByRole('button', { name: 'Later arrangement' }).click();
      await card.getByRole('button', { name: 'Until a date' }).click();
      const date = inDays(10);
      await card.locator('#rent-status-date').fill(date);
      await card.locator('#rent-status-comment').fill('Paying on the 28th');
      for (const control of await card.locator('button, input').all()) expect((await control.boundingBox()).height, 'a touch target of at least 44px').toBeGreaterThanOrEqual(43.5);
      await expectHealthyLayout(page, `rent status form ${theme}`);
      await shot(page, testInfo, `rent-status-form-${theme}`);

      await card.getByRole('button', { name: 'Save status' }).click();
      await expect(card).toContainText('Status saved.');
      await expect(card).toContainText('Later arrangement');
      await expect(card).toContainText('Reminders paused until');
      await expect(card).toContainText('Paying on the 28th');
      await expect(card.getByRole('button', { name: 'Update rent status' })).toBeFocused();
      const sent = (await calls(page, 'setRentStatus'))[0].args[0];
      expect(sent).toMatchObject({ token: 'token-Hari', status: 'later_arrangement', pause_until: date, comment: 'Paying on the 28th' });
      expect(Object.keys(sent).sort(), 'no roommate id').toEqual(['comment', 'month', 'pause_until', 'status', 'token']);
      await expectHealthyLayout(page, `rent status saved ${theme}`);
      await shot(page, testInfo, `rent-status-saved-${theme}`);

      await card.getByRole('button', { name: 'Resume reminders' }).click();
      await expect(card).toContainText('Reminders are on again.');
      await expect(card).toContainText('Update needed');
      expect(await rentNames(page), 'a status never touches payments').toEqual(['listRentPayments']);
      expect(problems).toEqual([]);
    });
  }

  test('a failed status save keeps the form and the next load shows what is stored', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, responses: { setRentStatus: { __network: true } } });
    await tab(page, 'rent').click();
    await showDetails(page);
    const card = panel(page, 'rent').locator('.rent-status');
    await card.getByRole('button', { name: 'Update rent status' }).click();
    await card.getByRole('button', { name: 'Rent handled' }).click();
    await card.locator('#rent-status-comment').fill('keep me');
    await card.getByRole('button', { name: 'Save status' }).click();
    await expect(card.locator('.form-error')).toContainText('We couldn’t confirm that was saved');
    await expect(card.locator('#rent-status-comment')).toHaveValue('keep me');
    await expect(card.getByRole('button', { name: 'Rent handled' })).toHaveAttribute('aria-pressed', 'true');
    expect(problems).toEqual([]);
  });

  test('the collecting admin sees each roommate’s status with pause dates and comments, read only', async ({ page }, testInfo) => {
    const month = thisMonth();
    const { problems } = await openApp(page, {
      as: HARI, rentCollector: true, seed: { 'chorenest-theme': 'dark' }, rentPayments: [row(1, { payer: sam })],
      rentStatuses: { ['id-Sam|' + month]: { status: 'later_arrangement', pause_until: inDays(20), comment: 'Paying <b>later</b>', updated_at: new Date().toISOString() } },
    });
    await tab(page, 'rent').click();
    await panel(page, 'rent').locator('.segment', { hasText: 'Status' }).click();
    const items = panel(page, 'rent').locator('.rent-item');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('Update needed');
    await expect(items.nth(1)).toContainText('Sam');
    await expect(items.nth(1)).toContainText('Later arrangement');
    await expect(items.nth(1)).toContainText('Reminders paused until');
    await expect(items.nth(1)).toContainText('Paying <b>later</b>');
    await expect(panel(page, 'rent').getByRole('button', { name: /Update rent status|Resume/ })).toHaveCount(0);
    await expect(panel(page, 'rent')).toContainText('Payments are under Household');
    await expectHealthyLayout(page, 'rent status board');
    await shot(page, testInfo, 'rent-status-board');
    expect(await statusNames(page), 'switching sections asks for nothing more').toEqual(['listRentStatuses']);
    expect(problems).toEqual([]);
  });

  test('both themes keep every control reachable at the phone width', async ({ page }) => {
    const { problems } = await openApp(page, { as: HARI, rentCollector: true, seed: { 'chorenest-theme': 'light' }, rentPayments: [row(1, { payer: sam })] });
    await tab(page, 'rent').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectHealthyLayout(page, 'rent light');
    for (const control of await panel(page, 'rent').locator('button, input').all()) {
      const box = await control.boundingBox();
      expect(box.height, 'a touch target of at least 44px').toBeGreaterThanOrEqual(43.5);
    }
    expect(problems).toEqual([]);
  });
});

// Telegram connection step, invitation links and settling the rent month

test.describe('telegram step and invitation link', () => {
  const noTelegram = { roommate_id: 'id-Jijo', name: 'Jijo', role: 'ROOMMATE', must_change_password: false, telegram_required: true, telegram_connected: false };

  test('without a verified chat the app stays closed; Help and Sign out work, and Start opens the app', { tag: '@smoke' }, async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: 'Jijo', viewer: noTelegram });
    await expect(page.getByRole('heading', { name: 'Connect Telegram' })).toBeVisible();
    await expect(page.locator('#tabs')).toBeHidden();
    await expect(page.locator('#main-content')).toBeHidden();
    await expectHealthyAuthLayout(page, 'telegram step');
    await shot(page, testInfo, 'telegram-step');
    await page.locator('#auth-screen').getByRole('button', { name: 'Help & Guide' }).click();
    await expect(page.locator('#help-dialog')).toBeVisible();
    await page.locator('#help-dialog').getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Get my connection link' }).click();
    await expect(page.getByRole('button', { name: 'Open Telegram' })).toBeVisible();
    expect((await calls(page, 'startTelegramPairing'))[0].args[0]).toEqual({ token: 'token-Jijo' });
    await page.getByRole('button', { name: 'Copy /start command' }).click();
    await expect(page.getByText(/Copied\.|Copying isn’t allowed here/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Get a new link' })).toBeVisible();
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByText('Not connected yet')).toBeVisible();
    await page.evaluate(() => { window.__mock.telegramStatus = 'code'; });
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.locator('#telegram-code')).toBeFocused();
    await expect(page.locator('#tabs')).toBeHidden();
    await page.locator('#telegram-code').fill('000000');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('That code isn’t right')).toBeVisible();
    await expect(page.locator('#tabs')).toBeHidden();
    await page.locator('#telegram-code').fill('123456');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.locator('#tabs')).toBeVisible();
    await expect(page.locator('#current-turn')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('Sign out is reachable from the Telegram step', async ({ page }) => {
    const { problems } = await openApp(page, { as: 'Jijo', viewer: noTelegram });
    await page.locator('#auth-screen').getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome home' })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('an invitation link opens sign-up with the code filled in', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: null, query: '?invite=Hq4mT7pWx2KcN9rB' });
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.locator('#register-code')).toHaveValue('Hq4mT7pWx2KcN9rB');
    await expect(page.locator('#register-email')).toBeFocused();
    await expectHealthyAuthLayout(page, 'invitation link');
    await shot(page, testInfo, 'invitation-link');
    expect(problems).toEqual([]);
  });
});

test.describe('rent month settled by the member', () => {
  test('ticking "completes my rent" marks the member paid in the overview; a partial payment does not', async ({ page }, testInfo) => {
    const { problems } = await openApp(page, { as: HARI, seed: { 'chorenest-theme': 'dark' } });
    await tab(page, 'rent').click();
    const rent = panel(page, 'rent');
    await expect(rent).toContainText('0 of 2 confirmed paid');
    const dialog = page.locator('#rent-dialog');
    await rent.getByRole('button', { name: 'Report my rent' }).click();
    await dialog.locator('#rent-amount').fill('200');
    await dialog.getByRole('button', { name: 'Send' }).click();
    await expect(dialog).toBeHidden();
    await expect(rent).toContainText('0 of 2 confirmed paid');

    await rent.getByRole('button', { name: 'Report my rent' }).click();
    await dialog.locator('#rent-amount').fill('250');
    await dialog.getByText('This completes my rent for the month').click();
    await expectHealthyLayout(page, 'rent dialog');
    await shot(page, testInfo, 'rent-dialog');
    await dialog.getByRole('button', { name: 'Send' }).click();
    await expect(rent).toContainText('1 of 2 confirmed paid');
    await expect(rent.locator('.rent-table tbody tr').first()).toContainText('Paid');
    await expectHealthyLayout(page, 'rent overview paid');
    await shot(page, testInfo, 'rent-overview');
    const statuses = await calls(page, 'setRentStatus');
    expect(statuses.map((call) => call.args[0].status), 'only the explicit tick writes a status').toEqual(['paid']);
    expect(problems).toEqual([]);
  });
});
