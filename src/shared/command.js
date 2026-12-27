// The on-page panel only runs a closed list of actions. Assignment hand-in
// is never one of them, even when the instruction asks for it.
const HAND_IN = /\b(?:submit|hand in|turn in|finish)\b[^.?!]{0,40}\b(?:assignment|homework|test|quiz|exam)\b|\bsave best score\b/i;
const SPLIT = /\s*(?:,?\s+then\s+|\s+and then\s+)\s*/i;
export const STEP_KINDS = ['fill', 'screenshot', 'next', 'check', 'continue', 'dismiss', 'similar', 'reply'];

const HAND_IN_REPLY = 'That would hand in the whole assignment. I can fill this page, check this question, or go to the next one.';

function oneStep(part) {
  const text = String(part || '').trim();
  if (/^(?:please\s+)?(?:take\s+(?:a\s+)?)?(?:screenshot|snapshot|snip)\.?$/i.test(text)) return {kind: 'screenshot'};
  if (/^(?:please\s+)?(?:click\s+|press\s+|go\s+)?next(?:\s+(?:question|problem))?\.?$/i.test(text)) return {kind: 'next'};
  if (/^(?:please\s+)?(?:click\s+|press\s+)?(?:check(?:\s+my)?\s+answer|final\s+check|check)\.?$/i.test(text)) return {kind: 'check'};
  if (/^(?:please\s+)?(?:click\s+|press\s+)?continue(?:\s+to\s+next\s+part)?\.?$/i.test(text)) return {kind: 'continue'};
  if (/^(?:please\s+)?(?:click\s+|press\s+|dismiss\s+)?(?:ok|okay|close the popup|dismiss)\.?$/i.test(text)) return {kind: 'dismiss'};
  if (/^(?:please\s+)?(?:click\s+|press\s+)?(?:similar(?:\s+question)?|try again)\.?$/i.test(text)) return {kind: 'similar'};
  if (/^(?:please\s+)?(?:fill(?:\s+in)?|answer)(?:\s+(?:the|this|all|every))?(?:\s+full)?(?:\s+(?:page|question|fields|questions|blanks|answers))?\.?$/i.test(text)) return {kind: 'fill'};
  return null;
}

// Obvious instructions run immediately. Anything else returns null so the
// model can choose from the same closed list.
export function localSteps(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  if (HAND_IN.test(raw)) return [{kind: 'reply', text: HAND_IN_REPLY}];
  const parts = raw.split(SPLIT).map(part => part.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  const steps = [];
  for (const part of parts) {
    const step = oneStep(part);
    if (!step) return null;
    steps.push(step);
  }
  return steps;
}

export function commandPrompt(text) {
  return `You control the homework page the student is looking at. Do only what they asked:
"""
${String(text || '').slice(0, 500)}
"""
Reply with JSON only, in this shape: {"steps":[{"kind":"fill"}]}
kind is one of fill, screenshot, next, check, continue, dismiss, similar, reply.
fill writes the answers currently on the page. screenshot lets the student drag a box. next, check, continue, dismiss, and similar press that labeled button. reply explains something and must include "text".
Use at most 4 steps. Never hand in, submit, or finish an assignment, test, quiz, or exam. If they ask for that, reply with {"steps":[{"kind":"reply","text":"${HAND_IN_REPLY}"}]}`;
}

export function parseModelSteps(reply) {
  const match = String(reply || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  let data;
  try { data = JSON.parse(match[0]); } catch { return null; }
  const list = Array.isArray(data?.steps) ? data.steps : null;
  if (!list?.length || list.length > 4) return null;
  const steps = [];
  for (const item of list) {
    const kind = String(item?.kind || '').toLowerCase();
    if (!STEP_KINDS.includes(kind)) return null;
    if (kind === 'reply') {
      const text = String(item?.text || '').trim();
      if (!text) return null;
      steps.push({kind, text: text.slice(0, 700)});
      continue;
    }
    steps.push({kind});
  }
  return steps;
}

export function stepLabel(kind) {
  return {
    fill: 'Filled this page',
    screenshot: 'Screenshot ready',
    next: 'Pressed Next',
    check: 'Pressed Check answer',
    continue: 'Pressed Continue',
    dismiss: 'Pressed OK',
    similar: 'Pressed Similar question',
  }[kind] || kind;
}
