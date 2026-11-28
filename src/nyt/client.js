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
}
