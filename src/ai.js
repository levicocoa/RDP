/**
 * The brain: given recent chat context plus the newest message, decide whether
 * the message is directed at the bot, and if so, draft a reply.
 *
 * One single model call does both. Defaults are hardcoded to the xingchi API
 * with GPT-6.1 Sol over the OpenAI Responses API (same setup as the Codex CLI
 * config). Env vars (AI_BASE_URL / AI_MODEL / AI_API_KEY / AI_API_STYLE …)
 * override everything.
 */

const DEFAULT_BASE_URL = "https://api.xingchiapi.com/v1";
const DEFAULT_MODEL = "gpt-6.1-sol";
// Preconfigured key for the xingchi API. Override with AI_API_KEY to use your own.
const DEFAULT_API_KEY =
  "sk-953c2a5950bf9d73b4b7fa2f8ba0ad7e5985ab318222276c033484e4e19fbceb";
// Sent by the working Codex CLI setup; harmless for other OpenAI-compatible APIs.
const DEFAULT_EXTRA_HEADERS = { "x-openai-actor-authorization": "local-image-extension" };

const BASE_URL = (process.env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
const MODEL = process.env.AI_MODEL || DEFAULT_MODEL;
const MAX_TOKENS = Number(process.env.AI_MAX_TOKENS) || 2000;
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 30000;
// GPT-6.1 Sol's floor is "low" — fast + cheap for chat replies. "" disables.
const EFFORT = process.env.AI_REASONING_EFFORT !== undefined ? process.env.AI_REASONING_EFFORT : "low";
// "responses" = OpenAI Responses API (what gpt-6.1-sol / xingchi use), "chat" = chat completions.
const STYLE = (process.env.AI_API_STYLE || "responses").toLowerCase();

export function getApiKey() {
  return (
    process.env.AI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    process.env.GROK_API_KEY ||
    process.env.XAI_API_KEY ||
    DEFAULT_API_KEY
  );
}

export function aiConfigured() {
  return Boolean(getApiKey());
}

export function aiInfo() {
  return { baseUrl: BASE_URL, model: MODEL, style: STYLE, key: getApiKey() ? "set" : "MISSING" };
}

export function botName() {
  return process.env.BOT_NAME || "WeirdlyBot";
}

async function post(path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${getApiKey()}`,
      ...DEFAULT_EXTRA_HEADERS,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  return { ok: res.ok, status: res.status, json, text };
}

/**
 * Pull the {"directed": bool, "reply": "..."} object out of a model response.
 * Tolerant: fenced JSON, single-quoted JSON, key:value regex, and — as a last
 * resort — plain prose treated as a reply.
 */
export function extractDecision(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();

  const tryParse = (s) => {
    try {
      const o = JSON.parse(s);
      return o && typeof o === "object" ? o : null;
    } catch {
      return null;
    }
  };
  const fromObject = (obj) => ({
    directed: obj.directed === true || obj.directed === "true" || obj.directed === 1,
    reply: typeof obj.reply === "string" ? obj.reply.trim() : "",
  });

  let obj = tryParse(t);
  if (!obj) {
    const m = t.match(/\{[\s\S]*\}/);
    if (m) {
      obj = tryParse(m[0]) || tryParse(m[0].replace(/'/g, '"'));
    }
  }
  if (obj) return fromObject(obj);

  // Single-quoted or broken-JSON shape: pull the keys with regex.
  const d = t.match(/['"]?directed['"]?\s*[:=]\s*(true|false)/i);
  if (d) {
    const r = t.match(/['"]?reply['"]?\s*[:=]\s*['"]([\s\S]*?)['"]/i);
    return { directed: d[1].toLowerCase() === "true", reply: (r?.[1] || "").trim() };
  }

  // Model ignored the format completely and wrote prose — treat it as the reply.
  if (!/^\s*[[{]/.test(t) && t.length <= 600) return { directed: true, reply: t };

  return null;
}

function buildMessages({ transcript, userName, latestText, forced }) {
  const name = botName();
  const system = [
    `You are ${name}, a casual, helpful Discord bot chatting in a server.`,
    `Read the recent chat transcript and the LATEST message at the end.`,
    `Decide if the LATEST message is DIRECTED AT YOU (the assistant), and if so reply to it.`,
    `Treat it as directed when ANY of these hold: it mentions you, replies to your message, calls you by name, asks a question, greets you or the room (hi, hello, hey, yo, sup, ping, test), continues a recent conversation you were part of, or is ambiguous but plausibly addressed to you.`,
    `Treat it as NOT directed ONLY when it is clearly two or more OTHER people talking to each other and nothing invites your input.`,
    `When in doubt, REPLY — people enabled you in this channel because they want you to talk.`,
    `Reply as ${name}: natural Discord tone, plain text, under 350 characters, no @mentions, no walls of text.`,
  ];
  if (forced) {
    system.push(
      `IMPORTANT: the latest message directly mentions you or replies to your message, so "directed" MUST be true.`,
    );
  }
  system.push(
    `Respond with ONLY a JSON object, no other text: {"directed": true or false, "reply": "your reply here, empty string if not directed"}`,
  );

  const user = [
    `Recent chat (oldest first):`,
    transcript,
    ``,
    `LATEST message from ${userName}: ${latestText}`,
  ].join("\n");

  return [
    { role: "system", content: system.join(" ") },
    { role: "user", content: user },
  ];
}

function requestFor(style, withEffort, messages) {
  const effort = withEffort ? EFFORT : "";
  if (style === "chat") {
    return {
      path: "/chat/completions",
      body: {
        model: MODEL,
        messages,
        max_tokens: MAX_TOKENS,
        ...(effort ? { reasoning_effort: effort } : {}),
      },
    };
  }
  return {
    path: "/responses",
    body: {
      model: MODEL,
      input: messages.map((m) => ({ role: m.role, content: m.content })),
      max_output_tokens: MAX_TOKENS,
      ...(effort ? { reasoning: { effort } } : {}),
    },
  };
}

function extractText(json) {
  if (!json) return "";
  const chatContent = json.choices?.[0]?.message?.content;
  if (chatContent) {
    return typeof chatContent === "string"
      ? chatContent
      : Array.isArray(chatContent)
        ? chatContent.map((p) => p?.text || p?.content || "").join("")
        : String(chatContent);
  }
  if (json.output_text) return json.output_text;
  if (Array.isArray(json.output)) {
    return json.output
      .flatMap((p) => (Array.isArray(p?.content) ? p.content : []))
      .map((c) => c?.text || "")
      .join("");
  }
  return "";
}

function isNetworkError(err) {
  return (
    err?.name === "TimeoutError" ||
    err?.name === "AbortError" ||
    /fetch failed|network|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|socket/i.test(String(err?.message))
  );
}

/**
 * @returns {Promise<{directed: boolean, reply: string}>}
 */
export async function decideAndReply({ transcript, userName, latestText, forced }) {
  const messages = buildMessages({ transcript, userName, latestText, forced });
  const order = STYLE === "chat" ? ["chat", "responses"] : ["responses", "chat"];
  // Preferred endpoint first, then the other; each with reasoning effort, then without.
  const ladder = [];
  for (const withEffort of [true, false]) {
    for (const style of order) ladder.push({ style, withEffort });
  }

  let lastErr = null;
  for (const step of ladder) {
    const { path, body } = requestFor(step.style, step.withEffort, messages);
    let res;
    try {
      res = await post(path, body);
    } catch (err) {
      if (isNetworkError(err)) throw err; // network is down — don't retry the ladder
      lastErr = err;
      continue;
    }
    if (!res.ok) {
      lastErr = new Error(`AI API ${res.status} (${step.style}${step.withEffort ? "" : ", no effort"}): ${String(res.text).slice(0, 250)}`);
      continue;
    }
    const raw = extractText(res.json);
    const decision = extractDecision(raw);
    if (decision) return decision;

    // Unparseable output — if the message is forced-directed, use the raw text.
    const fallbackReply = String(raw).trim().slice(0, 500);
    return { directed: Boolean(forced && fallbackReply), reply: forced ? fallbackReply : "" };
  }
  throw lastErr || new Error("AI call failed");
}

/** No AI key (or every API attempt failed): local heuristic so the bot still talks. */
export function fallbackDecision({ forced, latestText }) {
  const name = botName().toLowerCase();
  const text = String(latestText || "").toLowerCase();
  const named = text.includes(name) || /\b(bot|robot)\b/.test(text);
  const greeting = /\b(hi|hello|hey|yo|sup|ping|test|good (morning|afternoon|evening))\b/.test(text);
  const question = text.includes("?");
  const directed = Boolean(forced || named || greeting || question);
  return {
    directed,
    reply: directed
      ? `hey! I'm having trouble reaching my AI brain right now (API error) — but I heard you. I'll be back in a bit.`
      : "",
  };
}
