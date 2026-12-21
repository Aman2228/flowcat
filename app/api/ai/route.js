import { NextResponse } from "next/server";

const MODEL = "gemini-2.5-flash";

async function callGemini(prompt, jsonMode = false) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set in Vercel Environment Variables.");
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: jsonMode
          ? { responseMimeType: "application/json", temperature: 0.2 }
          : { temperature: 0.4 },
      }),
    }
  );

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API error (${res.status})`);
  }
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

export async function POST(req) {
  try {
    const body = await req.json();

    if (body.mode === "replan") {
      const { instruction, blocks, categories, settings } = body;
      const prompt = `You are a calm, realistic daily schedule engine.
Update the user's schedule for today based on their instruction.

RULES:
- Keep ALL blocks that already have a "status" ("done", "partial", "missed") untouched.
- Respect dayStart (${settings.dayStart}) and dayEnd (${settings.dayEnd}), and keep 20-30% buffer/flex time.
- Match peak-energy categories to peak hours (${settings.peakStart}–${settings.peakEnd}) when possible.
- Valid block types: "session", "buffer", "break", "meal", "fixed".
- Valid category IDs (only for type "session", else ""): ${categories.map((c) => `${c.id} (${c.label}, ${c.energy})`).join(", ")}.
- Times must be 24-hour "HH:MM" with end > start.
- Return ONLY a JSON object: { "blocks": [ { "id": "...", "type": "...", "start": "HH:MM", "end": "HH:MM", "title": "...", "detail": "...", "category": "...", "status": "..." } ], "summary": "1 short sentence explaining what changed" }

Current blocks:
${JSON.stringify(blocks)}

User instruction:
"${instruction}"`;

      const raw = await callGemini(prompt, true);
      const parsed = JSON.parse(raw);
      return NextResponse.json(parsed);
    }

    if (body.mode === "review") {
      const { summary } = body;
      const prompt = `You are a blunt, supportive exam & interview performance coach.
Analyze this user's last 7 days of data and return ONLY a JSON object:
{ "bullets": ["bullet 1", "bullet 2", "bullet 3"] }

Rules:
- Exactly 3 short, specific, actionable bullet points.
- No fluff, no generic motivation, no greetings.
- Point out real patterns (e.g., missed evening sessions, low accuracy at low energy, overpacked days, or strong streaks).

Last 7 days data:
${JSON.stringify(summary)}`;

      const raw = await callGemini(prompt, true);
      const parsed = JSON.parse(raw);
      return NextResponse.json(parsed);
    }

    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err.message || "AI request failed" }, { status: 500 });
  }
}
