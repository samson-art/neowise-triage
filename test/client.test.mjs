import { test } from "node:test";
import assert from "node:assert/strict";
import { createTriageClient } from "../triage-client.mjs";

const READY = { status: "ready", topic: "delivery", draft: "черновик" };
const MANUAL = { status: "manual_review", topic: null, draft: null };
const UNUSABLE = "ИИ вернул непригодный ответ. Разберите заявку вручную.";
const SERVER = "Ошибка сервера. Разберите заявку вручную.";

const reply = (body, status = 200, headers = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
const failure = (reason) => reply(MANUAL, 200, { "X-Request-Id": "id-1", ...(reason && { "X-Failure-Reason": reason }) });

function setup(fetch) {
  const screen = {};
  const reset = (next) => { for (const key in screen) delete screen[key]; Object.assign(screen, next); };
  const view = {
    clear: () => reset({}),
    ready: (topic, draft) => reset({ topic, draft }),
    message: (text, requestId) => reset({ text, requestId }),
  };
  return { screen, client: createTriageClient({ fetch, view }) };
}

// fetch, ответы которого отпускаются вручную
function gated({ honorAbort }) {
  const calls = [];
  const fetch = (path, { signal }) => new Promise((resolve, reject) => {
    calls.push({ resolve, signal });
    if (honorAbort) signal.addEventListener("abort", () => reject(signal.reason));
  });
  return { calls, fetch };
}

test("C1: old draft disappears before the next answer, then the failure is shown", async () => {
  const { calls, fetch } = gated({ honorAbort: true });
  const { screen, client } = setup(fetch);
  const first = client.submit("a");
  calls[0].resolve(reply(READY));
  await first;
  assert.deepEqual(screen, { topic: "delivery", draft: "черновик" });
  const second = client.submit("b");
  assert.deepEqual(screen, {});
  calls[1].resolve(failure("bad_topic"));
  await second;
  assert.equal(screen.draft, undefined);
  assert.equal(screen.text, UNUSABLE);
});

test("C2: every failure kind has its message and no draft", async () => {
  const cases = [
    [failure("timeout"), "ИИ не ответил вовремя. Отправьте заявку ещё раз или разберите вручную."],
    [failure("model_error"), "Сервис ИИ недоступен. Разберите заявку вручную или повторите позже."],
    [failure("bad_json"), UNUSABLE],
    [failure("bad_shape"), UNUSABLE],
    [failure("bad_topic"), UNUSABLE],
    [failure("empty_draft"), UNUSABLE],
    [failure(), "ИИ не смог разобрать заявку. Разберите её вручную."],
    [failure("constructor"), "ИИ не смог разобрать заявку. Разберите её вручную."],
    [new TypeError("fetch failed"), "Нет связи с сервером. Проверьте подключение и повторите."],
    [reply({ status: "invalid_input" }, 400), "Заявка не принята. Проверьте текст: он не должен быть пустым или больше 100 КБ."],
    [reply({ status: "server_error" }, 500), SERVER],
    [reply(READY, 502), SERVER],
    [reply("<html>"), SERVER],
    [reply("null"), SERVER],
    [reply({ status: "ready", topic: "delivery" }), SERVER],
  ];
  for (const [outcome, message] of cases) {
    let next = reply(READY);
    const { screen, client } = setup(async () => { if (next instanceof Error) throw next; return next; });
    await client.submit("a");
    next = outcome;
    await client.submit("b");
    assert.equal(screen.text, message);
    assert.equal(screen.draft, undefined);
  }
});

test("C3: empty input cancels the pending request", async () => {
  const { calls, fetch } = gated({ honorAbort: false });
  const { screen, client } = setup(fetch);
  const pending = client.submit("a");
  await client.submit("   ");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].signal.aborted);
  calls[0].resolve(reply(READY));
  await pending;
  assert.deepEqual(screen, { text: "Введите текст заявки", requestId: undefined });
});

for (const honorAbort of [true, false]) {
  test(`C4: a late first answer never wins (fetch honors abort: ${honorAbort})`, async () => {
    const { calls, fetch } = gated({ honorAbort });
    const { screen, client } = setup(fetch);
    const first = client.submit("a");
    const second = client.submit("b");
    assert.ok(calls[0].signal.aborted);
    calls[1].resolve(reply({ ...READY, draft: "второй" }));
    await second;
    calls[0].resolve(reply({ ...READY, draft: "первый" }));
    await first;
    assert.equal(screen.draft, "второй");
  });
}

test("C6: a silent server ends with a connection message", async () => {
  const { fetch } = gated({ honorAbort: true });
  const screen = {};
  const view = { clear: () => {}, ready: () => {}, message: (text) => { screen.text = text; } };
  await createTriageClient({ fetch, view, timeoutMs: 20 }).submit("a");
  assert.equal(screen.text, "Нет связи с сервером. Проверьте подключение и повторите.");
});

test("C5: request id is shown on failure", async () => {
  const { screen, client } = setup(async () => failure("timeout"));
  await client.submit("a");
  assert.equal(screen.requestId, "id-1");
});
