import { signIn, signOut, accessToken, completeSignIn } from "./auth.js";
import { addHighlight, imageSrc, menuItemId, menuLabel, menuTargets, parseMenuItemId, siteOf, pending as pendingHighlights, readHighlights, writeHighlights } from "./highlights.js";
import { normalizeId, useTokenSource } from "./mcp.js";
import { clipTo, flushHighlights } from "./clip.js";

if (typeof globalThis.browser === "undefined" && typeof globalThis.chrome !== "undefined")
  globalThis.browser = globalThis.chrome;

// The popup asks this worker for the token; when the worker clips by itself it
// has the token at hand.
useTokenSource(accessToken);

// Origin strip lives in rules.json (DNR modifyHeaders) - webRequestBlocking
// is unavailable in Chrome MV3, so no listener here. Service workers are
// non-persistent: `pending` dedups within one lifetime only; the sign-in
// outcome persists via storage.local either way.

// The popup that sent this message is gone by the time the flow finishes, so
// the outcome goes to storage: the next popup open reads it.
let pending = null;

// Android sign-in finishes here. The tab update is also what wakes this event
// page if it was suspended while the user was on Notion's consent screen.
browser.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url)
    completeSignIn(tabId, change.url).catch((e) => console.error("sign-in resume failed:", e));
});

function startSignIn() {
  pending ??= signIn()
    .then(() => ({ ok: true }))
    .catch(async (e) => {
      console.error("sign-in failed:", e);
      await browser.storage.local.set({ auth_error: e.message });
      return { ok: false, error: e.message };
    })
    .finally(() => { pending = null; });
  return pending;
}

function handle(msg) {
  switch (msg?.type) {
    case "signin":
      return startSignIn();
    case "signout":
      return signOut().then(() => ({ ok: true }));
    case "token":
      return accessToken()
        .then((token) => ({ ok: true, token }))
        .catch((e) => ({ ok: false, error: e.message }));
    // Popup clips run here so closing the popup mid-request never aborts the
    // save. The badge reports the outcome when the popup is already gone.
    case "clip":
      return runClip(msg.tabId, msg.options);
    // The popup's retry for highlights that failed to send. It goes through the
    // same queue as a capture, so the two never read-modify-write at once.
    case "flush-highlights":
      return serial(sendHighlights);
  }
  return null;
}

// Chrome does not support returning a promise from onMessage (crbug 1185241):
// the sender's sendMessage resolves with undefined, so every mcpTool() call
// would see "Not connected". sendResponse + `return true` works in both.
browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const reply = handle(msg);
  if (!reply) return false;
  reply.then(sendResponse, (e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// ---------- highlight capture ----------

// Capture and sending live here, not in the popup, for the same reason sign-in
// does: the popup is destroyed the moment focus moves, and a context-menu click
// or a shortcut has to work with no popup open at all.

const CLIP_MENU_ID = "slipclip-clip";

// What the menus depend on. A change to any of these rebuilds them.
const MENU_KEYS = ["parent", "parentType", "parentTitle", "parentChildren", "destinations"];

// Right-click menus are built before they are opened - Chrome has no hook for
// building one at the click - so they follow the destination picked in the popup
// and the databases found inside it. With one possible destination the item is
// a plain click; with several, a submenu of them.
function addClipMenu(kind, title, contexts, targets) {
  if (targets.length < 2) {
    browser.contextMenus.create({ id: menuItemId(kind, targets[0]?.id), title, contexts });
    return;
  }
  browser.contextMenus.create({ id: kind, title, contexts });
  for (const t of targets) {
    browser.contextMenus.create({ id: menuItemId(kind, t.id), parentId: kind, title: menuLabel(t), contexts });
  }
}

async function buildMenus() {
  const targets = menuTargets(await browser.storage.local.get(MENU_KEYS));
  await browser.contextMenus.removeAll();
  browser.contextMenus.create({ id: CLIP_MENU_ID, title: "Clip page to Notion", contexts: ["page"] });
  // Registered for a selection or an image only, so neither can fire empty.
  addClipMenu("hl", "Clip highlight to Notion", ["selection"], targets);
  addClipMenu("img", "Clip image to Notion", ["image"], targets);
}

// One build at a time: two overlapping would each remove the other's items and
// create the same ids twice.
let building = Promise.resolve();
const rebuildMenus = () => {
  building = building.then(buildMenus).catch((e) => console.error("menu build failed:", e));
};

// Firefox for Android has neither contextMenus nor commands, so both triggers
// are registered behind a check - touching a missing namespace at top level
// throws and takes the whole worker, and with it sign-in, down with it.
if (browser.contextMenus) {
  // Built on every start, not just on install: a build is cheap, and a menu from
  // an older version or an earlier choice is then never what is shown.
  rebuildMenus();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && MENU_KEYS.some((k) => k in changes)) rebuildMenus();
  });
}

// Capture has no UI, so the badge is the only feedback there is: the number of
// highlights still waiting to be sent, or nothing once they are all in Notion.
async function paintBadge() {
  const count = pendingHighlights(await readHighlights()).length;
  await browser.action.setBadgeBackgroundColor({ color: "#e8b32c" });
  await browser.action.setBadgeText({ text: count ? String(count) : "" });
}

// ponytail: a timer, which a worker suspended before it fires would drop - the
// badge then stays on its flash until the next capture. Swap for an alarm if
// that ever misleads.
async function flash(text, color) {
  await browser.action.setBadgeBackgroundColor({ color });
  await browser.action.setBadgeText({ text });
  setTimeout(() => paintBadge().catch(() => {}), 1500);
}

const flashEmpty = () => flash("!", "#c0392b");

async function captureNow({ text, url, title, image, target }) {
  const body = String(text || "").replace(/\s+/g, " ").trim();
  if (!body) return flashEmpty();
  if (!url) return;

  const list = await readHighlights();
  const { list: next, added } = addHighlight(list, {
    text: body,
    // Where it was clipped to, when the menu said; absent, it goes to the default.
    ...(target?.id && { target }),
    ...(image && { image }),
    note: "",
    url,
    title: title || url,
    site: siteOf(url),
    author: "",
    published: "",
    created: Date.now()
  });
  if (added) await writeHighlights(next);
  await paintBadge();

  // A capture is a clip: it goes to Notion now, together with anything an
  // earlier failure left waiting.
  const sent = await sendHighlights();
  // Nothing was waiting, so this passage was already in Notion - say so.
  if (!added && sent.ok && !sent.sent) return flash("✓", "#2e7d32");
  // No destination yet. The popup is where one is picked, so it opens right here
  // rather than in a tab; the highlight waits, and the popup sends it the moment
  // a choice is made. Firefox only opens a popup inside the user's gesture, which
  // the awaits above may have outlived - the popup then explains when next opened.
  if (sent.setup && browser.action.openPopup) await browser.action.openPopup().catch(() => {});
}

// Sends everything waiting. A failure leaves it queued: the badge keeps its
// count, and the popup retries when it opens.
async function sendHighlights() {
  if (!pendingHighlights(await readHighlights()).length) return { ok: true, sent: 0 };
  await browser.action.setBadgeBackgroundColor({ color: "#76766e" });
  await browser.action.setBadgeText({ text: "…" });
  try {
    const sent = await flushHighlights();
    await flash("✓", "#2e7d32");
    return { ok: true, sent };
  } catch (e) {
    console.error("highlight send failed:", e);
    await flashEmpty();
    return { ok: false, error: e.message, setup: e.code === "no-destination" };
  }
}

// A capture and a send each read the queue and write it back, so they run one
// at a time - two in the same tick would otherwise race.
let queue = Promise.resolve();
function serial(fn) {
  queue = queue.then(fn, fn);
  return queue;
}
const capture = (input) => serial(() => captureNow(input));

// ---------- quick clip ----------

async function runClip(tabId, options) {
  await browser.action.setBadgeBackgroundColor({ color: "#76766e" });
  await browser.action.setBadgeText({ text: "…" });
  try {
    const { link, kind } = await clipTo(tabId, options);
    if (kind && kind !== options.known) await browser.storage.local.set({ parentType: kind });
    await browser.storage.local.remove("clip_error");
    await flash("✓", "#2e7d32");
    return { ok: true, link, kind };
  } catch (e) {
    console.error("clip failed:", e);
    await browser.storage.local.set({ clip_error: e.message });
    await flashEmpty();
    return { ok: false, error: e.message };
  }
}

// The shortcut and the menu clip straight to the destination last picked in the
// popup. With none yet, the popup opens so one can be picked; the badge is
// the only other feedback, and a failure waits in storage for the next popup.
async function quickClip(tab) {
  if (!tab?.id) return;
  const { parent, parentType } = await browser.storage.local.get(["parent", "parentType"]);
  const parentId = normalizeId(parent);
  if (!parentId) {
    // Firefox only opens a popup inside the user's gesture, which the storage
    // read above may already have outlived - the note then waits for them.
    await browser.storage.local.set({ clip_error: "no destination yet. Pick one here and clip once; the shortcut reuses it." });
    if (browser.action.openPopup) return browser.action.openPopup().catch(() => flashEmpty());
    return flashEmpty();
  }

  await runClip(tab.id, { parentId, known: parentType || "" });
}

// The destination a menu item stands for. The type is looked up again at the
// click: it may have been settled since the menu was built.
async function targetFor(id) {
  if (!id) return undefined;
  const found = menuTargets(await browser.storage.local.get(MENU_KEYS)).find((t) => t.id === id);
  return { id, type: found?.type || "" };
}

browser.contextMenus?.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === CLIP_MENU_ID) return void quickClip(tab);
  const item = parseMenuItemId(info.menuItemId);
  if (!item) return;
  // The click data carries all of these, so this path needs no activeTab grant
  // and no injection - which is why it still works where the browser blocks
  // extensions from running.
  const url = info.pageUrl || tab?.url;
  try {
    const target = await targetFor(item.id);
    if (item.kind === "hl") return await capture({ text: info.selectionText, url, title: tab?.title, target });

    // Notion loads the image from its address, so one that lives only in the
    // page (a data: or blob: image) cannot be clipped.
    const image = imageSrc(info.srcUrl);
    if (!image) return await flashEmpty();
    await capture({ text: `Image from ${siteOf(url) || "the web"}`, image, url, title: tab?.title, target });
  } catch (e) {
    console.error("clip from the menu failed:", e);
  }
});

browser.commands?.onCommand.addListener(async (name, tab) => {
  if (!tab?.id) [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (name === "clip-page") return quickClip(tab);
  if (name !== "save-highlight" || !tab?.id) return;
  try {
    // Self-contained: executeScript serialises this function's source.
    const [read] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => getSelection()?.toString() || ""
    });
    await capture({ text: read?.result, url: tab.url, title: tab.title });
  } catch (e) {
    console.error("highlight capture failed:", e);
  }
});

// A freshly started worker has no badge until something repaints it.
paintBadge().catch(() => {});
