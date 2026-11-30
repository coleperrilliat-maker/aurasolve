## Account UI correction — November 29, 2026

- Restored the original centered account panel, header, white background, typography, copy, and gradient button from the existing site. Removed the dashboard/sidebar redesign.
- Colleges and editable sample reviews appear below the original account panel, using the homepage's existing logo and review styles. No global website styles were changed.
- Browser checked desktop and 390px mobile layouts, no horizontal overflow, carousel pause/resume, and no console errors.
- `node --test tests/account-ui.test.js tests/account-flow.test.js`: 2 passed. Existing session, checkout-state, and billing-button recovery fixes remain in place.
- Website-only correction; extension package is unchanged.

## Account dashboard update — November 29, 2026

- Added a responsive account/setup layout, an eight-college carousel with pause/resume and reduced-motion handling, three clearly labeled sample grade-improvement reviews, and setup/billing FAQs.
- Review copy and college entries are editable in `docs/account-content.js`.
- Browser verified desktop and mobile layouts (no horizontal overflow), all college images, carousel pause/resume, FAQ expansion, and recovery after the mock billing portal fails. No console errors were observed.
- `node --test tests/account-ui.test.js tests/account-flow.test.js`: 2 passed. Covers completed checkout cleanup, billing click deduplication, button recovery, stale/cached-page refresh, offline retry, and account changes during an in-flight request.
- Website-only update; extension package is unchanged.

# Verification — AuraSolve 1.21.39

Release checked November 29, 2026 (America/Chicago).

- `npm test`: **235 passed, 0 failed**.
- `npm run check`: passed. Checkout and worker syntax rechecked after the final fixes.
- Built `dist/releases/1.21.39/AuraSolve-extension.zip`; the separate output preserves an existing unpacked build.
- Browser checks used the real website and popup UI with local test accounts: paid users go directly from Get started or /login to /account; unpaid users go to /pay; checkout failures show retry; signed-out extension controls are blurred and inert; paid accounts unlock; signing out locks immediately; connection failures stay locked.
- Regression coverage includes stale session responses, duplicate sign-in requests, abandoned login tabs, failed handoffs, session-bound return URLs, Google return-state preservation, CSRF checks, and server/worker enforcement before solving or mutating a page.
- Checkout regression: Stripe owns required billing fields; no unsupplied name/email/phone is forced to `never`. Wallet confirmation forwards its event, the live total is displayed, declines allow retry, and concurrent confirmation is blocked.
- No real card was charged during these checks. Live payment completion and any bank authentication still require the customer's confirmation.

For local UI checks: `node scripts/auth-preview-server.js`, then open `http://127.0.0.1:4325/preview`. This server binds only to loopback and uses fake billing services; its test-account routes are not part of the production server.

Stripe references: https://docs.stripe.com/js/custom_checkout/create_payment_element and https://docs.stripe.com/js/custom_checkout/confirm

---

# Verification — AuraSolve 1.0.1

Build date: 2026-10-11 UTC.

- `npm test`: **23 passed, 0 failed** (Node.js 24.16.0).
- `npm run check`: **passed** — JavaScript syntax and manifest entry-file existence.
- Tests use DOM doubles and mocked Chrome/OpenAI interfaces, not real browser sessions.
- Policy cases: positive practice indicators, negative grading indicators, unknown status, blocked child-frame context, consent page binding and expiry.
- Solution cases: valid fields, forbidden targets, duplicate targets, graph bounds, dropdown values, drop destinations, incomplete API responses, missing key.
- Action cases: native setter/input/change events, changed question, grading appeared, incomplete plan, hidden page, complete submission.
- Worker cases: required consent, apply once, Stop invalidates pending plans, practice recheck before mutation, changed snapshot rejection.

## Live read-only inspection for 1.0.1

Inspected the user's Chrome Pearson player without changing any answer. The prompt and eight native radio choices were inside `xl_player_layout_TopBottomLayout_0`, nested beneath the Question Viewer and `activityFrame` frames. Added that layout family to question detection. The open activity was labeled “Chapter 1 Pre-Test” with points possible, so practice-only filling/submission was not attempted. This validates the observed selector and field structure, not an end-to-end installed-extension or OpenAI run.

## Not verified in this environment

- Chrome extension installation/rendering: launching the test Chrome process was blocked by the execution environment.
- Live local demo: binding localhost port 4318 was denied by the execution environment. The included server can be run from the user's terminal.
- Real OpenAI request: run against Railway with OPENAI_API_KEY set in server env.
- Live signed-in Pearson/MyLab pages, their proprietary graph widgets, and custom drag controls.

Before relying on a real practice page, test Explain, then a single field, and then a short AutoPilot run on known ungraded material. Review actual page feedback. The local lab provides repeatable controls for each implemented action family.


## 1.13.5 verification

`npm test`: 30 passing Node regression tests, including native inputs, editor API read-back, missing Dojo setters, parent-frame submission/feedback, changed-question rejection, and preservation of LaTeX instructions.

`npm run check`: syntax and manifest entry-point validation.

An optional `node tests/browser-fixtures.mjs` suite covers actual contenteditable input and keeping tutor cards visible on a failed AutoPilot fill. It requires Playwright and its Chromium browser. It could not be executed in the build environment: Chromium was absent and its download returned invalid ZIP data. These browser cases are therefore **unverified**, not passing.

No live signed-in Pearson/MyMathLab or other lab integration was tested. MathQuill/Dojo tests use API doubles; actual sites must expose the supported API.

## 1.13.6 follow-up: Fill field

- `npm test`: 34 tests pass, including tests that execute the real injected page-call function rather than mocking away its exception handling.
- The three browser fixtures now pass in Chromium 153: real contenteditable writes and stable snapshots; tutor visibility after an AutoPilot failure; and clicking Fill field to write a selected native input, display the explanation, and leave Submit untouched. The AI response and Chrome messaging are stubbed; these are not live Pearson tests.
- The browser was obtained through a separately installed Chromium package after the Playwright browser download failed. Run `CHROMIUM_PATH=/path/to/chromium node tests/browser-fixtures.mjs` with an installed Chromium, or omit the variable with Playwright's bundled browser installed.
- Added recognition of Pearson `span.eqEditor[widgetid]` and lookup through the exposed Dojo registry using the widget ID. It still requires a real supported value API; this is not a promise that all Pearson editors work.
- Removed the generic “The page action failed” wrapper: synchronous and asynchronous page exceptions now retain their original error message, and stale page scripts give a refresh instruction.
- No signed-in Pearson session was available to reproduce the reported field failure.

## 1.13.7: automatic selection

The Fill-button browser fixture now explicitly avoids focusing or clicking the answer input. It still fills the native input and preserves the explanation without submitting. A fourth Chromium fixture verifies activation of a lazy Pearson-style widget that creates an input on click. These are simulated page fixtures, not a live Pearson verification.

## 1.13.8

37 Node tests pass; four Chromium fixtures pass; syntax/manifest validation passes. Release tests ensure the visible build, manifest and package versions agree and the removed click-first gate is absent from both Fill entry points. The browser suite verifies the visible panel build number. Live signed-in MyMathLab remains unverified.

## 1.13.9: disconnected extension runtime

41 Node tests and five Chromium fixtures pass; syntax/manifest checks pass. A browser fixture removes chrome.runtime after creating the panel, then clicks Fill and verifies a refresh recovery button, a clear reconnect message, and disabled action buttons instead of a sendMessage TypeError. The messaging helper also tests context invalidation, absent replies, successful replies and real application errors. Writes are not retried automatically. This verifies recovery behavior, not live Pearson compatibility.

## 1.15.0 — resumable Pearson AutoPilot (2026-10-12)

Validation: `npm test` passed 84 tests; `npm run check` passed JavaScript syntax and manifest checks. `git diff --check` passed. These are workflow/validation checks, not an answer-accuracy benchmark.

New automated scenarios cover resuming Part 3 without restarting, OK feedback, Continue versus Next despite reused Pearson command attributes, partial credit, Similar retries, returning to earlier incomplete questions, No on the incomplete-question warning, already-correct questions, unknown scores, delayed feedback, pending-submit recovery, three-attempt/five-similar limits, cumulative request budgets, Stop during solve, changed questions, switched tabs, and replaced runs. Verification tests cover independent disagreement, repeated rejected answers, local arithmetic, and retaining two model calls for diagrams or ambiguous prompts.

In Chrome, `node scripts/browser-test-server.js` served `/tests/browser-scenarios.html`. The actual DOM reader and content actions completed a simulated flow from Question 21's last part, handled the leave warning, moved to Question 22, continued after a wrong first part, generated one Similar retry, and finished both questions. Exactly five mock solves and five submissions occurred. No locked field was overwritten. The browser suite was rerun against the final source.

The same server's `/tests/popup-fixture.html` exercised the actual panel. It displayed Question 21, Part 3 of 3, paused while the mock solve finished (zero submissions), resumed once (one submission), respected the one-question limit, and displayed the correct part-level result. The existing optional Playwright suite's panel transport fixture was updated for the new protocol; that optional suite was not rerun in this environment because Playwright is not installed.

Read-only inspection of the signed-in Pearson player established the live heading, Part n of n, question-label status, disabled-field, and command-button structures. No real assignment answers were submitted during verification. Proprietary graphs, inaccessible editors, native browser dialogs, unavailable Similar retries, and changed site layouts may still require manual work. The engine pauses on ambiguous transitions or unconfirmed submissions rather than guessing or replaying them. Keep the tab and panel open; after reopening, Start reads the live page and the saved checkpoint.

Pearson references consulted:
- https://help.pearsoncmg.com/xl/student/bb/Content/do_homework.htm
- https://help.pearsoncmg.com/mfdl/student/player/Content/use_player_html5.htm
- https://help.pearsoncmg.com/mfdl/student/Content/player_activity_html.htm

Navigation and score reading use no AI. The budget is 50, 200 (default), or 500 solves per assignment, with at most two model calls per solve. Failed requests consume a budget slot conservatively. This is a client workflow limit, not an account-wide dollar cap; actual costs depend on model, token/image size, and usage from other clients.

## 1.15.1 — honor the extension's selected model

The production health check exposed a legacy Railway `OPENAI_MODEL=gpt-4.1-mini` default overriding the extension's gpt-4.1 preference. Model selection now uses the explicit extension preference first, with the Railway model as a fallback, matching the existing Settings UI contract. The example environment now defaults to gpt-4.1. A regression checks the actual OpenAI request payload in both cases without spending API credits. All 85 tests and syntax/manifest checks passed.

## 1.15.2 — use Fill before submitting; ignore completed Pearson editors

Read-only inspection reproduced the control structure at Question 15, Part 5 of 5: five visible `span.eqEditor.inputField.disabled` wrappers contained disabled `input.focusNode` elements, followed by one active editor. Detection excluded the disabled inputs but incorrectly reported their wrappers as unsupported. AutoPilot then rejected the otherwise valid Fill plan based on that diagnostic text.

Detection now excludes disabled/read-only editor history, including wrappers whose only inputs are disabled or read-only. Both Fill and AutoPilot prepare editors and use the same non-submitting field executor. AutoPilot requires all active fields to be covered, checks retained values, waits for Check answer to become enabled, and clicks it separately. Diagnostic warnings no longer form a separate AutoPilot-only veto. Real unsupported active editors are still reported to the solver; invalid targets, incomplete plans, changed questions, and failed readbacks remain blocked.

Known errors before the submit click carry `not_sent` through messaging, clear the pending checkpoint, and do not consume a question attempt. They still count toward the AI budget because the solve was performed. A lost click reply remains unknown and cannot be replayed automatically. The run breakdown distinguishes filling, not submitted, submission unconfirmed, and a confirmed submit click.

Validation: 93 Node tests pass. Chrome ran the actual DOM detector, field executor, and AutoPilot engine against a fixture matching the live disabled-editor markup. The active field was filled, completed values remained untouched, and Check answer clicked exactly once. Disabled/read-only history was ignored while an active unsupported widget remained diagnosed. The full No → OK → Continue → Similar → next unfinished question fixture completed with five mock solves and five submissions. The actual panel showed `No answers were submitted` / `Not submitted` for a pre-click failure, then `1 of 1 submitted parts confirmed correct` for a successful run. No API credits or real assignment submissions were used in these checks. Live end-to-end installed-extension compatibility and answer accuracy are not established by these fixtures.

## 1.16.0 — Fill control coverage and diagram close-ups (2026-10-15)

101 Node tests pass. The new Chrome `/tests/fill-scenarios.html` matrix passed 14 cases: native selects, proof dropdown rows, delayed menus, remounted menus, nested/backing-select controls, readonly dropdown displays, AMD-only Dojo numeric values, native multi-select, ARIA radio/checkbox groups, mixed lazy/native inputs, asynchronous input reversion, incomplete-plan preflight, unmapped mixed controls, and SVG graph-choice close-ups. Zero submits occurred in that Fill suite. The existing browser scenarios also passed, including disabled editor history and five mock solves/submits in the multi-part practice flow.

The close-ups were visually checked in Chrome: line direction, color and equation labels survived SVG rasterization. The backend payload test verifies that the labeled figures accompany the viewport image in the same solve request. No remote URL is accepted as a figure image.

These are integration fixtures, not a 99%/100% accuracy result. Opening a live Pearson review question returned a subscription/login error; direct Pearson graph drawing and installed-extension behavior on current Pearson widgets remain unverified. See [Fill support and research](docs/fill-support.md) for the exact supported families, limits and next live checks.

## 1.16.0 — Pearson question-type adapters

Reviewed Pearson's “MyLab math questions” help page. It describes text/math entry, number lines, graphs, fill-in menus, drag/drop, calculator/data helpers, and Show work, but does not publish the proprietary widget APIs needed for universal automation.

Added capability-checked support for horizontal ARIA number-line sliders, answer menus with a unique ARIA-linked listbox, native draggable items with explicit drop targets, and richer read-only control diagnostics. Number-line bounds, steps, and retained values are validated. Dropdown options and retained selections are validated. Existing graph and drag writes still require explicit targets and successful read-back; arbitrary graph lines, curves, regions, proprietary canvases, calculator, data, and Show work are not automated.

Validation: `npm test` passed 96 tests; `npm run check` passed; `git diff --check main...HEAD` passed. New regressions cover number-line tick validation, a confirmed number-line write, and an ARIA-linked menu write. These use local DOM doubles, not a live signed-in Pearson assignment.

## 1.16.1 — never click assignment Submit

AutoPilot now requires a visible, explicit per-question label such as `Check answer` before clicking the answer-check control. An unlabeled `command="checkanswer"` is insufficient because Pearson may reuse command metadata. Assignment-level labels including Submit, Finish, Turn in, and Save best score take precedence over conflicting metadata and are rejected.

Validation: `npm test` passed 97 tests; `npm run check` and `git diff --check main...HEAD` passed. The regression covers an unlabeled `checkanswer` command, conflicting `Submit`/`Check answer` labels, assignment Finish/Turn in variants, and the permitted explicit `Check answer` label.

## 1.16.2 — lazy Pearson dropdown popups

Dropdown discovery now covers native selects, Dojo registry widgets, ARIA combobox/listbox controls, and older Pearson controls whose popup is created only after opening the arrow. For an unlinked legacy control, AuraSolve proceeds only when opening it reveals exactly one visible option popup; it binds that popup to the control, records unique options, clicks an exact enabled option, and verifies the retained display value.

Validation: `npm test` passed 98 tests; `npm run check` and `git diff --check main...HEAD` passed. The new regression opens a lazy unlinked popup, discovers its option, writes the selected value, and confirms read-back. It is a DOM fixture rather than a live signed-in Pearson assignment.

## 1.16.3 — Check answer, then the next question

AutoPilot still fills the answer before it clicks anything. The click target is a visible Check answer, Check, or Final Check control, preferring the player button at the lower right (`button.navButton` or `command="checkanswer"`). Buttons labeled Submit, Submit answer, Finish, Turn in, or Save are not used, and a Check answer control inside a dialog is not used while a page-level one is available.

Pearson fill-in menus (`.xlFillin`) are filled by opening `.xlFillinArrow`, clicking the matching `.xlFillinItem`, and reading `.xlFillinInputValueAriaLabelNode`. Blank menu rows whose id ends in `_blank` are ignored. Accounting-table listboxes and `table.dijitSelect` controls use the same open, click, and read-back path. This follows the control structure visible in Ask Labby 2.3.0; the extension's own code was not copied. `npm test` passed 99 tests and `npm run check` passed. Live signed-in Pearson was not retested.

## 1.16.4 — figure patterns

“Study the list of figures… draw the next figure” was solved from text that had lost the pictures, so the two answer checks disagreed and nothing was filled. Those questions now require a screenshot. Pictures in the question text are marked `[figure 1]`, `[figure 2]`, and so on. If the page has no text, choice, or dropdown field that can store the next figure, AuraSolve explains the pattern and does not fill the drawing area.

## 1.16.5 — image-based questions

A question is image-based when the prompt or a choice contains a picture larger than an icon (an image, SVG, canvas, or background image), including the grid choices on a “draw the next figure” multiple-choice question. Text-only radio choices are not treated as pictures. Fill scrolls that question into view and sends one screenshot cropped to the question and its choices. The letter on each choice is matched to the picture beside it. A drawing area with no choice or text field is still explained and left unfilled.

## 1.16.6 — fill, then Check answer

AutoPilot was pausing on “the page did not reach the expected next step” because it waited for Check answer to exist before filling, and a selected choice could make the question look changed before that button was clicked. It now fills the answer fields first, then clicks the player Check answer control (`button.navButton` or `command="checkanswer"`), still ignoring Continue, Submit, Finish, Turn in, and Save. Picture choices use one screenshot reading. Selecting a choice no longer blocks the Check answer click.

## 1.16.7 — Next on a pre-test

A pre-test such as Chapter 2 fills the choice and then shows Next at the lower right, with Submit only in the assignment header. After the fill, AutoPilot clicks Check answer when that control exists. When the page has no Check answer, it clicks the lower-right Next (`Next` or `command="nextquestion"`). The header Submit button is not clicked.

## 1.16.8 — several radio groups

A question such as converse, inverse, and contrapositive has three choice lists that each repeat A–D. Those lists stay separate groups, including when the inputs share one name. Fill and AutoPilot select one answer in each group. Two selections in the same group are still rejected. This follows the visible Pearson containers (`.xlMultipleChoice`, `.QuestionResponseMc`, `.part`, fieldset, and radiogroup) and the part prompts between them. Ask Labby's source was not copied.
