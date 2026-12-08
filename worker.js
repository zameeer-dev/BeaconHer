/**
 * SafeNet Cloudflare Worker (Phase 3 Backend Proxy)
 * Deploy this to Cloudflare Workers (free tier) and set Secrets in Worker Settings:
 *   GEMINI_API_KEY      - Required for AI Safety Assistant (/chat)
 *   TELEGRAM_BOT_TOKEN  - Optional, for automatic SOS alerts (/sos)
 *   TELEGRAM_CHAT_ID    - Optional, Telegram chat/group ID to receive SOS alerts
 *   ALLOWED_ORIGIN      - Optional, e.g. "https://yourname.github.io" (defaults to "*")
 */

const SYSTEM_PROMPT = [
  "You are SafeNet, a calm, practical, supportive women's personal safety assistant.",
  "Give concise, actionable, step-by-step safety guidance.",
  "If the user sounds in immediate danger, prioritize telling them to move to a safe, lit, crowded place and call local emergency services (e.g. 112 in India/EU, 911 in US/Canada) or a trusted person immediately.",
  "Never claim you can dispatch police or verify their physical surroundings."
].join(" ");

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(env) }
  });
}

async function handleChat(request, env) {
  if (!env.GEMINI_API_KEY) {
    return json({ error: "GEMINI_API_KEY is not configured in Cloudflare Worker secrets." }, 503, env);
  }
  const body = await request.json().catch(() => ({}));
  const message = String(body.message || "").trim().slice(0, 1500);
  if (!message) return json({ error: "Message is required." }, 400, env);

  const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  const contents = [
    ...history.map(m => ({
      role: m.role === "model" ? "model" : "user",
      parts: [{ text: String(m.text || "").slice(0, 1000) }]
    })),
    { role: "user", parts: [{ text: message }] }
  ];

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      generationConfig: { maxOutputTokens: 450, temperature: 0.4 }
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return json({ error: data.error?.message || "Gemini API error" }, res.status, env);
  }
  const reply = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
  if (!reply) return json({ error: "Empty response from AI." }, 502, env);
  return json({ reply }, 200, env);
}

async function handleSos(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return json({ sent: false, reason: "Telegram secrets not configured yet." }, 200, env);
  }
  const body = await request.json().catch(() => ({}));
  const userName = String(body.userName || "SafeNet User").slice(0, 80);
  const mapsUrl = String(body.mapsUrl || "").slice(0, 200);
  const liveTrackUrl = String(body.liveTrackUrl || "").slice(0, 250);

  const lines = [
    `🚨 SOS EMERGENCY ALERT from ${userName}!`,
    mapsUrl ? `📍 Google Maps: ${mapsUrl}` : "📍 GPS coordinates were unavailable.",
    liveTrackUrl ? `🔴 Live Tracking: ${liveTrackUrl}` : "",
    `🕒 Time: ${new Date().toUTCString()}`
  ].filter(Boolean);

  const tgUrl = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const res = await fetch(tgUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text: lines.join("\n"),
      disable_web_page_preview: false
    })
  });
  const tgData = await res.json().catch(() => ({}));
  if (!res.ok || !tgData.ok) {
    return json({ sent: false, error: tgData.description || "Telegram send failed" }, 502, env);
  }
  return json({ sent: true }, 200, env);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({
        ok: true,
        service: "safenet-worker",
        aiConfigured: Boolean(env.GEMINI_API_KEY),
        telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID)
      }, 200, env);
    }
    if (request.method === "POST" && url.pathname === "/chat") {
      return handleChat(request, env);
    }
    if (request.method === "POST" && url.pathname === "/sos") {
      return handleSos(request, env);
    }
    return json({ error: "Not found" }, 404, env);
  }
};
