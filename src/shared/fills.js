import {matchOption} from './form-answer.js';

// The screenshot solver replies in the same Fill / Steps shape as the
// working screenshot button. Pull just the lines that should be entered.
export function fillsFromReply(reply) {
  const text = String(reply || '').replace(/\r/g, '');
  const matched = text.match(/(?:^|\n)Fill:\s*([\s\S]*?)(?=\n\s*Steps:|$)/i);
  const body = matched ? matched[1] : '';
  return body.split('\n').map(line => line.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
}

export function shotPrompt(question) {
  const lines = [
    'Read the entire question in the screenshot. Use every word, number, formula, table, diagram, and picture. The subject can be anything.',
    'Reply in exactly this shape and nothing else:',
    'Fill:',
    '<only what to type, or the exact choice text, one line per blank>',
    'Steps:',
    '- one short step',
  ];
  const seen = String(question?.title || '').trim();
  if (seen) {
    lines.push('Visible text from the question:');
    lines.push(seen.slice(0, 4000));
  }
  const options = Array.isArray(question?.options) ? question.options.map(String).filter(Boolean).slice(0, 40) : [];
  if (options.length) {
    lines.push('Copy each Fill line exactly from these choices:');
    lines.push(...options.map(option => `- ${option}`));
  }
  if (question?.kind === 'date') lines.push('Write the Fill line as YYYY-MM-DD.');
  if (question?.kind === 'time') lines.push('Write the Fill line as HH:MM in 24-hour time.');
  const blanks = Array.isArray(question?.blanks) ? question.blanks : [];
  if (blanks.length) {
    lines.push('Write one Fill line per blank, in this order.');
    blanks.forEach((blank, index) => {
      const choices = Array.isArray(blank?.options) ? blank.options.map(String).filter(Boolean).slice(0, 30) : [];
      const label = String(blank?.label || 'answer').slice(0, 200);
      lines.push(choices.length ? `Blank ${index + 1} (${label}): ${choices.join(' | ')}` : `Blank ${index + 1}: ${label}`);
    });
  }
  return lines.join('\n');
}

export function answerFromFills(question, fills) {
  const lines = (Array.isArray(fills) ? fills : []).map(line => String(line).trim()).filter(Boolean);
  const options = Array.isArray(question?.options) ? question.options : [];
  const kind = question?.kind;
  if (kind === 'radio' || kind === 'dropdown') {
    const pick = lines.map(line => matchOption(options, line)).find(Boolean) || lines[0] || '';
    return {choices: pick ? [pick] : [], text: pick, blanks: lines, rows: []};
  }
  if (kind === 'checkbox') {
    const picks = lines.map(line => matchOption(options, line)).filter(Boolean);
    return {choices: picks.length ? picks : lines, text: '', blanks: lines, rows: []};
  }
  if (kind === 'grid' || kind === 'checkgrid') {
    const rows = (question.rows || []).map((row, index) => ({row, choices: lines[index] ? [lines[index]] : []}));
    return {choices: [], text: '', blanks: lines, rows};
  }
  return {choices: [], text: lines[0] || '', blanks: lines, rows: []};
}
