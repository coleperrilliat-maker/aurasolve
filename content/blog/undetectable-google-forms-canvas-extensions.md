---
title: "Is There an Undetectable Google Forms Extension or Undetectable Canvas Extension? (2026)"
seoTitle: "Is an Undetectable Google Forms Extension Real? (2026)"
description: "Is there an undetectable Google Forms extension or undetectable Canvas extension? See what Canvas quiz logs and Forms locked mode record. Checked Dec 2026."
date: 2026-12-08
updated: 2026-12-08
author: AuraSolve Team
cover: /blog/images/undetectable-google-forms-canvas-extensions/hero-undetectable-extensions.jpg
coverAlt: "Illustration of a browser window with a four-row activity timeline under a magnifying glass and a question mark, representing what quiz platforms actually record"
tags: [Guides, Chrome extensions]
faq: frequently-asked-questions
---

*Disclosure: AuraSolve makes one of the tools mentioned.* We checked every platform fact below against Google's and universities' own documentation, and we link each source.

## The short answer

You'll see "undetectable Google Forms extension" and "undetectable Canvas extension" all over search results. **No tool can honestly promise it.** What a school records or blocks depends on its settings. Canvas instructors can turn on quiz logs. Google Forms locked mode disables some extensions on school-managed Chromebooks. Tools like Respondus LockDown Browser block other software entirely.

So we'll say it plainly: **AuraSolve does not claim to be undetectable.** It's a practice tool, and it does **not** run in Google Forms locked mode or LockDown Browser. Here's what the platforms actually document, so you can judge any "undetectable" pitch yourself.

## Is an undetectable Canvas extension real? What Canvas quiz logs record

In Canvas Classic Quizzes, instructors can open a quiz log for a student attempt. The log is a timestamped list of events. Universities describe four common entries:

| Log entry | What it means |
|---|---|
| Viewed (and possibly read) a question | The student was active on the page showing that question, but hadn't answered it yet. |
| Answered a question | The student answered; repeats can mean an edit or an autosave. |
| Stopped viewing the Canvas quiz-taking page | The student appears to have left the quiz page, for example by opening a new tab or another program. |
| Resumed | The student came back to the quiz window. |

**Checked on Dec 8, 2026.** Sources: [UW-IT: Interpreting Canvas Quiz Logs](https://uwconnect.uw.edu/it?id=kb_article_view&sysparm_article=KB0036988), [University of Illinois: View a student's quiz log](https://answers.uillinois.edu/illinois/156331), [UMD: Canvas Quiz Log Auditing](https://itsupport.umd.edu/itsupport/?id=kb_article_view&sysparm_article=KB0015592).

A few details matter:

- **Logging is a course setting.** UMD's guide says quiz log auditing is opt-in and an instructor turns it on per course.
- **"Stopped viewing" has many innocent causes.** UW lists opening another tab or app, clicking outside the window, a system notification, accessibility tools and accidental clicks.
- **It's a Classic Quizzes entry.** UW says it doesn't appear in New Quizzes, which have their own logging. Check with your instructor rather than assuming.
- **Logs are kept for 6 months** at Illinois.
- **Logs aren't meant as proof.** UW and Illinois both say quiz logs "are not intended to validate academic integrity or identify cheating."

Instructure's [Quiz Submission Events API](https://canvas.instructure.com/doc/api/quiz_submission_events.html) shows what the raw events look like. Its examples include `question_answered`, `question_flagged`, `page_blurred` and `page_focused`, and the example focus events carry no extra data. That tells you what one logging feature records. It's not a promise about what your school can see. Instructors can still read timing, answer history and unusual patterns, and schools can add other tools on top.

![Illustration of a vertical timeline of four cards with an eye, a checkmark, a pause icon and a play icon, representing Canvas quiz log entries](/blog/images/undetectable-google-forms-canvas-extensions/quiz-log-timeline.jpg)

## Is an undetectable Google Forms extension real? Normal quizzes vs. locked mode

Google Forms works differently depending on how the teacher sets up the quiz.

| | **Normal Forms quiz** | **Locked mode** |
|---|---|---|
| Who can use it | Not limited to managed Chromebooks | Google Workspace for Education account, a **school-managed Chromebook**, ChromeOS 75+ |
| Other tabs and apps | Google's help pages document no tab, copy/paste or extension detection | Students can't use other apps or browse other sites |
| Extensions | Google documents no extension check | "Some extensions and keyboard shortcuts are disabled" |
| Teacher notice | None documented | Teacher is emailed if a student exits the quiz or opens another tab, and if they reopen it within 30 days |
| Unmanaged devices | n/a | Can't open the quiz |

**Checked on Dec 8, 2026.** Sources: [Google Docs Editors Help: Use locked mode for quizzes](https://support.google.com/docs/answer/7634943), [Google Classroom Help: Forms quizzes](https://support.google.com/edu/classroom/answer/9095575).

Note the wording in the first column: "Google documents no such feature" isn't the same as "Google can't." It only means the help pages don't describe one. Your school may also use tools outside Forms.

In locked mode, Google lists accessibility extensions such as Read&Write and EquatIO as supported. Helperbird's admin guide adds that [accessibility extensions a school force-installs are the exception, and most others stop](https://www.helperbird.com/help/how-to-use-helperbird-in-locked-mode-on-chromebooks/). Don't expect a student-installed extension to run in a locked quiz.

## Proctoring tools and managed devices sit outside the quiz platform

Canvas logs and Forms locked mode aren't the only layer. Respondus LockDown Browser is its own browser. Universities such as [Case Western Reserve](https://case.edu/utech/departments/teaching-and-learning-technologies/services/respondus-lockdown-browser-students) and [Carnegie Mellon](https://www.cmu.edu/teaching/online/assessinglearning/respondus-studentguide/index.html) describe it as blocking other applications, copy and paste, screen capture and task switching, with the quiz full-screen until submission. [Respondus's own student guide](https://support.respondus.com/hc/en-us/articles/4409607360539-LockDown-Browser-The-Student-Experience) says the same about web searches and other apps. Respondus Monitor adds webcam recording on top.

That's a separate layer from Canvas or Google. Whether any extension runs inside it is up to the proctoring product and the school, not the extension.

![Illustration of a locked laptop browser with a padlock and shield, and a dimmed puzzle-piece extension switched off outside it](/blog/images/undetectable-google-forms-canvas-extensions/locked-mode-extensions-off.jpg)

## Why "undetectable" is a marketing line

Some tools lean on the word hard. CheatMate's homepage says "100% Undetectable" and describes modes it calls Invisible and Sneaky. Its Chrome Web Store listing says it "bypasses all cheating monitors." Those are the seller's own claims, and they sit awkwardly next to Google's own documentation of locked mode and the way LockDown Browser works. We haven't tested CheatMate hands-on. Our [AuraSolve vs CheatMate comparison](https://aurasolve.io/blog/aurasolve-vs-cheatmate) covers its pricing, platforms and store listing.

A guarantee like that also can't be kept. Schools change settings, add proctoring and review logs after the fact. A promise made in an ad can't account for any of that, and the student is the one who deals with the consequences.

## What to look for in a study extension instead

Skip the "undetectable" badge and check things you can actually verify:

- **Published pricing and a real free tier**, so you know the cost before you sign in.
- **Explanations, not just answers**, so you can check the work and learn it.
- **No final submit.** You should decide when an assignment goes in.
- **Honest limits.** A good tool tells you where it doesn't work.

## Where AuraSolve fits

[AuraSolve](https://aurasolve.io/) is a Chrome extension for practice quizzes and homework on Canvas classic quizzes, Google Forms and Pearson MyLab. Here's what it does, as stated on [its homepage](https://aurasolve.io/#features):

- **Works on the page itself.** Highlight a question and it fills supported answer fields right there, so you don't copy questions into another tab. That's a convenience. It isn't a way to avoid review, and it doesn't make anything invisible to your school.
- **Off until you ask.** Install it and keep Solve mode off. Cmd+Shift+X on Mac or Ctrl+Shift+X on Windows turns it on. See [how it works](https://aurasolve.io/#how).
- **No API key.** Sign in once and AuraSolve handles the model calls.
- **Step-by-step explanations.** Every answer comes with a short walkthrough.
- **Never presses the final Submit.** That's always your call.

**What it doesn't do:** AuraSolve doesn't run in Google Forms locked mode or LockDown Browser. It also doesn't cover Blackboard or Moodle. And it can get answers wrong. Its [FAQ](https://aurasolve.io/#faq) says no tool gets every question right.

[Pricing](https://aurasolve.io/#pricing) is public: free for 10 questions a day with no card, or Pro at $8.99 a week (USD), cancel anytime.

## Responsible use: practice first, and follow your school's rules

AuraSolve is made for practice and learning. We don't market it for proctored exams, and we won't tell you how to avoid being noticed. Many courses restrict outside help on graded work, and academic-integrity consequences are real. **Follow your school's and instructor's rules** about what you may use on anything graded. If you aren't sure, ask your instructor first.

## Frequently asked questions

### Is there an undetectable Google Forms extension?
No honest one. No tool can promise it, because it depends on how the quiz is set up. Google documents locked mode, where some extensions are disabled and teachers are emailed if a student exits the quiz or opens another tab. We don't claim AuraSolve is undetectable.

### Is there an undetectable Canvas extension?
No tool can honestly promise that. Canvas can log quiz events when an instructor turns on quiz logs, and tools like LockDown Browser add their own restrictions. We don't claim AuraSolve is undetectable, and it doesn't run in LockDown Browser.

### Can Google Forms detect extensions?
Google's help pages document no extension detection for a normal Forms quiz, though that isn't a guarantee of anything. In locked mode on a school-managed Chromebook, some extensions and keyboard shortcuts are disabled. Schools can also use tools outside Forms.

### Can Canvas detect switching tabs?
In Classic Quizzes with quiz logs on, opening another tab or application can produce "Stopped viewing the Canvas quiz-taking page" and "Resumed" entries, according to UW-IT. Many harmless things cause the same entries.

### Does "Stopped viewing" mean cheating?
No. UW-IT and the University of Illinois both say quiz logs are not intended to validate academic integrity or identify cheating. A notification, an accidental click or an accessibility tool can all cause the entry.

### Do extensions work in Google Forms locked mode?
Google says some extensions and keyboard shortcuts are disabled in locked mode, and its help page lists school-approved accessibility extensions as supported. Helperbird's guide says most others stop. AuraSolve does not run in locked mode.

### Is AuraSolve undetectable?
No tool is, and we don't claim it. AuraSolve works on the quiz page, is off until you ask and never presses the final Submit. It's made for practice. Follow your school's rules.

### Is CheatMate undetectable?
CheatMate says so on its homepage, but that's its own marketing claim, and we haven't tested it. Google's documentation says locked mode disables some extensions, and LockDown Browser blocks other applications.

## Try 10 free questions a day

Want a practice tool that explains each answer and publishes its price? [Add AuraSolve to Chrome](https://aurasolve.io/install) and get 10 free questions every day, no card needed. Use it for practice, read the steps, and follow your school's rules.
