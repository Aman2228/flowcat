import { NextResponse } from "next/server";

const MODEL = "gemini-3.5-flash";

async function callGemini(parts, jsonMode = false) {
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
        contents: [{ parts }],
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
      const { instruction, audioBase64, audioMimeType, blocks, categories, settings, currentTime } = body;

      const basePrompt = `You are a calm, realistic daily schedule engine.
Update the user's schedule for today based on their text or voice instruction.

RULES:
- Current local time is ${currentTime || "unknown"}.
- Keep ALL blocks that already have a "status" ("done", "partial", "missed") completely untouched.
- Respect dayStart (${settings.dayStart}) and dayEnd (${settings.dayEnd}), and preserve 20-30% buffer/flex time where possible.
- Match peak-energy categories to peak hours (${settings.peakStart}–${settings.peakEnd}) when possible.
- Valid block types: "session", "buffer", "break", "meal", "fixed".
- Valid category IDs (only for type "session", else ""): ${categories.map((c) => `${c.id} (${c.label}, ${c.energy})`).join(", ")}.
- Times must be 24-hour "HH:MM" with end > start.
- Return ONLY a JSON object:
{
  "transcript": "what the user said if audio was provided, else empty string",
  "summary": "1 short plain-English sentence explaining what changed",
  "blocks": [
    { "id": "...", "type": "...", "start": "HH:MM", "end": "HH:MM", "title": "...", "detail": "...", "category": "...", "status": "..." }
  ]
}

Current blocks:
${JSON.stringify(blocks)}

${instruction ? `User text instruction:\n"${instruction}"` : "Listen to the attached voice instruction and update the schedule accordingly."}`;

      const parts = [{ text: basePrompt }];
      if (audioBase64) {
        parts.push({
          inlineData: {
            mimeType: audioMimeType || "audio/webm",
            data: audioBase64,
          },
        });
      }

      const raw = await callGemini(parts, true);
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

      const raw = await callGemini([{ text: prompt }], true);
      const parsed = JSON.parse(raw);
      return NextResponse.json(parsed);
    }

    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err.message || "AI request failed" }, { status: 500 });
  }
}
