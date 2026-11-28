// Read-only access to NYT Cooking's own JSON endpoints (no official API exists).
// Endpoints and headers follow bramboe/nyt-cooking-mcp (MIT).

const SITE = "https://cooking.nytimes.com";
const HEADERS = {
  "x-cooking-api": "cooking-frontend",
  accept: "*/*",
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
};

export class NytAuthError extends Error {}
export class NytRateLimitError extends Error {}

/**
 * Pull the numeric NYT user id (regi_id) out of whatever the user pasted:
 * the bare number, a regi_cookie value ("regi_id=123|..."), or a Recipe Box request URL.
 */
export function parseUserId(input) {
  const text = String(input || "").trim();
  const match = text.match(/regi_id=(\d+)/) || text.match(/\/users\/(\d+)/) || text.match(/^(\d+)$/);
  return match ? match[1] : null;
}

export default class NytCookingClient {
  constructor({ cookie, userId, fetchImpl = globalThis.fetch } = {}) {
    this.cookie = cookie || null;
    this.userId = userId || null;
    this.fetch = fetchImpl;
  }

  async _get(path, params = null) {
    const url = new URL(path, SITE);
    if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const headers = { ...HEADERS };
    if (this.cookie) headers.cookie = `NYT-S=${this.cookie}`;
    const res = await this.fetch(url, { headers });
    if (res.status === 401 || res.status === 403) {
      throw new NytAuthError("NYT Cooking rejected the request: the NYT-S cookie is missing, expired, or blocked. Re-enter it at /setup/nyt.");
    }
    if (res.status === 429) throw new NytRateLimitError("NYT Cooking returned 429 Too Many Requests.");
    if (res.status === 404) throw new Error(`NYT Cooking has nothing at ${url.pathname}.`);
    if (!res.ok) throw new Error(`NYT Cooking returned HTTP ${res.status}.`);
    try {
      return await res.json();
    } catch {
      throw new Error("NYT Cooking's response was not JSON (it may have served a block or login page).");
    }
  }

  /** One page of the signed-in user's saved recipes: { collectables: [...], collectables_count }. */
  async recipeBox(page = 1, perPage = 48) {
    if (!this.cookie || !this.userId) throw new NytAuthError("NYT Cooking is not connected. Enter your cookie and user id at /setup/nyt.");
    return this._get(`/api/v2/users/${this.userId}/search/recipe_box_search`, { q: "", page, per_page: perPage });
  }

  /** Full recipe payload. Sent with the cookie when there is one, so account-only fields come back. */
  async recipe(id) {
    return this._get(`/api/v2/recipes/${encodeURIComponent(id)}`);
  }

  /**
   * The recipe web page's embedded data (Next.js pageProps). It carries the reader notes
   * (helpfulNotes, allNotes) that the JSON endpoint lacks, and with the cookie, the user's own.
   */
  async recipePage(idOrUrl) {
    // The page lives at /recipes/{id}-{slug}; the bare id 404s, so look the URL up when given an id.
    const url = /^\d+$/.test(String(idOrUrl)) ? (await this.recipe(idOrUrl)).url : String(idOrUrl);
    const headers = { "user-agent": HEADERS["user-agent"], accept: "text/html" };
    if (this.cookie) headers.cookie = `NYT-S=${this.cookie}`;
    const res = await this.fetch(new URL(url, SITE), { headers });
    if (res.status === 429) throw new NytRateLimitError("NYT Cooking returned 429 Too Many Requests.");
    if (!res.ok) throw new Error(`NYT Cooking recipe page returned HTTP ${res.status}.`);
    const match = (await res.text()).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) throw new Error("NYT Cooking recipe page had no embedded data.");
    return JSON.parse(match[1])?.props?.pageProps || {};
  }
}

const parseMaybeJson = (v) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return null; }
};

/**
 * Reader and private notes from recipePage() data.
 * helpful: most-recommended public notes first. privateNotes: the signed-in user's own notes
 * (where NYT puts them when signed in is unconfirmed, so any notes list or note typed private counts).
 */
export function notesFromPage(pageProps = {}) {
  const helpfulData = parseMaybeJson(pageProps.helpfulNotes) || {};
  const helpful = (helpfulData.notes || [])
    .filter(n => n?.text && n.status !== "rejected")
    .map(n => ({ text: n.text, recommendedCount: n.recommendedCount || 0 }))
    .sort((a, b) => b.recommendedCount - a.recommendedCount);
  const privateNotes = [];
  for (const [key, value] of Object.entries(pageProps)) {
    const data = parseMaybeJson(value);
    const notes = Array.isArray(data?.notes) ? data.notes : Array.isArray(data) ? data : [];
    for (const n of notes) {
      if (n?.text && (/private/i.test(key) || /private/i.test(n.type || ""))) privateNotes.push(n.text);
    }
  }
  return {
    helpful,
    helpfulTotal: helpfulData.totals?.helpful ?? helpful.length,
    privateCount: helpfulData.totals?.private ?? null,
    privateNotes: [...new Set(privateNotes)],
  };
}
