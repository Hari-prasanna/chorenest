# ChoreNest frontend

These notes describe the local [frontend](../src/frontend/) from source inspection. [Business rules](BUSINESS_RULES.md) govern behaviour.

## Logo
The logo keeps its own colours with no plate behind it. Dark adds a soft light edge (`--logo-lift`) so the brown does not sink into the surface; Light adds nothing. The full logo heads the sign-in card only. The compact symbol replaces the old house tile in the header, at the same 32px size, beside the live "ChoreNest" text. No other screen carries it. On phones up to 760px tall the sign-in logo is smaller and the card tighter, so "Have an invitation?" stays on the first screen. Both images are inlined as WebP in [Brand.html](../src/frontend/Brand.html) because Apps Script has no static files; the README and favicon copies are in `docs/brand/`.

## Reading the schedule

[ScheduleView.html](../src/frontend/ScheduleView.html) puts the signed-in roommate's responsibility first, then the household.

- **Your open turn** is the only full yellow card: "Your turn", the weekend as the largest text, the task and due day, and Mark as cleaned. Coral marks it overdue.
- **Your next turn** when it is not open is a plain card with a yellow edge. A turn from Coming up shows explicit dates, a Forecast badge and a line saying the date can move if an earlier turn runs late or a vacation or swap is added. Your current turn that has not opened yet says when it opens and carries no Forecast badge. When your turn is not among the forecast turns, the card says so and names how many turns are shown, without guessing a date.
- **The current turn** of someone else is a plain card headed by its status: "Hari’s turn", "Hari’s turn is overdue" or "Jijo’s turn opens Mon 19 Jan". An overdue one uses the soft danger colours with a coral edge and comes before your own card, because it blocks the household.
- **Coming up** lists the next turns. Your own carry a yellow "You" tag; every card still opens that roommate's profile.

The card for the current turn always has `id="current-turn"`. Status badges always carry text, so status never depends on colour alone. A roommate missing from the roster sees only the household cards.

## Shared styles

[Styles.html](../src/frontend/Styles.html) defines the theme tokens and shared classes. Views combine classes such as `.card.hero` and `.button.button-quiet` and use `data-action` for interactions handled in [App.html](../src/frontend/App.html).

- The system sans-serif scale runs from `--fs-xs` (0.75rem) to `--fs-hero` (1.75–2.375rem). Spacing tokens run from 4 to 24px in 4px steps. Buttons use `--tap` (44px) as their base minimum height.
- The default button uses warm yellow with dark text. The current-turn action uses a dark background with yellow text. Success, warning and danger have separate background and text pairs.
- [Frontend tests](../test/frontend.test.js) check that colours stay in theme tokens and that the interface avoids decorative emoji.
- [Theme.html](../src/frontend/Theme.html) applies the saved Light, Dark or System choice before paint. First visits default to Dark.

## Layout and interaction

Tabs sit at the bottom of the phone screen. At 480px, paired dialog actions can sit side by side. At 760px, tabs return to normal flow and page gutters centre the content around a 712px column.

At 639px and below, the [Monitoring](../src/frontend/MonitoringView.html) operations table keeps its headers available to assistive technology and displays each row as a labelled grid.

Shared controls have `:focus-visible` styles. CSS responds to reduced-motion preferences. Escape normally closes the photo dialog, except during processing or upload.

## Rent

[RentView.html](../src/frontend/RentView.html) is the fourth tab. It reuses the stat cards, badges, segmented control and form styles; the only Rent-specific classes are the month switch and the payment list.

- My rent: a month switch limited to 24 months back and 12 ahead, one total card ("Reported for" the month: your own reported and earlier acknowledged payments, cancelled ones left out), the payment form, the month's payments newest first, then the status card, because a status is a setting and the payment is the task. Only the form heading names the month; the switch above already does. A payment has Cancel payment for 24 hours after it was sent.
- Household: shown only to the collecting admin, as the second segment. The month's payments from everyone, with payer, amount, status and comment, under one total that leaves out cancelled ones. Read only: no buttons.
- Amounts are whole cents end to end. The field accepts `450`, `450.5` or `450,50`, and a rejected amount keeps the draft. Totals and the list come from one request when the tab is first opened; adding and cancelling update the list from the server's answer.
- The page flags (`can_cancel`, `is_collector`) decide which buttons exist. The browser never sends a roommate ID.

## Feedback

The schedule shows a loading label and skeletons. Its `renderNotice` helper escapes text, uses `role="alert"` for errors and `role="status"` for other notices, including success.

## History

The range chips use short labels (14 days, 30 days, 90 days, All time) so they share one row on a phone. Download CSV is occasional, so it is a quiet button below the list and appears only when there is something to download. A list that hides its table header on phones also hides the first row's top border, so the card edge is the only top line.

## Choosing button weight

Yellow marks the one action that moves the task on (Send payment, Create account, Mark as cleaned). Repeatable or rare actions, such as New temporary password, are quiet buttons. A badge that repeats the active filter or group heading is left out.
