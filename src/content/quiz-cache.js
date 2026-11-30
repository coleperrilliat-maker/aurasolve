import {sendExtension} from '../shared/messaging.js';

// Five questions share one request. Highlighting fills a question as soon as its
// batch is back, without waiting for the rest of the page.
const BATCH = 5;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

export function createQuizCache() {
  const byId = new Map();
  let generation = 0;
  let pending = null;
  let expected = new Set();
  const batches = new Map();
  let pulse = deferred();

  function wake() {
    const current = pulse;
    pulse = deferred();
    current.resolve();
  }

  return {
    prime(questions, {strong = false, delayMs = 0, onAnswer} = {}) {
      const token = ++generation;
      byId.clear();
      batches.clear();
      const list = Array.isArray(questions) ? questions : [];
      expected = new Set(list.map(question => String(question.id)));
      const chunks = [];
      for (let index = 0; index < list.length; index += BATCH) chunks.push(list.slice(index, index + BATCH));
      pending = (async () => {
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        if (token !== generation) return byId;
        for (const chunk of chunks) {
          if (token !== generation) return byId;
          const ids = chunk.map(question => String(question.id));
          const job = sendExtension({type: 'quizPrefetch', questions: chunk, strong: Boolean(strong)}).then(data => {
            if (token !== generation) return byId;
            for (const answer of data?.answers || []) {
              const id = String(answer.id);
              byId.set(id, answer);
              try { onAnswer?.(id, answer); } catch (error) { console.warn('AuraSolve:', error.message); }
            }
            return byId;
          }).catch(error => {
            console.warn('AuraSolve:', error.message);
            return byId;
          });
          for (const id of ids) batches.set(id, job);
          wake();
          await job;
          wake();
        }
        return byId;
      })().finally(() => {
        if (token === generation) pending = null;
        wake();
      });
      return pending;
    },
    cancel() {
      generation += 1;
      pending = null;
      expected = new Set();
      batches.clear();
      wake();
    },
    peek(id) {
      const key = String(id);
      return byId.has(key) ? byId.get(key) : null;
    },
    async get(id) {
      const key = String(id);
      const token = generation;
      while (token === generation) {
        if (byId.has(key)) return byId.get(key);
        const job = batches.get(key);
        if (job) {
          await job;
          return token === generation ? byId.get(key) || null : null;
        }
        if (!pending || !expected.has(key)) return null;
        const wait = pulse.promise;
        if (byId.has(key)) return byId.get(key);
        if (batches.has(key) || !pending || !expected.has(key) || token !== generation) continue;
        await wait;
      }
      return null;
    },
    async ready() {
      if (pending) await pending;
      return byId;
    },
  };
}

export function asFormAnswer(answer, rows = []) {
  const choices = Array.isArray(answer?.choices) ? answer.choices : [];
  const blanks = Array.isArray(answer?.blanks) ? answer.blanks : [];
  return {
    choices,
    text: blanks[0] || '',
    rows: rows.map((row, index) => ({row, choices: blanks[index] ? [blanks[index]] : []})),
    blanks,
  };
}
