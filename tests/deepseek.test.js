import test from "node:test";
import assert from "node:assert/strict";
import {answerQuiz, askOpenAI, pickModel, solveWithOpenAI} from "../server/openai.js";
import {estimateCostUsd} from "../server/stats.js";

const solution = {
  answer: "5",
  choices: [],
  explanation: "Divide by 2.",
  confidence: 0.99,
  supported: true,
  limitation: "",
  actions: [],
};
const completed = text => ({ok: true, json: async () => ({status: "completed", output: [{type: "reasoning", content: [{type: "reasoning_text", text: "work"}]}, {type: "message", content: [{type: "output_text", text}]}]})});

async function withDeepSeek(run) {
  const original = globalThis.fetch;
  const previous = {
    deepseek: process.env.DEEPSEEK_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    model: process.env.DEEPSEEK_MODEL,
  };
  process.env.DEEPSEEK_API_KEY = "deepseek-test";
  process.env.OPENAI_API_KEY = "openai-test";
  delete process.env.DEEPSEEK_MODEL;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({url, body: JSON.parse(options.body)});
    return completed(JSON.stringify(solution));
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
    for (const [key, name] of [["DEEPSEEK_API_KEY", "deepseek"], ["OPENAI_API_KEY", "openai"], ["DEEPSEEK_MODEL", "model"]]) {
      if (previous[name] === undefined) delete process.env[key];
      else process.env[key] = previous[name];
    }
  }
}

test("a DeepSeek key answers with flash and ignores a saved OpenAI model", async () => {
  await withDeepSeek(async calls => {
    const image = "data:image/png;base64,fixture";
    await solveWithOpenAI({question: "Which graph?", fields: [], dropTargets: [], limitations: [], image, imageBased: true}, "explain", "gpt-5-mini");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.deepseek.com/v1/responses");
    assert.equal(calls[0].body.model, "deepseek-flash");
    assert.equal(calls[0].body.reasoning.effort, "high");
    assert.equal(calls[0].body.text.format.strict, undefined);
    assert.equal(calls[0].body.text.format.type, "json_schema");
    assert.equal(calls[0].body.input[0].content[1].type, "input_image");
    assert.equal(pickModel("gpt-5"), "deepseek-flash");
    assert.equal(pickModel("deepseek-v4-pro"), "deepseek-v4-pro");
  });
});

test("an ordinary blank is one high-effort flash call", async () => {
  await withDeepSeek(async calls => {
    globalThis.fetch = async (url, options) => {
      calls.push({url, body: JSON.parse(options.body)});
      return completed(JSON.stringify({...solution, actions: undefined, answers: {blank_1: "5"}}));
    };
    const result = await solveWithOpenAI({question: "Solve 2x = 10", fields: [{id: "x", kind: "text", label: "x"}], dropTargets: [], limitations: []}, "field", "gpt-5");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.model, "deepseek-flash");
    assert.equal(calls[0].body.reasoning.effort, "high");
    assert.equal(result.actions[0].value, "5");
  });
});

test("a missing DeepSeek model does not fall back to an OpenAI model name", async () => {
  const original = globalThis.fetch;
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "deepseek-test";
  const models = [];
  globalThis.fetch = async (_url, options) => {
    const model = JSON.parse(options.body).model;
    models.push(model);
    return {ok: false, status: 404, text: async () => '{"error":{"message":"The model does not exist"}}'};
  };
  try {
    await assert.rejects(
      solveWithOpenAI({question: "Solve 2x = 10", fields: [], dropTargets: [], limitations: []}, "explain"),
      /DeepSeek request failed \(404\)/,
    );
    assert.deepEqual(models, ["deepseek-flash"]);
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  }
});

test("chat on DeepSeek maps medium effort to high and keeps low effort", async () => {
  await withDeepSeek(async calls => {
    await askOpenAI({messages: [{role: "user", content: "Solve this"}], image: "data:image/png;base64,AAAA", solve: true});
    await askOpenAI({messages: [{role: "user", content: "Hi"}]});
    await askOpenAI({messages: [{role: "user", content: "Solve this"}], image: "data:image/png;base64,AAAA", solve: true, effort: "none"});
    assert.equal(calls[0].body.model, "deepseek-flash");
    assert.equal(calls[0].body.reasoning.effort, "high");
    assert.equal(calls[1].body.reasoning.effort, "low");
    assert.equal(calls[2].body.reasoning.effort, "none");
    assert.match(calls[0].url, /api\.deepseek\.com/);
  });
});

test("a DeepSeek quiz thinks briefly, then retries with thinking off", async () => {
  await withDeepSeek(async calls => {
    let n = 0;
    globalThis.fetch = async (_url, options) => {
      calls.push({body: JSON.parse(options.body)});
      n += 1;
      if (n === 1) return completed("not json");
      return completed(JSON.stringify({answers: [{id: "q1", choices: ["A"], blanks: []}]}));
    };
    const answers = await answerQuiz([{id: "q1", kind: "radio", title: "Pick A", options: ["A", "B"]}], undefined, {strong: true});
    assert.equal(calls[0].body.reasoning.effort, "low");
    assert.equal(calls[1].body.reasoning.effort, "none");
    assert.equal(answers[0].choices[0], "A");
  });
});

test("flash spend uses the peak cache-miss rate", () => {
  assert.equal(estimateCostUsd("deepseek-flash", 1_000_000, 1_000_000), 1.5);
});

test("solveWithOpenAI parses fenced DeepSeek JSON and falls back to lower effort on incomplete output", async () => {
  await withDeepSeek(async calls => {
    let n = 0;
    globalThis.fetch = async (_url, options) => {
      calls.push({body: JSON.parse(options.body)});
      n += 1;
      if (n === 1) return {ok: true, json: async () => ({status: "incomplete", output: []})};
      return completed("```json\n" + JSON.stringify({...solution, actions: undefined, answers: {blank_1: "5"}}) + "\n```");
    };
    const result = await solveWithOpenAI({question: "Solve 2x = 10", fields: [{id: "x", kind: "text", label: "x"}], dropTargets: [], limitations: []}, "field", "gpt-5");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].body.reasoning.effort, "high");
    assert.equal(calls[1].body.reasoning.effort, "low");
    assert.equal(result.actions[0].value, "5");
  });
});
