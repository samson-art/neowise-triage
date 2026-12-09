const UNUSABLE = "ИИ вернул непригодный ответ. Разберите заявку вручную.";
const REASONS = {
  timeout: "ИИ не ответил вовремя. Отправьте заявку ещё раз или разберите вручную.",
  model_error: "Сервис ИИ недоступен. Разберите заявку вручную или повторите позже.",
  bad_json: UNUSABLE,
  bad_shape: UNUSABLE,
  bad_topic: UNUSABLE,
  empty_draft: UNUSABLE,
};
const MANUAL = "ИИ не смог разобрать заявку. Разберите её вручную.";
const NETWORK = "Нет связи с сервером. Проверьте подключение и повторите.";
const REJECTED = "Заявка не принята. Проверьте текст: он не должен быть пустым или больше 100 КБ.";
const SERVER = "Ошибка сервера. Разберите заявку вручную.";

export function createTriageClient({ fetch, view, timeoutMs = 5000 }) {
  let current;
  return {
    async submit(text) {
      current?.abort();
      const mine = (current = new AbortController());
      view.clear();
      if (!text.trim()) return view.message("Введите текст заявки");

      let reply = null;
      let body = null;
      // не AbortSignal.any: его нет в Node 20.0–20.2
      const timer = setTimeout(() => mine.abort(), timeoutMs);
      try {
        reply = await fetch("/api/triage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: mine.signal,
        });
        body = await reply.json();
      } catch {
        // нет reply: сеть или таймаут; есть reply без body: не JSON
      } finally {
        clearTimeout(timer);
      }
      // устаревший ответ мог прийти и разобраться уже после abort
      if (mine !== current) return;

      if (!reply) return view.message(NETWORK);
      const requestId = reply.headers.get("X-Request-Id") ?? undefined;
      if (reply.status === 400) return view.message(REJECTED, requestId);
      if (reply.status === 200 && body?.status === "manual_review") {
        const reason = reply.headers.get("X-Failure-Reason");
        return view.message(Object.hasOwn(REASONS, reason) ? REASONS[reason] : MANUAL, requestId);
      }
      if (reply.status === 200 && body?.status === "ready"
        && typeof body.topic === "string" && typeof body.draft === "string") {
        return view.ready(body.topic, body.draft);
      }
      view.message(SERVER, requestId);
    },
  };
}
