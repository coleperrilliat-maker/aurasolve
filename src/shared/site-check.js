import {builtInSite} from './site-recipe.js';
const count = (number, word, plural = `${word}s`) => `${number} ${number === 1 ? word : plural}`;
// Turns what each frame of a tab reported into the popup's site check card.
export function siteVerdict(frames) {
  const seen = frames.filter(Boolean);
  if (!seen.length) return {state: 'blocked', title: "Chrome won't let AuraSolve read this page", detail: 'Open your homework page, then open AuraSolve again.', pills: []};
  const sum = key => seen.reduce((total, frame) => total + (Number(frame[key]) || 0), 0);
  const single = sum('single'), multiple = sum('multiple'), fields = sum('fields');
  const total = single + multiple;
  const learned = seen.some(frame => frame.learned);
  const pills = [
    single && `${single} multiple choice`,
    multiple && `${multiple} select all`,
    fields && count(fields, 'answer box', 'answer boxes'),
    learned && 'Learned site',
  ].filter(Boolean);
  const builtIn = seen.some(frame => builtInSite(frame.host) && (frame.single || frame.multiple || frame.fields));
  const graded = seen.some(frame => frame.graded);
  if (total || builtIn) {
    if (graded) return {state: 'graded', title: 'This looks like a graded assignment', detail: 'AuraSolve is for practice, not graded work.', pills};
    const detail = total
      ? `Found ${count(total, 'multiple-choice question')}. Turn on Solve mode, then highlight ${total === 1 ? 'it' : 'a question'}.`
      : 'Turn on Solve mode, then highlight a question.';
    return {state: 'ok', title: 'This site works', detail, pills};
  }
  const origins = new Set(seen.map(frame => frame.origin));
  if (seen.some(frame => (frame.frames || []).some(origin => !origins.has(origin)))) {
    return {state: 'none', title: 'No multiple choice detected', detail: "Part of this page is embedded from another site, and Chrome won't let AuraSolve read it. A screenshot still works.", pills};
  }
  return {
    state: 'none',
    title: 'No multiple choice detected',
    detail: fields
      ? 'There are answer boxes here that Solve mode can try. A screenshot also works.'
      : "The questions may be images, or built in a way AuraSolve can't read. A screenshot still works.",
    pills,
  };
}
