// Summarize NYT reader notes into short tips with the Claude API, so synced recipes get a
// Reader tips section without a chat. Off unless ANTHROPIC_API_KEY is set.

const DEFAULT_MODEL = "claude-haiku-5-5";
const MAX_NOTES = 15;

const INSTRUCTIONS = `You summarize reader notes on a recipe for a home cook's recipe app.
Write 2 to 6 short tips, one per line, each starting with "- ".
Keep changes readers actually tested and practical feedback: timing, heat, amounts, substitutions, additions, what worked or didn't. When several readers agree, say so (for example, "Several readers...").
Skip notes that only argue about authenticity or tradition, and skip off-topic notes.
Paraphrase in plain American English; never quote readers or name them. Don't use em dashes.
If no note has useful cooking advice, reply with exactly: NONE`;

/**
 * @returns {null | ((recipeName: string, notes: {text: string, recommendedCount: number}[]) => Promise<string|null>)}
 *   null when no API key is configured; the function returns tip lines, or null when there is nothing useful.
 */
export function makeSummarizer({ apiKey = process.env.ANTHROPIC_API_KEY, model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL, fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) return null;
  return async (recipeName, notes) => {
    if (!notes?.length) return null;
    const list = notes.slice(0, MAX_NOTES)
      .map((n, i) => `${i + 1}. (${n.recommendedCount} readers found this helpful) ${n.text.replace(/\s+/g, " ").trim()}`)
      .join("\n");
    const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 1000,
        system: INSTRUCTIONS,
        messages: [{ role: "user", content: `Recipe: ${recipeName}\n\nMost helpful reader notes:\n${list}` }],
      }),
    });
    if (!res.ok) throw new Error(`Claude API returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    let text = data.content?.filter(b => b.type === "text").map(b => b.text).join("\n").trim() || "";
    // Cut off at the length limit: drop the unfinished last tip rather than save half a sentence.
    if (data.stop_reason === "max_tokens") text = text.split("\n").slice(0, -1).join("\n").trim();
    return !text || text === "NONE" ? null : text;
  };
}
