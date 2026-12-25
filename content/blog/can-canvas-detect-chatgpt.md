---
title: "Can Canvas Detect ChatGPT, AI, Extensions, or Tab Switching? (2026 Guide)"
seoTitle: "Can Canvas Detect ChatGPT, AI, or Extensions? (2026 Facts)"
description: "Can Canvas detect ChatGPT, AI extensions, tab switching, or copy/paste? What Instructure logs, Turnitin, and proctoring tools actually see in 2026."
date: 2026-12-25
updated: 2026-12-25
author: AuraSolve Team
cover: /blog/images/can-canvas-detect-chatgpt/hero-can-canvas-detect-chatgpt.jpg
coverAlt: "Illustration of a laptop showing an online quiz with answer choices under a magnifying glass, next to a smaller browser window with a chat bubble and a puzzle-piece extension icon, representing what Canvas can and cannot see about ChatGPT and browser extensions"
tags: [Guides, Chrome extensions]
faq: frequently-asked-questions
---

**The short answer:** Canvas itself has no built-in AI-writing detector. In February 2025, an Instructure community coach wrote: "At this time, Canvas does not provide instructors with access to an AI generated paper detection feature." Canvas does keep quiz logs: classic quiz logs can note when a student "stopped viewing" the quiz page, and New Quizzes logs include moments of stopping and resuming. AI-writing checks on essays and PDFs come from add-ons such as Turnitin, and browser or webcam monitoring comes from separate proctoring tools such as Honorlock, when a school enables them.

*Checked on Dec 25, 2026.*

### What Canvas can and cannot see

| System | What it can record | What it doesn't do on its own |
|---|---|---|
| **Canvas LMS (Instructure)** | Classic quiz log statuses, including "Stopped viewing the Canvas quiz-taking page" and "Resumed" (course opt-in); New Quizzes attempt logs with events, elapsed time, and stopping and resuming; page views with the requested URL, time, browser user agent, and session | Detect AI-written text, list your installed Chrome extensions, or capture screenshots or your clipboard |
| **Turnitin AI writing report** (if your school uses it) | An AI-writing percentage for uploaded prose files: .docx, .pdf, .txt, or .rtf, 300 to 30,000 words, under 100 MB | Analyze multiple-choice quiz clicks or short answers that don't meet those file requirements |
| **Proctoring tools (e.g., Honorlock)** | Settings such as Honorlock's "Record Web Traffic," which "logs and monitors browser activity within Google Chrome throughout the exam session," plus photo and ID checks | Run unless your school enables them for that exam |

## How this guide works (and disclosure)

**AuraSolve makes a Chrome study extension for Canvas classic quizzes, Google Forms, and Pearson MyLab**, so read our AuraSolve sections with that in mind. We didn't test anything hands-on. On Dec 25, 2026, we read Instructure's guides and community answers, Turnitin's file requirements, Chrome's extension API documentation, Honorlock's help center, OpenAI's Atlas post, and each vendor's pricing page. This guide explains how these systems work. It doesn't promise that any tool is undetectable, and it isn't advice for getting around proctoring.

## Can Canvas detect ChatGPT or AI writing? (Essays, PDFs, and discussion boards)

![Illustration of an uploaded document with a shield icon under a magnifying glass, beside a discussion board panel with speech bubbles, representing AI writing checks on essays, PDFs, and discussion posts](/blog/images/can-canvas-detect-chatgpt/essays-pdfs-and-discussions.jpg)

**Canvas LMS itself doesn't check whether writing came from ChatGPT.** In the Instructure Community thread "Is there an AI Generated paper detection feature?", Noah, a community coach, replied on Feb 16, 2025: "At this time, Canvas does not provide instructors with access to an AI generated paper detection feature." Another instructor in the thread said their school uses a third-party integration, Copyleaks. AI-writing checks reach Canvas through outside tools a school connects.

### When Turnitin applies

If your school uses Turnitin, an uploaded file can get an AI writing report, but only if it meets Turnitin's requirements:

- File size must be less than 100 MB.
- The file must have at least 300 words of prose text in a long-form writing format.
- The file must not exceed 30,000 words.
- It must be written in a supported language: English, Spanish, Japanese, Arabic, German, Dutch, Turkish, French, or Greek.
- Accepted file types are .docx, .pdf, .txt, and .rtf.

So an essay or PDF uploaded to a Canvas assignment with Turnitin enabled can be checked. A multiple-choice quiz answer is a click, not a 300-word prose file, so it doesn't meet those requirements.

### Discussion posts

Canvas doesn't document a built-in AI detector for discussion posts either. Whether a post gets an AI-writing check depends on whether your school connected a tool that reviews discussion text. Your instructor can also compare your posts with your other work.

## Can Canvas detect switching tabs, split screen, or leaving the quiz page?

![Illustration of a browser window split into two halves, a quiz with answer choices on the left and chat bubbles on the right, with a clock and a dotted timeline below, representing split screen use and quiz activity logs](/blog/images/can-canvas-detect-chatgpt/tab-switching-and-split-screen.jpg)

**Partly, and only in quiz logs.** Canvas can record that the quiz page lost focus. It doesn't record what you opened instead. The details differ between Classic Quizzes and New Quizzes; our guide to [Canvas Classic vs New Quizzes](/blog/canvas-classic-vs-new-quizzes) shows how to tell which one your course uses.

### Classic Quizzes: the quiz log

Instructure's guide "How do I view a quiz log for a student?" (last updated Sep 4, 2026) says:

- "Quiz logs should not be used to validate academic integrity or identify occurrences of cheating."
- "Quiz Log Auditing is currently a course opt-in feature," so not every course has it turned on.
- "Quiz logs are only retained for six months."

The log shows a status and a timestamp for each quiz action. The documented statuses are:

- **Viewed (and possibly read) a question:** the student is active on the quiz page but hasn't answered the question.
- **Answered a question:** the student answered it, or autosave recorded it.
- **Stopped viewing the Canvas quiz-taking page:** the student navigated away from the quiz, "for example if they closes the browser tab, opens a new browser tab, or navigates to a different program."
- **Resumed:** the student returned to the quiz.

Autosave caveat: Fill-in-Multiple-Blanks, Matching, Multiple Answers, and Multiple Dropdown questions can appear as answered early, so Instructure says the log "does not include an accurate log" for those types.

### New Quizzes: the Moderate page log

Instructure's guide "How do I use the Moderate page in New Quizzes?" (last updated Dec 22, 2026) carries the same note: "Quiz logs should not be used to validate academic integrity or identify occurrences of cheating." It shows when a student began and completed the quiz, each event, the time elapsed during each event, and basic event details. Expanding an event "may" show details about the student's computer or a selected answer. "The log also includes moments of stopping and resuming the quiz."

### Split screen, a second window, the Gemini side tab, or Google Lens

Canvas documents focus events (stopped viewing, stopping and resuming) and page views. Its guides don't describe recording screenshots, screen video, or the addresses of other tabs or windows. Instructure doesn't say whether a split-screen layout, a side panel, or a phone camera counts as leaving the quiz page, so we won't guess. Proctoring software, if your exam uses it, has its own monitoring.

## Can Canvas detect Chrome extensions (or copy/paste and screenshots)?

**Canvas doesn't list the extensions installed in your browser.** Two pieces of documentation explain why.

**Chrome's extension management API.** Chrome's documentation for `browser.management`, the API that manages installed apps and extensions, says: "You must declare the `management` permission in the extension manifest to use the management API." That is an extension permission. A normal web page, including a Canvas page, isn't given a list of your installed extensions.

**Canvas page views.** The Canvas Page Views API documents fields such as `url` ("The URL requested"), `interaction_seconds` (an approximation of time spent on the page), `created_at`, `user_agent` (the browser or program that made the request), `session_id`, and `remote_ip`. None of the documented fields is a list of installed extensions.

There are honest limits to that answer:

- **Extensions that change the page.** Changes an extension makes to a page are part of that page. Canvas doesn't document detecting them, but we don't claim a page could never notice a visible change.
- **School-managed devices.** A school that manages your device controls it above the web page.
- **Proctoring software.** Honorlock's help page for Canvas lists "Record Web Traffic," which "logs and monitors browser activity within Google Chrome throughout the exam session," plus photo and ID checks. If your exam uses proctoring, follow its rules.

### Copy/paste and screenshots

Instructure's quiz log and page view documentation doesn't describe a clipboard reader or screenshot capture in Canvas. A proctoring tool can monitor more than Canvas does.

Before installing anything, our guide on [whether AI homework extensions are safe](/blog/are-ai-homework-extensions-safe) explains extension permissions, and our reality check on ["undetectable" Google Forms and Canvas extensions](/blog/undetectable-google-forms-canvas-extensions) covers those marketing claims.

## What about ChatGPT Atlas?

**OpenAI has deprecated ChatGPT Atlas.** The top of OpenAI's launch post, "Introducing ChatGPT Atlas" (Oct 21, 2025), now says: "This post introduced ChatGPT Atlas. Atlas has since been deprecated." Searches like "can canvas detect ChatGPT Atlas" still show up in autocomplete, probably because older articles still describe it.

The Canvas-side answer doesn't depend on which browser or AI sidebar you use: Canvas records its own quiz log events and page views. Proctoring software or a school-managed device can see more than Canvas does.

## Canvas AI study helpers compared (checked Dec 25, 2026)

Prices below come from each vendor's own page on Dec 25, 2026. Plans and offers change, so check before you pay.

| Tool | Free plan | Paid plans (Dec 25, 2026) | Canvas support | Skip it if... |
|---|---|---|---|---|
| **AuraSolve** | A free daily allowance, no card needed | Pro $8.99/week, unlimited, cancel anytime; Monthly $4.99 for the first month, then $9.99/month; Yearly $40 | Canvas classic quizzes, plus Google Forms and Pearson MyLab | You need Canvas New Quizzes, Blackboard, Moodle, or another platform, or you're taking a proctored or graded exam where outside help isn't allowed |
| **Apex Vision AI** | 30 free requests, then 10 more after 12 hours when the balance reaches zero; no card required | $7.99/month (500 requests, 1-day trial if eligible, card required); $14.99/month; $19.99/month (2,000 requests, no free trial) | General AI study assistant; Canvas isn't named on its pricing page | You want a tool built specifically around Canvas quiz pages |
| **QuizAce** | 5 answers a day, no credit card | $4.99 for 24 hours (one payment); $6.99/week; $12.99/month; $89.99/year | Says it works with Canvas, Blackboard, Moodle, Google Forms, and more | You want more than 5 free answers a day, or a free plan with no daily cap |
| **FastSolve** | A free daily limit, no credit card | $9.99/week; $19.99/month; $49/semester; $99/year | Lists Canvas among 8 supported platforms | You want a weekly plan under $9.99, or you'd rather not pay weekly |
| **StudyOutlaws** | 15 task credits a week, about 30 answers | Pro $3.99/month with a 7-day free trial | New Quizzes only; its Canvas page says "Classic isn't covered" | Your course uses Canvas classic quizzes |
| **CheatMate** | Not stated on the pages we loaded | Varies by offer shown: rendered pages showed Monthly $19.99 and Annual $119.99, a "50% Off" version at $9.99/month and $59.99/year, and promotional intro offers renewing at $9.99/week | Pricing cards say "Supports Canvas, Brightspace, etc." | You want one clear, stable public price, or a tool that isn't marketed around proctored exams |

Notes: CheatMate's `/pricing` URL redirected to its homepage on Dec 25, 2026. The static HTML showed placeholder prices that aren't real, and after loading in a browser, different visits showed different offers. CheatMate also advertises "100% Undetectable" and "Invisible AI for Proctored Exams"; those are its own marketing claims, not something we verified.

For Canvas classic quizzes, AuraSolve is built to be a practice helper: it works on the quiz page, needs no API key, stays off until you ask (press Cmd/Ctrl+Shift+X or turn on Solve mode), shows the steps with every answer, and never presses the final Submit for you.

## Which type of tool do you need?

- **On-page practice quiz helpers** work inside the quiz page and fill supported answers there. AuraSolve is one, for Canvas classic quizzes, Google Forms, and Pearson MyLab.
- **General AI chat tools and sidebars** answer questions you type or paste, usually in another window.
- **Study suites** bundle flashcards, notes, and chat. Apex Vision AI's pricing page lists flashcards and practice tests on one plan.
- **New Quizzes tools** focus on Canvas New Quizzes. StudyOutlaws says its Canvas extension works on New Quizzes only.

### 5 checks before installing any Canvas study helper

1. **Classic or New Quizzes?** Check which quiz type your course uses. AuraSolve is built for classic quizzes; StudyOutlaws says it covers New Quizzes only.
2. **What does the free plan include, and how often does billing renew?** Compare daily or weekly free limits, and whether a paid plan renews weekly, monthly, or yearly.
3. **Which permissions does it request?** Read the Chrome Web Store disclosure and the privacy policy. AuraSolve asks for storage, activeTab, and scripting only.
4. **Does it submit for you, or do you stay in control?** Prefer tools that leave the final Submit to you, and check each answer before you submit.
5. **Is this for practice, and do your course rules allow it?** Use study helpers to practice and learn the steps, and follow your school's and instructor's rules on graded work. Don't use them on proctored exams.

## Where AuraSolve fits, and where it doesn't

**AuraSolve (also searched as Aura Solve)** is a Chrome extension for Canvas classic quizzes, Google Forms, and Pearson MyLab. You turn on Solve mode with Cmd+Shift+X (Mac) or Ctrl+Shift+X (Windows), highlight a question, and AuraSolve fills supported answers and shows the steps. AutoPilot is available on supported Google Forms.

**It fits if you:**

- Practice on Canvas classic quizzes and want answers and steps on the quiz page, without switching tabs.
- Want a tool that stays off until you ask and never presses the final Submit.
- Want to start free: a free daily allowance, no card needed. If you need more, Pro is $8.99 a week, unlimited, cancel anytime.
- Don't want to set up an API key.

**It doesn't fit if you:**

- Have Canvas New Quizzes. AuraSolve is built and tested for classic quizzes, and New Quizzes aren't listed as supported. StudyOutlaws says its extension covers New Quizzes.
- Use Blackboard, Moodle, Brightspace, ALEKS, or another platform AuraSolve doesn't list.
- Are taking a proctored or graded exam where outside help isn't allowed.
- Want a guarantee that any tool is "undetectable." We don't make that promise, and no extension can promise how every school, device, or proctoring tool behaves.

If classic Canvas quizzes are your main use, the [Canvas quiz solver](/canvas-quiz-helper) page explains how AuraSolve works on them. For other platforms, our guide on [whether Pearson MyLab can detect AI](/blog/can-pearson-mylab-detect-ai) covers a similar question.

## Frequently asked questions

### Can Canvas detect ChatGPT for multiple choice questions?

Canvas has no built-in AI detector, and multiple-choice answers are clicks, not prose files that meet Turnitin's AI writing report requirements (at least 300 words of prose in .docx, .pdf, .txt, or .rtf). Classic quiz logs can record answer changes and when the quiz page stopped being viewed, but Instructure says quiz logs should not be used to validate academic integrity or identify cheating.

### Can Canvas detect if you switch tabs or use split screen during a quiz?

Classic quiz logs, when Quiz Log Auditing is enabled for the course, can show "Stopped viewing the Canvas quiz-taking page," which Instructure says happens when a student closes the tab, opens a new tab, or navigates to a different program, followed by "Resumed." New Quizzes logs include moments of stopping and resuming. Neither log documents what you opened instead. Split screen isn't documented separately.

### Can Canvas detect AI in discussion posts or uploaded PDFs?

Canvas itself doesn't provide instructors with an AI-generated paper detection feature, according to Instructure's community answer from February 2025. An uploaded PDF can be checked if your school uses Turnitin and the file meets its requirements: .docx, .pdf, .txt, or .rtf, 300 to 30,000 words, under 100 MB.

### Can Canvas detect Chrome extensions, or is there an "undetectable" Canvas extension?

A Canvas web page isn't given a list of installed extensions; Chrome's documentation says the `management` API requires the `management` permission in an extension manifest. Canvas page views record fields such as the URL, time, user agent, and session, not extensions. No extension can honestly guarantee it is undetectable, because proctoring software, school-managed devices, and visible page changes are outside Canvas's own logs.

### Can Canvas detect ChatGPT Atlas?

OpenAI's Atlas launch post now says "Atlas has since been deprecated." Canvas records its own quiz log events and page views regardless of which browser or AI tool a student uses, and it isn't given a list of installed extensions. Proctoring tools are separate and can monitor more.

### Can Canvas detect copy and paste or screenshots?

Instructure's quiz log and page view documentation doesn't describe clipboard monitoring or screenshot capture in Canvas. Proctoring software can monitor more than Canvas does; Honorlock, for example, offers a "Record Web Traffic" setting that logs and monitors browser activity in Chrome during an exam session.

## Try AuraSolve

If you practice on Canvas classic quizzes, Google Forms, or Pearson MyLab, [install AuraSolve](/install) and start with a free daily allowance, no card needed. It shows the steps with every answer, stays off until you ask, and never presses Submit for you. Use it to practice, and follow your school's and instructor's rules about outside help on anything graded.

## Sources (checked Dec 25, 2026)

- [Instructure Community: Is there an AI Generated paper detection feature?](https://community.instructure.com/en/instructure/discussion/634113/is-there-an-ai-generated-paper-detection-feature) (Feb 16, 2025)
- [Instructure: How do I view a quiz log for a student?](https://community.instructure.com/en/kb/articles/661037-unknown) (last updated Sep 4, 2026)
- [Instructure: How do I use the Moderate page in New Quizzes?](https://community.instructure.com/en/kb/articles/661091-how-do-i-use-the-moderate-page-in-new-quizzes) (last updated Dec 22, 2026)
- [Instructure Developer Docs: Page Views API](https://developerdocs.instructure.com/services/canvas/openapi-reference/openapi_pageviews)
- [Chrome for Developers: browser.management API](https://developer.chrome.com/docs/extensions/reference/api/management)
- [Turnitin Guides: File requirements for an AI Writing Report](https://guides.turnitin.com/hc/en-us/articles/28234943089933-File-requirements-for-an-AI-writing-report)
- [Honorlock Help Center: Using Honorlock with Canvas](https://honorlock.kb.help/using-honorlock-with-canvas/) (last update 02.24.2026)
- [OpenAI: Introducing ChatGPT Atlas](https://openai.com/index/introducing-chatgpt-atlas/) (Oct 21, 2025, with deprecation notice)
- [Apex Vision AI pricing](https://apexvision.ai/pricing)
- [QuizAce pricing](https://quizace.ai/pricing)
- [FastSolve](https://fastsolve.app/)
- [StudyOutlaws Canvas guide](https://studyoutlaws.com/canvas) (updated Dec 15, 2026)
- [CheatMate](https://www.cheatmate.io/) (the /pricing URL redirects here)
- [AuraSolve Canvas quiz helper](/canvas-quiz-helper), [Terms](/terms), [Privacy](/privacy), and [Chrome Web Store listing](https://chromewebstore.google.com/detail/aurasolve-ai-for-canvas-q/fmmkeamfcjpnmjcbgmmofejajeeogncm)
