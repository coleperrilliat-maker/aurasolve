import {inspectControls} from './diagnostics.js';
import {snapshot,trackSelection,feedback,prepareField,revealQuestion} from "./detection.js";
import {execute,advance,nextProblem,clickControl,dismissFeedback,stayOnIncompleteQuestion,navigateQuestion,incorrectNotice,askRetry} from "./actions.js";
import {createUI} from "./ui.js";
import {captureFigures} from './figures.js';
import {startForms} from './gforms.js';
import {isCanvasHost, isCanvasQuiz, isGoogleForm} from '../shared/form-answer.js';
import {sendExtension} from '../shared/messaging.js';
import {watchSolveShortcut} from '../shared/shortcut.js';
import {startCanvas} from './canvas.js';
export async function start() {
  watchSolveShortcut(() => { sendExtension({type: 'toggleHighlight'}).catch(() => {}); });
  trackSelection();
  if (isCanvasHost(location.hostname)) {
    if (isCanvasQuiz(location.href)) startCanvas();
    return;
  }
  const forms = isGoogleForm(location.href) || /\/forms\/?$/.test(location.pathname);
  if (forms) startForms();
  const ui = forms ? null : createUI();
  globalThis.__aura = {inspectControls,snapshot,feedback,execute,advance,nextProblem,clickControl,dismissFeedback,stayOnIncompleteQuestion,navigateQuestion,prepareField,revealQuestion,incorrectNotice,askRetry,captureFigures,open:()=>ui?.open()};
  globalThis.__auraVeil = hidden => ui?.veil(hidden);
  globalThis.__auraAlive = () => { try { return Boolean(chrome.runtime?.id); } catch { return false; } };
  return true;
}

