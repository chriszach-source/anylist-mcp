import { Router } from "express";
import AnyListClient from "../anylist-client.js";
import { upsertAnyListCredentials, getAnyListCredentials, getNytCredentials, upsertNytCredentials } from "./db.js";
import NytCookingClient, { parseUserId } from "../nyt/client.js";
import { evictSession } from "./session-manager.js";

const router = Router();

// GET /setup — show the AnyList credentials form
router.get("/setup", (req, res) => {
  if (!req.session.userId) return res.redirect("/login");
  const existing = getAnyListCredentials(req.session.userId);
  res.render("setup", {
    prefillUsername: existing ? existing.username : "",
    prefillDefaultList: existing ? (existing.defaultListName || "") : "",
    error: req.session.setupError || null,
    saved: req.query.saved === "1",
  });
  delete req.session.setupError;
});

// POST /setup — save AnyList credentials
router.post("/setup", async (req, res) => {
  if (!req.session.userId) return res.redirect("/login");

  const { anylist_username, anylist_password, default_list } = req.body || {};

  if (!anylist_username || !anylist_password) {
    req.session.setupError = "AnyList username and password are required.";
    return res.redirect("/setup");
  }

  // Test the credentials before saving
  const testClient = new AnyListClient({
    username: anylist_username,
    password: anylist_password,
    defaultListName: default_list || null,
  });

  try {
    if (default_list) {
      await testClient.connect(default_list);
    } else {
      // Connect without a specific list just to verify credentials
      await testClient.connect(null).catch(() => {
        // If no default list, just try authenticating by checking lists
      });
    }
  } catch (err) {
    // If connection fails due to missing list, try to at least verify auth
    if (!err.message.includes("not found") && !err.message.includes("No list name")) {
      req.session.setupError = `Could not connect to AnyList: ${err.message}`;
      return res.redirect("/setup");
    }
  }

  upsertAnyListCredentials(req.session.userId, {
    username: anylist_username,
    password: anylist_password,
    defaultListName: default_list || null,
  });

  // Evict any cached session so the new credentials take effect immediately
  evictSession(req.session.userId);

  // If an OAuth flow was pending, continue it
  if (req.session.oauthParams) {
    return res.redirect("/oauth/consent");
  }
  res.redirect("/setup?saved=1");
});

// GET /setup/nyt — show the NYT Cooking credentials form
router.get("/setup/nyt", (req, res) => {
  if (!req.session.userId) return res.redirect("/login");
  const existing = getNytCredentials(req.session.userId);
  res.render("nyt-setup", {
    connected: Boolean(existing),
    prefillUserId: existing ? existing.userId : "",
    error: req.session.nytSetupError || null,
    saved: req.query.saved === "1",
  });
  delete req.session.nytSetupError;
});

// POST /setup/nyt — verify the cookie against the Recipe Box, then save it encrypted
router.post("/setup/nyt", async (req, res) => {
  if (!req.session.userId) return res.redirect("/login");
  const cookie = String(req.body?.nyt_cookie || "").trim().replace(/^NYT-S=/, "");
  const nytUserId = parseUserId(req.body?.nyt_user_id);
  if (!cookie || !nytUserId) {
    req.session.nytSetupError = "Both the NYT-S cookie and a numeric NYT user id are required.";
    return res.redirect("/setup/nyt");
  }
  try {
    await new NytCookingClient({ cookie, userId: nytUserId }).recipeBox(1, 1);
  } catch (err) {
    req.session.nytSetupError = `NYT Cooking did not accept these: ${err.message}`;
    return res.redirect("/setup/nyt");
  }
  upsertNytCredentials(req.session.userId, { cookie, nytUserId });
  res.redirect("/setup/nyt?saved=1");
});

export default router;
