/**
 * The brain: given recent chat context plus the newest message, decide whether
 * the message is directed at the bot, and if so, draft a reply.
 *
 * One single model call does both. Works with the xAI Grok API out of the box
 * and with any OpenAI-compatible API (OpenAI, OpenRouter, …) via env vars.
 */

const BASE_URL = (process.env.AI_BASE_URL || "https://api.x.ai/v1").replace(/\/+$/, "");
const MODEL = process.env.AI_MODEL || "grok-4.3";
const MAX_TOKENS = Number(process.env.AI_MAX_TOKENS) || 500;
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 30000;

export function getApiKey() {
  return (
    process.env.AI_API_KEY ||
    process.env.GROK_API_KEY ||
    process.env.XAI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    ""
  );
}

export function aiConfigured() {
  return Boolean(getApiKey());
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

/** Pull the {"directed": bool, "reply": "..."} object out of a model response. */
export function extractDecision(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  let obj = null;
  try {
    obj = JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*?\}/);
    if (m) {
      try {
        obj = JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const directed =
    obj.directed === true || obj.directed === "true" || obj.directed === 1;
  const reply = typeof obj.reply === "string" ? obj.reply.trim() : "";
  return { directed, reply };
}

function buildMessages({ transcript, userName, latestText, forced }) {
  const name = botName();
  const system = [
    `You are ${name}, a casual, helpful Discord bot chatting in a server.`,
    `Read the recent chat transcript and the LATEST message at the end.`,
    `Decide if the LATEST message is DIRECTED AT YOU (the assistant).`,
    `It is directed at you when it: mentions you, replies to your message, calls you by name, asks you something, or clearly continues a conversation with you.`,
    `Ordinary chatter between other people that is not addressed to you is NOT directed at you — stay quiet for those.`,
    `If directed, write a reply as ${name}: natural Discord tone, plain text, under 350 characters, no @mentions, no walls of text.`,
  ];
  if (forced) {
    system.push(
      `IMPORTANT: the latest message directly mentions you or replies to your message, so "directed" MUST be true.`,
    );
  }
  system.push(
    `Respond with ONLY a JSON object, no other text: {"directed": true or false, "reply": "your reply here, empty if not directed"}`,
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

/**
 * @returns {Promise<{directed: boolean, reply: string}>}
 */
export async function decideAndReply({ transcript, userName, latestText, forced }) {
  const messages = buildMessages({ transcript, userName, latestText, forced });
  const effort = process.env.AI_REASONING_EFFORT || "";

  // 1) Standard OpenAI-compatible chat completions (xAI still serves this as legacy)
  let res = await post("/chat/completions", {
    model: MODEL,
    messages,
    max_tokens: MAX_TOKENS,
    temperature: 0.7,
    ...(effort ? { reasoning_effort: effort } : {}),
  });

  // 2) xAI is moving models to the Responses API — fall back if chat completions 404s
  if (res.status === 404) {
    res = await post("/responses", {
      model: MODEL,
      max_output_tokens: MAX_TOKENS,
      input: messages.map((m) => ({ role: m.role, content: m.content })),
      ...(effort ? { reasoning: { effort } } : {}),
    });
  }

  if (!res.ok) {
    throw new Error(`AI API ${res.status}: ${String(res.text).slice(0, 300)}`);
  }

  let raw = "";
  if (res.json?.choices?.[0]?.message?.content) {
    raw = res.json.choices[0].message.content;
  } else if (res.json?.output_text) {
    raw = res.json.output_text;
  } else if (Array.isArray(res.json?.output)) {
    raw = res.json.output
      .flatMap((p) => (Array.isArray(p?.content) ? p.content : []))
      .map((c) => c?.text || "")
      .join("");
  }

  const decision = extractDecision(raw);
  if (decision) return decision;

  // Model ignored the JSON format. If the message is forced-directed, use the raw text.
  const fallbackReply = String(raw).trim().slice(0, 500);
  return { directed: Boolean(forced && fallbackReply), reply: forced ? fallbackReply : "" };
}

/** No AI key (or the API failed): very small local heuristic so the bot still works. */
export function fallbackDecision({ forced, latestText }) {
  const name = botName().toLowerCase();
  const text = String(latestText || "").toLowerCase();
  const named = text.includes(name) || text.includes("bot");
  const directed = Boolean(forced || named);
  return {
    directed,
    reply: directed
      ? `hey! my AI brain isn't connected right now (set AI_API_KEY in the Railway variables and I'll chat properly).`
      : "",
  };
}
