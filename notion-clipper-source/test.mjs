// node test.mjs   (Node 18+, no deps)
import assert from "node:assert/strict";
import { pkceChallenge, hasWebAuthFlow, redirectUri, completeSignIn, accessToken } from "./auth.js";
import { normalizeId, parseResults, parseSSE, errorText, unwrapPayload, useTokenSource } from "./mcp.js";
import { optionLabel, parseChildDatabases, togglePin } from "./popup.js";
import { buildMarkdown, formatDuration, clipProperties, tagsColumn, notionLink, rememberClip, findClip, noteCallout, addTagsStatement, getTabData, clipTo, flushHighlights } from "./clip.js";
import { extractPage, probeImages } from "./extract.js";
import { canonicalUrl, siteOf, addHighlight, pending, applyMapping, parseDataSourceId, parseProperties, matchProperties, parseFetchKind, highlightPage, flushPending, prune, readHighlights, writeHighlights, dedupeKey, imageSrc, notionImages, escapeTags, plainText, imageBlock, imageFilename, storedImage, menuTargets, menuLabel, menuItemId, parseMenuItemId } from "./highlights.js";

// RFC 7636 Appendix B test vector
assert.equal(
  await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
  "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  "PKCE S256 challenge must match RFC 7636"
);

// Firefox for Android ships no identity API, so sign-in falls back to the
// hosted callback. The client is registered against whichever redirect this
// environment uses - Notion rejects any other one.
assert.equal(hasWebAuthFlow(), false, "Node has no identity API");
assert.equal(redirectUri(), "https://slipclip.todorx.dev/oauth-callback/", "no identity picks the hosted callback");
globalThis.browser = { identity: { launchWebAuthFlow() {}, getRedirectURL: () => "https://abc123.extensions.allizom.org/" } };
assert.equal(redirectUri(), "https://abc123.extensions.allizom.org/", "identity present keeps the extension redirect");
delete globalThis.browser;

// The Android flow is resumed from storage by a tabs.onUpdated event, so the
// guard deciding "is this my redirect?" is what keeps it from firing on
// unrelated tabs - and from exchanging a code the state check rejects.
const store = {
  auth_pending: {
    tab_id: 7,
    client_id: "client-1",
    verifier: "verifier-1",
    state: "state-1",
    redirect_uri: "https://slipclip.todorx.dev/oauth-callback/"
  }
};
globalThis.browser = {
  storage: { local: {
    get: async (k) => ({ [k]: store[k] }),
    set: async (o) => Object.assign(store, o),
    remove: async (k) => { delete store[k]; }
  } },
  tabs: { remove: async () => {} }
};

assert.equal(await completeSignIn(9, "https://slipclip.todorx.dev/oauth-callback/?code=x&state=state-1"), false, "another tab's redirect is ignored");
assert.equal(await completeSignIn(7, "https://example.com/"), false, "another url is ignored");
assert.equal(store.auth_pending.tab_id, 7, "an ignored update leaves the flow parked");
assert.match(store.auth_error || "", /^$/, "and records no error");

assert.equal(await completeSignIn(7, "https://slipclip.todorx.dev/oauth-callback/?code=x&state=wrong"), true, "our redirect is claimed");
assert.match(store.auth_error, /State mismatch/, "a mismatched state aborts before any exchange");
assert.ok(!store.auth_pending, "the parked flow is cleared either way");
delete globalThis.browser;

assert.equal(
  normalizeId("https://www.notion.so/Some-Page-0123456789abcdef0123456789abcdef"),
  "01234567-89ab-cdef-0123-456789abcdef"
);
assert.equal(normalizeId("not a notion link"), null);

// A selection outranks everything: you asked for that passage, not the page.
const picked = buildMarkdown({
  url: "https://example.com/a",
  title: "Example",
  description: "A description.",
  body: "# Whole article\n\nParagraphs and paragraphs.",
  selection: "First line\nSecond line"
});
assert.match(picked, /https:\/\/example\.com\/a/, "the source URL always survives");
assert.ok(picked.split("\n").some((l) => l.startsWith(">")), "selection is quoted");
assert.ok(!picked.includes("Whole article"), "body is dropped when a passage was chosen");
assert.ok(!picked.includes("A description."), "description is dropped too");

// No selection: the extracted article wins over the meta description.
const read = buildMarkdown({
  url: "https://example.com/a",
  title: "Example",
  description: "A description.",
  body: "# Whole article\n\nParagraphs and paragraphs.",
  selection: "",
  siteName: "Example Times",
  author: "A. Writer",
  published: "2026-04-01"
});
assert.match(read, /\*Example Times · A\. Writer · 2026-04-01\*/, "facts line renders");
assert.ok(read.includes("Whole article"), "article body is included");
assert.ok(!read.includes("A description."), "description yields to the body");

// Video: no body was ever extracted, so the description carries the clip.
const watched = buildMarkdown({
  url: "https://youtube.com/watch?v=x",
  title: "Some Talk",
  description: "What the talk covers.",
  selection: "",
  body: "",
  author: "A Channel",
  published: "2026-03-02",
  duration: "PT1H2M3S"
});
assert.match(watched, /\*A Channel · 2026-03-02 · 1:02:03\*/, "duration is formatted into the facts line");
assert.ok(watched.includes("What the talk covers."), "description carries a video clip");

// An index page keeps its blurb AND its links - the links are the content.
const listing = buildMarkdown({
  url: "https://example.gov/orders/2026",
  title: "Executive Orders",
  description: "Orders signed in 2026.",
  selection: "",
  kind: "index",
  body: ["- [Order 14100](https://example.gov/a)", "- [Order 14101](https://example.gov/b)"].join("\n"),
  siteName: "Federal Register"
});
assert.ok(listing.includes("Orders signed in 2026."), "index keeps its blurb");
assert.ok(listing.includes("- [Order 14100]"), "index keeps its links");

assert.equal(formatDuration("PT12M34S"), "12:34");
assert.equal(formatDuration("PT45S"), "0:45");
assert.equal(formatDuration("PT2H"), "2:00:00");
assert.equal(formatDuration(""), "", "missing duration renders nothing");
assert.equal(formatDuration("nonsense"), "", "unparseable duration renders nothing");

assert.ok(!picked.startsWith("##"), "the source line is a plain link, not a heading");

const bare = buildMarkdown({ url: "https://example.com/a", title: "Example", description: "", selection: "" });
assert.match(bare, /https:\/\/example\.com\/a/, "URL survives with nothing else to say");
assert.ok(!bare.includes(">"), "no empty quote block when there is no selection");
assert.ok(!/\n\n\n/.test(bare), "no stacked blank lines from skipped sections");
assert.ok(!bare.includes("<callout"), "no note, no callout");

// A note sits in a callout above the content, one block however many lines.
const noted = buildMarkdown({ url: "https://example.com/a", title: "Example", body: "Body.", note: "Line one\nsee <b>this</b>" });
assert.match(noted, /\n\n<callout icon="💬">\n\tLine one<br>see \\<b\\>this\\<\/b\\>\n<\/callout>\n\nBody\./, "the note is escaped and kept as one block");
assert.equal(noteCallout("  hi  "), '<callout icon="💬">\n\thi\n</callout>', "surrounding space is trimmed");

// Real payloads: notion-list-recent-pages has no `id`, notion-search does.
const recent = parseResults(JSON.stringify({
  results: [{ type: "page", url: "https://app.notion.com/p/11111111111141118111111111111111?pvs=204", title: "Example Page" }],
  nextCursor: "offset:4"
}));
assert.deepEqual(recent, [{ id: "11111111-1111-4111-8111-111111111111", title: "Example Page", type: "page" }]);

const searched = parseResults(JSON.stringify({
  results: [{ id: "22222222-2222-4222-8222-222222222222", title: "Example Search Result", url: "https://app.notion.com/p/x", type: "page" }],
  type: "workspace_search"
}));
assert.equal(searched[0].id, "22222222-2222-4222-8222-222222222222", "search results keep their own id");

assert.deepEqual(parseResults(""), [], "empty response is not a crash");
assert.deepEqual(parseResults(JSON.stringify({ results: [{ title: "No id anywhere" }] })), [], "unusable rows are dropped");

assert.equal(optionLabel({ title: "Life Plan", type: "page" }), "Life Plan");
assert.equal(optionLabel({ title: "Tasks", type: "database" }), "Tasks (database)");
assert.equal(optionLabel({ title: "   ", type: "page" }), "Untitled");
assert.ok(optionLabel({ title: "x".repeat(80), type: "page" }).length <= 48, "long titles truncated");

// Real notion-fetch payload: inline databases as <database> tags. The tag also
// carries data-source-url=, which must NOT be mistaken for the database id.
const fetched = JSON.stringify({
  metadata: { type: "page" },
  text: '<page url="https://app.notion.com/p/11111111111141118111111111111111">\n<content>\n'
    + '<database url="https://app.notion.com/p/33333333333343338333333333333333" inline="true" data-source-url="collection://55555555-5555-4555-8555-555555555555">Example Database A</database>\n'
    + '<database url="https://app.notion.com/p/44444444444444448444444444444444" inline="true" data-source-url="collection://66666666-6666-4666-8666-666666666666">Example Database B</database>\n'
    + '</content>\n</page>'
});

const kids = parseChildDatabases(fetched);
assert.equal(kids.length, 2, "both inline databases found");
assert.equal(kids[0].id, "33333333-3333-4333-8333-333333333333", "database id, not the collection:// data source");
assert.equal(kids[0].title, "Example Database A");
assert.equal(kids[1].id, "44444444-4444-4444-8444-444444444444");
assert.ok(kids.every((k) => k.type === "database"));
assert.deepEqual(parseChildDatabases("a page with no databases"), [], "pages without databases yield nothing");

// MCP results arrive either as markup already or wrapped in a JSON blob.
assert.equal(unwrapPayload(JSON.stringify({ text: "<p>x</p>" })), "<p>x</p>", "JSON-wrapped markup unwraps");
assert.equal(unwrapPayload("<p>x</p>"), "<p>x</p>", "bare markup passes through");
assert.equal(unwrapPayload(""), "", "an empty payload is not a crash");

// Bare markup, no JSON wrapper.
assert.equal(
  parseChildDatabases('<database url="https://app.notion.com/p/33333333333343338333333333333333">Log</database>')[0].id,
  "33333333-3333-4333-8333-333333333333"
);

// Markup nested somewhere other than `text`.
assert.equal(
  parseChildDatabases(JSON.stringify({ blocks: { body: '<database url="https://app.notion.com/p/33333333333343338333333333333333">Log</database>' } }))[0].title,
  "Log"
);

// Real Notion validation error: the whole blob is noise except `message`.
const apiError = JSON.stringify({
  name: "APIResponseError",
  code: "validation_error",
  body: "{\"object\":\"error\",\"status\":400}",
  request_id: "77777777-7777-4777-8777-777777777777",
  message: "Provided database_id 11111111-1111-4111-8111-111111111111 is a page, not a database."
});
assert.equal(errorText(apiError), "Provided database_id 11111111-1111-4111-8111-111111111111 is a page, not a database.");
assert.equal(errorText("plain text failure"), "plain text failure", "unparseable errors pass through");
assert.ok(/not a (page|database)/i.test(errorText(apiError)), "clip's retry trigger must match this wording");

// --- highlights ---

// Tracking parameters and fragments differ per share link for one article.
assert.equal(
  canonicalUrl("https://www.Example.com/Post/?utm_source=x&utm_medium=y#top"),
  canonicalUrl("https://example.com/Post"),
  "fragments, www and tracking params are not part of a page's identity"
);
assert.equal(canonicalUrl("https://example.com/a?page=2"), "https://example.com/a?page=2", "a meaningful query parameter survives");
assert.equal(canonicalUrl("not a url"), "not a url", "unparseable input is passed through");

assert.equal(siteOf("https://www.example.com/a/b"), "example.com", "the www is not part of the site");
assert.equal(siteOf("https://News.Example.COM/x"), "news.example.com", "host case is normalised");
assert.equal(siteOf("not a url"), "", "an unparseable url yields no site");

// A passage saved twice is one highlight; the same passage in two articles is two.
const articleA = "https://example.com/a";
const articleB = "https://example.com/b";
let library = [];
library = addHighlight(library, { text: "One sentence.", url: articleA, title: "A" }).list;
library = addHighlight(library, { text: "One sentence.", url: articleA + "?utm_source=t", title: "A" }).list;
assert.equal(library.length, 1, "the same passage from a tracking-parameter URL is a duplicate");

library = addHighlight(library, { text: "Another sentence.", url: articleA, title: "A" }).list;
assert.equal(library.length, 2, "a different passage from the same page is not");

library = addHighlight(library, { text: "One sentence.", url: articleB, title: "B" }).list;
assert.equal(library.length, 3, "the same passage from another page is not");

const dupe = addHighlight(library, { text: "One sentence.", url: articleA, title: "A" });
assert.equal(dupe.added, false, "a duplicate reports itself");
assert.equal(dupe.list.length, 3, "and does not grow the store");

// Notion rejects a rich-text value over 2000 characters.
const long = addHighlight([], { text: "x".repeat(2500), url: articleA, title: "A" }).list[0];
assert.equal(long.text.length, 2000, "text is capped at the API limit");
assert.equal(long.truncated, true, "and says so");
assert.equal(addHighlight([], { text: "short", url: articleA, title: "A" }).list[0].truncated, false);

assert.equal(pending(library).length, 3, "everything starts unsynced");
assert.equal(pending([{ synced: 1 }, { synced: null }]).length, 1, "synced highlights are done");

// A property called URL collides with a reserved name and must be prefixed.
const mapping = {
  text: { name: "Highlight", type: "title" },
  url: { name: "URL", type: "url" },
  created: { name: "Highlighted", type: "date" },
  title: { name: "Source", type: "rich_text" },
  note: { name: "Note", type: "rich_text" }
};
const props = applyMapping(
  { text: "A passage.", url: "https://example.com/a", title: "An Article", note: "", created: Date.UTC(2026, 8, 21) },
  mapping
);
assert.equal(props["userDefined:URL"], "https://example.com/a", "a url-named property is prefixed");
assert.equal(props.Highlight, "A passage.", "the title property name is whatever the mapping says");
assert.equal(props.Source, "An Article");
assert.ok(!("Note" in props), "an empty note is omitted, not written as an empty string");
assert.equal(props["date:Highlighted:start"], "2026-09-21", "the date is split into start");
assert.equal(props["date:Highlighted:is_datetime"], 0, "and declares itself a date, not a datetime");

assert.deepEqual(
  applyMapping({ text: "x", url: "u", created: Date.UTC(2026, 8, 21) }, { url: { name: "Link", type: "url" } }),
  { Link: "u" },
  "unmapped fields are omitted entirely"
);

// The schema and the data source id come back as markup from notion-fetch.
const dbPayload = JSON.stringify({
  text: '<database url="https://app.notion.com/p/33333333-3333-4333-8333-333333333333">\n'
    + '<data-source url="collection://55555555-5555-4555-8555-555555555555">\n'
    + 'CREATE TABLE (\n'
    + '  "Highlight" TITLE,\n'
    + '  "Source" RICH_TEXT,\n'
    + '  "Author" RICH_TEXT,\n'
    + '  "Site" RICH_TEXT,\n'
    + '  "URL" URL,\n'
    + '  "Highlighted" DATE,\n'
    + '  "Note" RICH_TEXT\n'
    + ')'
});
assert.equal(parseDataSourceId(dbPayload), "55555555-5555-4555-8555-555555555555", "the collection id, not the page id");
assert.equal(parseDataSourceId("no collection here"), null);

const schema = parseProperties(dbPayload);
assert.equal(schema.length, 7, "every column is read");
assert.deepEqual(schema[0], { name: "Highlight", type: "TITLE" });
assert.ok(schema.some((p) => p.name === "URL" && p.type === "URL"));

const matched = matchProperties(schema);
assert.equal(matched.text.name, "Highlight", "the title property takes the passage");
assert.equal(matched.url.name, "URL", "the url-typed property takes the link");
assert.equal(matched.created.name, "Highlighted", "the date-typed property takes the date");
assert.equal(matched.title.name, "Source", "Source is not confused with the title property");
assert.equal(matched.author.name, "Author");
assert.equal(matched.site.name, "Site");
assert.equal(matched.note.name, "Note");

// A stock database whose title property is just "Name" still maps.
const plain = matchProperties(parseProperties(JSON.stringify({ text: 'CREATE TABLE ("Name" TITLE)' })));
assert.equal(plain.text.name, "Name", "an unrecognised title property is still the passage target");

// Real notion-fetch payload for a database, ids swapped: the columns arrive as
// JSON in <data-source-state>, not as a typed CREATE TABLE. The SQLite block
// beside it types every column TEXT, which says nothing about which is which.
const fetchedDatabase = JSON.stringify({
  metadata: { type: "database" },
  title: "Reading List",
  text: '<database url="{{https://app.notion.com/p/33333333333343338333333333333333}}" inline="false">\n'
    + "The title of this Database is: Reading List\n<data-sources>\n"
    + '<data-source url="{{collection://55555555-5555-4555-8555-555555555555}}">\n'
    + "<data-source-state>\n"
    + JSON.stringify({ name: "Reading List", schema: {
      Created: { name: "Created", type: "created_time" },
      Name: { name: "Name", type: "title" },
      Tags: { name: "Tags", options: [{ name: "design", color: "blue" }, { name: "ai", color: "red" }], type: "multi_select" },
      "userDefined:URL": { name: "URL", type: "url" }
    }, url: "collection://55555555-5555-4555-8555-555555555555" })
    + "\n</data-source-state>\n<sqlite-table>\n"
    + 'CREATE TABLE IF NOT EXISTS "collection://55555555-5555-4555-8555-555555555555" (\n'
    + '\turl TEXT UNIQUE,\n\t"Created" TEXT NOT NULL,\n\t"userDefined:URL" TEXT,\n\t"Tags" TEXT, -- JSON array with zero or more of ["design","ai"]\n\t"Name" TEXT\n)\n'
    + "</sqlite-table>\n</data-source>\n</data-sources>\n</database>"
});
const readingList = parseProperties(fetchedDatabase);
assert.deepEqual(
  readingList.map((p) => `${p.name}:${p.type}`).sort(),
  ["Created:CREATED_TIME", "Name:TITLE", "Tags:MULTI_SELECT", "URL:URL"],
  "the real fetch payload yields every column, typed"
);
assert.equal(parseDataSourceId(fetchedDatabase), "55555555-5555-4555-8555-555555555555", "and its data source");
assert.equal(matchProperties(readingList).url.name, "URL", "highlights can map a real database too");

// A real database with text columns, fetched from Notion on 2026-11-30: a
// rich-text column arrives as type "text", not "rich_text", and the author, site
// and note columns were silently left empty until it was read as one.
const realWithText = parseProperties(JSON.stringify({
  metadata: { type: "database" },
  text: '<data-source url="{{collection://428542df-8f34-8157-9ff6-000b58037c61}}">\n<data-source-state>\n'
    + JSON.stringify({ schema: {
      Author: { name: "Author", type: "text" },
      Name: { name: "Name", type: "title" },
      Note: { name: "Note", type: "text" },
      Published: { name: "Published", type: "date" },
      Site: { name: "Site", type: "text" },
      Tags: { name: "Tags", options: [{ name: "survey", color: "blue" }], type: "multi_select" },
      "userDefined:URL": { name: "URL", type: "url" }
    } })
    + "\n</data-source-state>\n</data-source>"
}));
assert.equal(realWithText.find((p) => p.name === "Author").type, "RICH_TEXT", "Notion's text column is a rich-text column");
assert.deepEqual(
  clipProperties({ title: "T", url: "https://e.com/a", author: "Ann", siteName: "E.com", note: "why", published: "2026-11-19" }, realWithText, { tags: ["survey"] }),
  { Name: "T", "userDefined:URL": "https://e.com/a", Author: "Ann", Site: "E.com", Note: "why", "date:Published:start": "2026-11-19", "date:Published:is_datetime": 0, Tags: '["survey"]' },
  "a clip into a real database fills author, site and note too"
);

// A clip into a database fills its columns, not just the title.
const clipped = { title: "An Article", url: "https://example.com/a", author: "Ann", siteName: "Example", published: "2026-09-01" };
assert.deepEqual(
  clipProperties(clipped, readingList, { tags: ["design", "new one"] }),
  { Name: "An Article", "userDefined:URL": "https://example.com/a", Tags: '["design","new one"]' },
  "title, link and tags go to their columns; URL gets its prefix"
);
assert.deepEqual(
  clipProperties(clipped, readingList),
  { Name: "An Article", "userDefined:URL": "https://example.com/a" },
  "no tags chosen writes no tags"
);
assert.deepEqual(
  clipProperties(clipped, []),
  { title: "An Article" },
  "unreadable columns still leave the title alias"
);

const richer = parseProperties('CREATE TABLE ("Title" TITLE, "Link" URL, "Author" RICH_TEXT, "Publication" RICH_TEXT, "Published" DATE, "Date added" DATE, "My notes" RICH_TEXT)');
assert.deepEqual(
  clipProperties({ ...clipped, note: "Read twice." }, richer),
  {
    Title: "An Article",
    Link: "https://example.com/a",
    Author: "Ann",
    Publication: "Example",
    "My notes": "Read twice.",
    "date:Published:start": "2026-09-01",
    "date:Published:is_datetime": 0
  },
  "author, site, note and publication date fill columns named for them"
);
assert.ok(
  !("date:Date added:start" in clipProperties(clipped, parseProperties('CREATE TABLE ("Name" TITLE, "Date added" DATE)'))),
  "a date column not named for publication is left alone"
);

const tagCol = tagsColumn(readingList);
assert.deepEqual(
  tagCol,
  { name: "Tags", type: "MULTI_SELECT", options: [{ name: "design", color: "blue" }, { name: "ai", color: "red" }] },
  "the tags column carries its options and their colors"
);
assert.equal(tagsColumn(parseProperties('CREATE TABLE ("Name" TITLE)')), null, "no multi-select, no tags");

// Notion refuses an option the column lacks, so new ones are added first - and
// since SET replaces the list, every existing option must be restated.
assert.equal(addTagsStatement(tagCol, ["design"]), "", "known tags need no schema change");
assert.equal(
  addTagsStatement(tagCol, ["design", "it's new", "it's new"]),
  `ALTER COLUMN "Tags" SET MULTI_SELECT('design':blue, 'ai':red, 'it''s new':default)`,
  "existing options keep their colors, the new one is added once, quotes are doubled"
);
assert.equal(
  addTagsStatement({ name: "Tags", type: "MULTI_SELECT" }, ["x"]),
  "",
  "with no known option list nothing is restated - an empty list would wipe every row's tags"
);

// Where a clip landed. The first case is Notion's real answer.
assert.equal(
  notionLink('{"pages":[{"id":"3f4542df-8f34-81c7-8048-ec76dd8aed94","url":"https://app.notion.com/p/3f4542df8f3481c78048ec76dd8aed94?pvs=204","properties":{"Name":"SlipClip test","Tags":["slipclip-test"]}}]}', "x"),
  "https://app.notion.com/p/3f4542df8f3481c78048ec76dd8aed94?pvs=204",
  "a real create-pages answer yields the new page"
);
assert.equal(
  notionLink(JSON.stringify({ pages: [{ id: "11111111-1111-4111-8111-111111111111", url: "https://app.notion.com/p/11111111111141118111111111111111" }] }), "x"),
  "https://app.notion.com/p/11111111111141118111111111111111",
  "the new page's own url"
);
assert.equal(
  notionLink(JSON.stringify({ pages: [{ id: "11111111-1111-4111-8111-111111111111" }] }), "x"),
  "https://www.notion.so/11111111111141118111111111111111",
  "or one built from its id"
);
assert.equal(
  notionLink("", "22222222-2222-4222-8222-222222222222"),
  "https://www.notion.so/22222222222242228222222222222222",
  "an answer with no readable page links to the destination"
);
assert.equal(
  notionLink('<page url="https://app.notion.com/p/abc">', null),
  "https://app.notion.com/p/abc",
  "markup answers yield the link inside them"
);

// Clip history: one row per page, newest first, tracking params ignored.
let clips = rememberClip([], "https://example.com/a?utm_source=x", "https://notion.so/1", 1);
clips = rememberClip(clips, "https://example.com/b", "https://notion.so/2", 2);
clips = rememberClip(clips, "https://www.example.com/a", "https://notion.so/3", 3);
assert.equal(clips.length, 2, "clipping a page again replaces its row");
assert.equal(clips[0].link, "https://notion.so/3", "and moves it to the front");
assert.equal(findClip(clips, "https://example.com/a#top").link, "https://notion.so/3", "found however the link is decorated");
assert.equal(findClip(clips, "https://example.com/c"), null);
assert.equal(
  Array.from({ length: 600 }, (_, i) => i).reduce((l, i) => rememberClip(l, `https://example.com/${i}`, "x"), []).length,
  500,
  "history is capped"
);

// Pins toggle.
let pins = togglePin([], { id: "a", title: "A" });
pins = togglePin(pins, { id: "b", title: "B" });
assert.deepEqual(pins.map((p) => p.id), ["a", "b"], "pins keep the order they were added in");
assert.deepEqual(togglePin(pins, { id: "a" }).map((p) => p.id), ["b"], "pinning again unpins");

// Storage round-trip. readHighlights must survive junk in the slot.
const hStore = {};
globalThis.browser = { storage: { local: {
  get: async (k) => ({ [k]: hStore[k] }),
  set: async (o) => Object.assign(hStore, o)
} } };
assert.deepEqual(await readHighlights(), [], "an empty store reads as an empty list");
await writeHighlights([{ key: "a" }]);
assert.deepEqual(await readHighlights(), [{ key: "a" }], "what was written comes back");
hStore.highlights = "nonsense";
assert.deepEqual(await readHighlights(), [], "junk in the slot is not a crash");
delete globalThis.browser;

// matchProperties does not guess. A rich_text column that is not named for a
// field stays unmapped, because the form asks rather than invents.
const vague = matchProperties(parseProperties(JSON.stringify({
  text: 'CREATE TABLE ("Name" TITLE, "Created" DATE, "Extra" RICH_TEXT, "URL" URL)'
})));
assert.equal(vague.text.name, "Name");
assert.ok(!vague.title, "an unnamed rich_text column is not taken for the source title");
assert.ok(!vague.note, "nor for the note");

// A one-line schema has to yield every column, not just the first.
const inlineSchema = 'CREATE TABLE ("Highlight" TITLE, "URL" URL, "Highlighted" DATE, "Note" RICH_TEXT)';
assert.equal(parseProperties(inlineSchema).length, 4, "a single-line schema yields every column");
assert.equal(parseProperties(inlineSchema)[3].name, "Note");

// flushPending: the storage choreography, exercised without a network.
const fStore = {};
globalThis.browser = { storage: { local: {
  get: async (k) => ({ [k]: fStore[k] }),
  set: async (o) => Object.assign(fStore, o)
} } };

assert.equal(
  await flushPending(async () => { throw new Error("must not be called"); }),
  0,
  "an empty queue makes no call at all"
);

fStore.highlights = [
  { key: "a", text: "A", synced: null },
  { key: "b", text: "B", synced: null }
];
const batches = [];
await flushPending(async (batch) => {
  batches.push(batch.map((h) => h.key));
  // A capture lands while the request is in flight.
  fStore.highlights = [{ key: "c", text: "C", synced: null }, ...fStore.highlights];
});
assert.deepEqual(batches, [["a", "b"]], "the pending highlights are sent");
assert.deepEqual(fStore.highlights.map((h) => h.key), ["c", "a", "b"],
  "a capture during the flush survives the stamp");
assert.equal(fStore.highlights[0].synced, null, "and stays queued");
assert.ok(fStore.highlights[1].synced && fStore.highlights[2].synced, "while what was sent is stamped");

assert.equal(
  await flushPending(async (batch) => { batches.push(batch.map((h) => h.key)); }),
  1,
  "the next flush sends only what is still pending"
);
assert.deepEqual(batches[1], ["c"]);

// A long queue is chunked rather than sent as one unbounded call.
fStore.highlights = Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, synced: null }));
const sizes = [];
await flushPending(async (batch) => { sizes.push(batch.length); }, { chunkSize: 2 });
assert.deepEqual(sizes, [2, 2, 1], "a large queue is sent in chunks");
assert.equal(pending(fStore.highlights).length, 0, "and all of it is stamped");

// Sent highlights are only a record of what was sent, so they are capped - but
// a waiting one is never dropped, however old.
const mixed = [
  { key: "w1", synced: null },
  ...Array.from({ length: 5 }, (_, i) => ({ key: `s${i}`, synced: 1 })),
  { key: "w2", synced: null }
];
assert.deepEqual(prune(mixed, 3).map((h) => h.key), ["w1", "s0", "s1", "s2", "w2"],
  "the newest sent ones stay, the oldest go, and both waiting ones survive");
assert.equal(prune(mixed).length, mixed.length, "under the cap nothing is dropped");
fStore.highlights = Array.from({ length: 600 }, (_, i) => ({ key: `k${i}`, synced: null }));
await flushPending(async () => {}, { chunkSize: 1000 });
assert.equal(fStore.highlights.length, 500, "a flush leaves at most 500 sent highlights behind");

delete globalThis.browser;

// Highlights can land in a page instead of a database, so a fetch has to say
// which it got. Not by looking for a collection:// id: a page holding an inline
// database carries one too, and would be mistaken for a database.
assert.equal(parseFetchKind(fetched), "page", "a page payload reads as a page");
assert.equal(parseDataSourceId(fetched), "55555555-5555-4555-8555-555555555555",
  "even though that same page payload does carry a collection id");
assert.equal(parseFetchKind(dbPayload), "database", "a database payload reads as a database");
assert.equal(parseFetchKind("neither one"), null, "anything else is unknown, not guessed");

// A highlight is a page of its own: the passage is the title, the quote is the body.
const hp = highlightPage({
  key: "1", canonical: "https://example.com/a", url: "https://example.com/a", title: "Article A",
  site: "example.com", author: "R. Ellis", text: "Line one\nLine two", created: Date.UTC(2026, 8, 21)
});
assert.equal(hp.title, "Line one Line two", "the passage on one line is the page title");
assert.ok(hp.content.startsWith("> Line one\n> Line two"), "a multi-line passage stays one blockquote, not two");
assert.match(
  hp.content,
  /\n\n— \[Article A\]\(https:\/\/example\.com\/a\) · example\.com · R\. Ellis · 2026-09-21$/,
  "where it came from follows the quote"
);
const longPage = highlightPage({ key: "2", url: "https://example.com/a", text: "word ".repeat(60) });
assert.ok(longPage.title.length <= 80 && longPage.title.endsWith("…"), "a long passage is shortened for the title");
assert.ok(longPage.content.includes("word ".repeat(60).trim()), "but the page holds all of it");
assert.match(
  highlightPage({ key: "3", url: "https://example.com/a", title: "A", text: "Cut", truncated: true }).content,
  /> Cut…/,
  "a truncated passage is marked in the page as well"
);
assert.ok(
  highlightPage({ key: "4", url: "https://example.com/a", text: "a <b>tag</b> here" }).content.includes("a \\<b>tag\\</b> here"),
  "a < in the passage cannot open a tag in Notion's markup"
);
assert.match(
  highlightPage({ key: "5", url: "https://example.com/a_(b)", title: "T", text: "x" }).content,
  /\(https:\/\/example\.com\/a_%28b%29\)/,
  "parentheses in the address cannot end the link early"
);
assert.equal(highlightPage({ key: "6", text: "   " }).title, "Highlight", "an empty passage still gets a title");

// extractPage() runs inside the page and is serialized by executeScript, so it
// stays self-contained - which is also why plain Node cannot run it without a
// DOM. The fakes below are the smallest page that reaches the turndown rules:
// no metadata anywhere, and a Readability handing back one paragraph. The rules
// are then exercised against fake image nodes, so these assertions run against
// the real extractPage(), not a copy of it.
let fakeService;
let gfmApplied = false;

class FakeTurndown {
  constructor() { fakeService = this; this.rules = {}; }
  addRule(key, rule) { this.rules[key] = rule; return this; }
  // Long enough that the index-page fallback stays out of the way.
  turndown() { return "x".repeat(700); }
}

globalThis.document = {
  title: "Fake",
  querySelector: () => null,
  querySelectorAll: () => [],
  cloneNode: () => globalThis.document
};
globalThis.location = { href: "https://example.com/post" };
globalThis.getSelection = () => null;
globalThis.Readability = class { parse() { return { content: "<p>body</p>" }; } };
globalThis.TurndownService = FakeTurndown;
globalThis.turndownPluginGfm = { gfm: () => { gfmApplied = true; } };

const scraped = extractPage();

assert.ok(gfmApplied, "the GFM extensions are applied to the converter");
assert.ok(scraped.body.length >= 600, "the converted body survives the index-page check");
assert.equal(scraped.image, "", "no og:image, no cover - not the page's own address");
assert.equal(scraped.icon, "", "no declared icon, no icon");

// With metadata, a relative cover resolves and a data: icon is dropped.
const realQuery = globalThis.document.querySelector;
globalThis.document.querySelector = (sel) =>
  sel === 'meta[property="og:image"]' ? { content: "/img/cover.png" }
  : sel.startsWith("link[rel") ? { getAttribute: () => "data:image/png;base64,AAAA" }
  : null;
const dressed = extractPage();
assert.equal(dressed.image, "https://example.com/img/cover.png", "a relative og:image resolves against the page");
assert.equal(dressed.icon, "", "a data: icon is not something Notion can show");
globalThis.document.querySelector = realQuery;

// YouTube's channel is a Person inside the video's microdata: the wrapper span
// has no content and no text, and the name sits in a nested <link>. Found by
// running the real extractor over a saved YouTube page.
const attr = (map) => (n) => map[n] ?? null;
const channel = {
  hasAttribute: (n) => n === "itemscope",
  getAttribute: attr({}),
  textContent: "",
  querySelector: (sel) => sel === '[itemprop="name"]' ? { getAttribute: attr({ content: "Rick Astley" }), textContent: "" } : null
};
globalThis.document.querySelector = (sel) =>
  sel === '[itemtype*="VideoObject" i]' ? {}
  : sel === '[itemprop="author"]' ? channel
  : sel === '[itemprop="duration"]' ? { getAttribute: attr({ content: "PT3M34S" }), textContent: "" }
  : null;
const tube = extractPage();
assert.equal(tube.kind, "video");
assert.equal(tube.author, "Rick Astley", "a nested Person name is read, not the empty wrapper");
assert.equal(tube.duration, "PT3M34S", "plain microdata values still read as before");
globalThis.document.querySelector = realQuery;

const img = (attrs) => ({ getAttribute: (name) => attrs[name] ?? null });
const image = fakeService.rules.lazyImage;
assert.ok(image, "extractPage registers a lazy-image rule");

assert.equal(
  image.replacement("", img({ src: "https://cdn.example.com/real.png" })),
  "![](https://cdn.example.com/real.png)"
);
assert.equal(
  image.replacement("", img({ src: "data:image/gif;base64,R0lGOD", "data-src": "https://cdn.example.com/real.png" })),
  "![](https://cdn.example.com/real.png)",
  "a placeholder src yields to data-src"
);
assert.equal(
  image.replacement("", img({ src: "https://cdn.example.com/tiny.gif", srcset: "https://cdn.example.com/s.jpg 1x, https://cdn.example.com/l.jpg 2x" })),
  "![](https://cdn.example.com/l.jpg)",
  "the last srcset candidate is the largest"
);
assert.equal(
  image.replacement("", img({ src: "data:image/gif;base64,R0lGOD" })),
  "",
  "a bare data: placeholder is dropped rather than linked"
);
assert.equal(
  image.replacement("", img({ "data-src": "/rel/pic.png" })),
  "![](https://example.com/rel/pic.png)",
  "relative URLs are absolutized against the page"
);
assert.equal(
  image.replacement("", img({ alt: "a[b] c", src: "https://cdn.example.com/x.png" })),
  "![a\\[b\\] c](https://cdn.example.com/x.png)",
  "brackets in alt are escaped"
);
assert.equal(
  image.replacement("", img({ src: "http://[bad" })),
  "",
  "an unparseable src drops the image, not the article"
);
  const longOne = image.replacement("", { getAttribute: (n) => ({ src: "https://e.com/a.png", alt: "a".repeat(900) + "\uD83D\uDE00", title: "t (x) ".repeat(300) }[n] ?? null) });
  const [, altOut, , titleOut] = /^!\[(.*?)\]\((\S+) "(.*)"\)$/s.exec(longOne) ? ["", ...(/^!\[(.*?)\]\((\S+) "(.*)"\)$/s.exec(longOne).slice(1))] : [];
  assert.ok(altOut.length <= 500 && titleOut.length <= 200, "a long alt text and title are cut to a sentence or two");
  assert.ok(longOne.isWellFormed(), "and never in the middle of a surrogate pair");
  for (const [src, why] of [["n:default", "a parseable address that is not http(s)"], ["javascript:void(0)", "a javascript: address"], ["ftp://e.com/a.png", "an ftp address"], ["https://e.com/" + "x".repeat(2100), "an address over 2000 characters"]]) {
    assert.equal(image.replacement("", img({ src })), "", `an image with ${why} is dropped, not sent to Notion`);
  }

delete globalThis.document;
delete globalThis.location;
delete globalThis.getSelection;
delete globalThis.Readability;
delete globalThis.TurndownService;
delete globalThis.turndownPluginGfm;

// --- regression tests for page-saving edge cases ---

// 1. Concurrent accessToken() calls on an expired token must share one refresh,
// because Notion rotates refresh tokens on every use.
{
  const tokenStore = {
    access_token: "old-token",
    refresh_token: "refresh-1",
    expires_at: Date.now() - 1000,
    client_id: "client-1"
  };
  let refreshes = 0;
  const realFetch = globalThis.fetch;
  globalThis.browser = {
    storage: { local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, tokenStore[k]])),
      set: async (o) => Object.assign(tokenStore, o)
    } }
  };
  globalThis.fetch = async () => {
    refreshes++;
    await new Promise((r) => setTimeout(r, 10));
    return new Response(JSON.stringify({ access_token: "new-token", refresh_token: "refresh-2", expires_in: 3600 }), {
      status: 200, headers: { "Content-Type": "application/json" }
    });
  };
  const [t1, t2] = await Promise.all([accessToken(), accessToken()]);
  assert.equal(t1, "new-token");
  assert.equal(t2, "new-token");
  assert.equal(refreshes, 1, "concurrent refreshes coalesce into one POST /token");
  globalThis.fetch = realFetch;
  delete globalThis.browser;
}

// 2. notion-search may return type "data_source" for databases.
assert.deepEqual(
  parseResults(JSON.stringify({ results: [{ id: "11111111-1111-4111-8111-111111111111", title: "Reading", type: "data_source" }] })),
  [{ id: "11111111-1111-4111-8111-111111111111", title: "Reading", type: "database" }],
  "data_source results normalize to database"
);

// 3. SSE streams with trailing notifications or non-JSON frames still yield the response.
const multiSSE = [
  'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":50}}',
  'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"content":[{"text":"ok"}]}}',
  'event: message\ndata: [DONE]'
].join("\n\n");
assert.deepEqual(parseSSE(multiSSE).result, { content: [{ text: "ok" }] }, "parseSSE picks the JSON-RPC response over trailing frames");

// 4. Parentheses in URLs are escaped in Markdown links.
const wiki = buildMarkdown({ url: "https://en.wikipedia.org/wiki/Python_(programming_language)", title: "Python", body: "Intro." });
assert.ok(wiki.includes("[Python](https://en.wikipedia.org/wiki/Python_%28programming_language%29)"), "URL parens are encoded in markdown link");

// 5. extractPage() survives non-string JSON-LD dates, array authors, null body,
// oversized cover URLs, empty/headerless tables, and truncated code fences.
{
  let capturedService;
  class FakeTd {
    constructor() { capturedService = this; this.rules = {}; }
    addRule(k, r) { this.rules[k] = r; return this; }
    turndown() { return "```js\n" + "a".repeat(60050); }
  }
  const ldJson = JSON.stringify({
    "@type": "Article",
    datePublished: 20260401,
    author: [{ "@type": "Person", name: "Alice" }, { "@type": "Person", name: "Bob" }]
  });
  globalThis.document = {
    title: "Edge Case",
    body: null,
    querySelector: (sel) =>
      sel === 'meta[property="og:image"]' ? { content: "https://cdn.example.com/" + "x".repeat(2100) } : null,
    querySelectorAll: (sel) =>
      sel.includes("ld+json") ? [{ textContent: ldJson }] : [],
    cloneNode: () => globalThis.document
  };
  globalThis.location = { href: "https://example.com/edge" };
  globalThis.getSelection = () => null;
  globalThis.Readability = class { parse() { return { content: "<p>x</p>" }; } };
  globalThis.TurndownService = FakeTd;
  globalThis.turndownPluginGfm = { gfm: () => {} };

  const edge = extractPage();
  assert.equal(edge.author, "Alice, Bob", "array JSON-LD authors are joined");
  assert.equal(edge.published, "20260401", "non-string JSON-LD datePublished does not throw");
  assert.equal(edge.image, "", "oversized cover URL (>2000 chars) is dropped");
  assert.equal(edge.truncated, true);
  assert.ok(edge.body.endsWith("\n```"), "truncated fenced code block is closed");

  // Tables are built from the DOM: turndown-plugin-gfm keeps a table whose
  // <tbody> follows a <caption> as raw HTML, and splits a row whose cell holds
  // a paragraph. The rule takes every table; `service.turndown(cell)` is faked
  // to hand back what each cell holds.
  const safeTable = capturedService.rules.safeTable;
  assert.ok(safeTable, "extractPage registers a safeTable rule");
  assert.equal(safeTable.filter, "table", "it takes every table, so none is left to gfm's keep() as raw HTML");
  capturedService.turndown = (n) => n.md ?? "";
  const cell = (md, colspan = null) => ({ md, getAttribute: (n) => (n === "colspan" ? colspan : null) });
  const table = (rows, extra = {}) => ({ nodeName: "TABLE", rows: rows.map((cells) => ({ cells })), caption: null, querySelector: () => null, ...extra });

  assert.equal(safeTable.replacement("", table([])), "", "empty table renders nothing");
  assert.equal(safeTable.replacement("", table([[cell("")], [cell(" ")]])), "", "a table of empty cells renders nothing");
  assert.equal(
    safeTable.replacement("", table([[cell("A"), cell("B")], [cell("1"), cell("2")]])),
    "\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n",
    "a data table becomes a pipe table, its first row the header"
  );
  assert.equal(
    safeTable.replacement("", table([[cell("A"), cell("B")], [cell("1"), cell("2")]], { caption: { md: "Summary\nof types" } })),
    "\n\nSummary of types\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n",
    "a caption sits on a line above the table, not in the header row"
  );
  assert.equal(
    safeTable.replacement("", table([[cell("A"), cell("B")], [cell("one\n\ntwo\n- x"), cell("a|b")]])),
    "\n\n| A | B |\n| --- | --- |\n| one two - x | a\\|b |\n\n",
    "a cell with paragraphs or a list stays on its row, and a pipe in it is escaped"
  );
  assert.equal(
    safeTable.replacement("", table([[cell("A"), cell("B"), cell("C")], [cell("Wide", "2"), cell("x")], [cell("1")]])),
    "\n\n| A | B | C |\n| --- | --- | --- |\n| Wide |  | x |\n| 1 |  |  |\n\n",
    "a colspan keeps the columns aligned, and a short row is padded"
  );
  assert.equal(
    safeTable.replacement("", table([[cell("Left\n\nside"), cell("Right")]], { querySelector: () => ({}) })),
    "\n\nLeft\n\nside\n\nRight\n\n",
    "a table with tables inside is layout: its cells come out as paragraphs"
  );
  const huge = safeTable.replacement("", table(Array.from({ length: 150000 }, (_, i) => [cell(`r${i}`), cell("x")])));
  assert.equal(huge.split("\n").filter((l) => /^\| r/.test(l)).length, 600, "a huge table is cut at 600 rows (header included) - and 150,000 rows do not overflow the stack");
  assert.equal(
    safeTable.replacement("", table([[cell("Only")], [cell("column")]])),
    "\n\nOnly\n\ncolumn\n\n",
    "so is a single column"
  );

  // Quotes in image title and parens in image URL are escaped.
  const imgRule = capturedService.rules.lazyImage;
  assert.equal(
    imgRule.replacement("", { getAttribute: (n) => ({ src: "https://example.com/a_(1).png", title: 'Say "hi"' }[n] ?? null) }),
    '![](https://example.com/a_%281%29.png "Say \\"hi\\"")',
    "image URL parens and title quotes are escaped"
  );

  // Null document.body does not crash when falling back to collectLinks().
  globalThis.Readability = class { parse() { return null; } };
  const noBody = extractPage();
  assert.equal(noBody.body, "", "null document.body falls back cleanly without throwing");

  delete globalThis.document;
  delete globalThis.location;
  delete globalThis.getSelection;
  delete globalThis.Readability;
  delete globalThis.TurndownService;
  delete globalThis.turndownPluginGfm;
}

// 5b. A page with no <title> takes its first heading; a cut at the size cap falls
// on a line; a bare image is clipped as the image.
{
  const make = (extra = {}) => ({
    title: "",
    contentType: "text/html",
    body: null,
    querySelector: (sel) => (sel === "h1" ? { textContent: "  A\n   heading " } : null),
    querySelectorAll: () => [],
    cloneNode: () => globalThis.document,
    ...extra
  });
  const run = (md, doc, href = "https://example.com/p") => {
    globalThis.document = doc;
    globalThis.location = { href };
    globalThis.getSelection = () => null;
    globalThis.Readability = class { parse() { return { content: "<p>x</p>" }; } };
    globalThis.TurndownService = class { constructor() { this.rules = {}; } addRule() { return this; } turndown() { return md; } };
    globalThis.turndownPluginGfm = { gfm: () => {} };
    return extractPage();
  };

  assert.equal(run("Hello.", make()).title, "A heading", "no <title>: the first heading names the clip");
  assert.equal(run("Hello.", make({ title: "Real title" })).title, "Real title", "a <title> still wins");

  const long = run("x".repeat(59990) + "\n" + "y".repeat(500), make());
  assert.equal(long.truncated, true);
  assert.equal(long.body, "x".repeat(59990), "the cut backs up to the end of a line instead of splitting one");
  assert.equal(run("z".repeat(61000), make()).body.length, 60000, "with no line to back up to, it cuts at the cap");

  const bare = run("", make({ contentType: "image/png", title: "pic.png (800×600)" }), "https://upload.example.com/a/pic_(1).png");
  assert.equal(bare.body, "![](https://upload.example.com/a/pic_%281%29.png)", "a bare image is clipped as the image");
  assert.equal(bare.kind, "link");

  delete globalThis.document;
  delete globalThis.location;
  delete globalThis.getSelection;
  delete globalThis.Readability;
  delete globalThis.TurndownService;
  delete globalThis.turndownPluginGfm;
}

// 6. getTabData falls back to a link clip on http(s) tabs where injection is
// blocked (e.g. PDF viewer), and still refuses internal browser pages.
{
  globalThis.browser = {
    scripting: { executeScript: async () => { throw new Error("blocked"); } },
    tabs: {
      get: async (id) => id === 1
        ? { url: "https://arxiv.org/pdf/2401.00001.pdf", title: "Paper PDF" }
        : { url: "about:debugging", title: "Debugging" }
    }
  };
  const pdf = await getTabData(1);
  assert.equal(pdf.url, "https://arxiv.org/pdf/2401.00001.pdf");
  assert.equal(pdf.title, "Paper PDF");
  assert.equal(pdf.siteName, "arxiv.org");
  assert.equal(pdf.kind, "link");
  await assert.rejects(() => getTabData(2), /Can't read this page/);
  delete globalThis.browser;
}

// 7. clipTo retries without icon/cover if Notion rejects them.
{
  const clipStore = {};
  const calls = [];
  const realFetch = globalThis.fetch;
  useTokenSource(async () => "tok");
  globalThis.browser = {
    scripting: {
      executeScript: async ({ func, args }) => func === probeImages ? [{ result: { image: args[0].image, icon: args[0].icon } }] : func ? [{
        result: {
          url: "https://example.com/post",
          title: "My Post",
          description: "Desc",
          siteName: "Example",
          author: "",
          published: "",
          duration: "",
          selection: "",
          image: "https://example.com/bad-cover.webp",
          icon: "https://example.com/favicon.ico",
          kind: "article",
          body: "Body text.",
          truncated: false
        }
      }] : []
    },
    storage: { local: {
      get: async (k) => ({ [k]: clipStore[k] }),
      set: async (o) => Object.assign(clipStore, o)
    } }
  };
  globalThis.fetch = async (_url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === "initialize") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        status: 200, headers: { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }
      });
    }
    if (req.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (req.method === "tools/call") {
      calls.push(req.params);
      if (calls.length === 1) {
        return new Response(JSON.stringify({
          jsonrpc: "2.0", id: 2,
          result: { isError: true, content: [{ text: JSON.stringify({ message: "Invalid cover URL" }) }] }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: 2,
        result: { content: [{ text: JSON.stringify({ pages: [{ id: "11111111-1111-4111-8111-111111111111", url: "https://app.notion.com/p/11111111111141118111111111111111" }] }) }] }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("unexpected rpc: " + req.method);
  };

  const out = await clipTo(1, { parentId: "22222222-2222-4222-8222-222222222222", known: "page" });
  assert.equal(out.link, "https://app.notion.com/p/11111111111141118111111111111111");
  assert.equal(calls.length, 2, "retried once without icon/cover");
  assert.ok("cover" in calls[0].arguments.pages[0], "first attempt included cover");
  assert.ok(!("cover" in calls[1].arguments.pages[0]) && !("icon" in calls[1].arguments.pages[0]), "retry omitted icon and cover");
  assert.equal(clipStore.clipped.length, 1, "clip history recorded the save");

  globalThis.fetch = realFetch;
  delete globalThis.browser;
}

// 7b. A cover or icon is only kept when the page can load it at a usable size.
// Notion never checks the address it is given and saves a blank banner or icon
// slot for one that does not display.
{
  const sizes = {
    "https://x.test/cover.jpg": [1200, 630],
    "https://x.test/pixel.gif": [1, 1],
    "https://x.test/icon.png": [180, 180],
    "https://x.test/tiny.ico": [16, 16],
    "https://x.test/dot.ico": [8, 8],
    "https://x.test/logo.svg": [0, 0],
    "https://x.test/logo.svg?v=2": [0, 0]
  };
  const requested = [];
  globalThis.Image = class {
    set src(value) {
      requested.push({ src: value, referrerPolicy: this.referrerPolicy });
      const size = sizes[value];
      if (value.includes("hang")) return; // never settles
      setTimeout(() => {
        if (!size) return this.onerror?.();
        [this.naturalWidth, this.naturalHeight] = size;
        this.onload?.();
      }, 0);
    }
  };

  assert.deepEqual(
    await probeImages({ image: "https://x.test/cover.jpg", icon: "https://x.test/icon.png" }),
    { image: "https://x.test/cover.jpg", icon: "https://x.test/icon.png" },
    "images that load at a usable size are kept"
  );
  assert.ok(requested.every((r) => r.referrerPolicy === "no-referrer"), "no Referer, so a hotlink check on this site does not pass it");
  assert.deepEqual(
    await probeImages({ image: "https://x.test/missing.jpg", icon: "https://x.test/tiny.ico" }),
    { image: "", icon: "https://x.test/tiny.ico" },
    "an address that errors is dropped; a 16px favicon is kept - it loads, which is all the check is for"
  );
  assert.deepEqual(
    await probeImages({ image: "", icon: "https://x.test/dot.ico" }),
    { image: "", icon: "" },
    "an icon under 16px is a dot, not an icon"
  );
  assert.deepEqual(
    await probeImages({ image: "https://x.test/logo.svg?v=2", icon: "https://x.test/logo.svg" }),
    { image: "https://x.test/logo.svg?v=2", icon: "https://x.test/logo.svg" },
    "a vector is kept whatever size it declares"
  );
  assert.deepEqual(
    await probeImages({ image: "https://x.test/pixel.gif", icon: "" }),
    { image: "", icon: "" },
    "a tracking pixel is not a cover"
  );
  assert.deepEqual(
    await probeImages({ image: "https://x.test/hang.jpg", icon: "https://x.test/icon.png", wait: 20 }),
    { image: "", icon: "https://x.test/icon.png" },
    "an image that never settles is dropped after the wait, and does not hold the other back"
  );
  assert.deepEqual(await probeImages({}), { image: "", icon: "" }, "nothing to check is nothing kept");
  delete globalThis.Image;

  // getTabData applies the check, and survives its failing.
  const page = (extra) => ({ url: "https://example.com/p", title: "P", kind: "link", body: "", truncated: false, ...extra });
  let probed = [];
  const withProbe = (probe) => ({
    scripting: {
      executeScript: async ({ func, args }) => {
        if (func === probeImages) { probed.push(args[0]); return probe(args[0]); }
        return func ? [{ result: page({ image: "https://x.test/cover.jpg", icon: "https://x.test/icon.png" }) }] : [];
      }
    }
  });

  globalThis.browser = withProbe((a) => [{ result: { image: "", icon: a.icon } }]);
  let got = await getTabData(1);
  assert.deepEqual([got.image, got.icon], ["", "https://x.test/icon.png"], "what the page could not load is dropped, the rest kept");

  globalThis.browser = withProbe(() => { throw new Error("blocked"); });
  got = await getTabData(1);
  assert.deepEqual([got.image, got.icon], ["", ""], "a failed check drops both rather than risking blanks");

  globalThis.browser = withProbe(() => []);
  got = await getTabData(1);
  assert.deepEqual([got.image, got.icon], ["", ""], "no answer from the check drops both");

  probed = [];
  globalThis.browser = { scripting: { executeScript: async ({ func }) => func ? [{ result: page({ image: "", icon: "" }) }] : [] } };
  globalThis.browser.scripting.executeScript = ((inner) => async (opts) => { if (opts.func === probeImages) probed.push(opts); return inner(opts); })(globalThis.browser.scripting.executeScript);
  await getTabData(1);
  assert.equal(probed.length, 0, "a page with no image or icon is not probed");
  delete globalThis.browser;
}

// 8. flushHighlights: every highlight becomes a new page, and where it goes follows the popup.
{
  const store = {};
  const calls = [];
  const realFetch = globalThis.fetch;
  const DB = "88888888-8888-4888-8888-888888888888";
  const SOURCE = "55555555-5555-4555-8555-555555555555";
  const PAGE = "66666666-6666-4666-8666-666666666666";
  useTokenSource(async () => "tok");
  globalThis.browser = { storage: { local: {
    get: async (k) => Object.fromEntries([].concat(k).map((x) => [x, store[x]])),
    set: async (o) => Object.assign(store, o)
  } } };
  globalThis.fetch = async (_url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === "initialize") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        status: 200, headers: { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }
      });
    }
    if (req.method === "notifications/initialized") return new Response(null, { status: 202 });
    calls.push(req.params);
    // What notion-fetch says about the popup's database: its source and its columns.
    const text = req.params.name === "notion-fetch"
      ? JSON.stringify({
          metadata: { type: "database" },
          text: `<database url="https://app.notion.com/p/${DB.replace(/-/g, "")}" data-source-url="collection://${SOURCE}">Reading list</database>\n`
            + "<data-source-state>" + JSON.stringify({ schema: { a: { name: "Name", type: "title" }, b: { name: "URL", type: "url" } } }) + "</data-source-state>"
        })
      : "{}";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ text }] } }), {
      status: 200, headers: { "Content-Type": "application/json" }
    });
  };
  const writes = () => calls.filter((c) => c.name !== "notion-fetch");
  const waiting = () => [{
    key: "k1", canonical: "https://example.com/a", url: "https://example.com/a", title: "Article A",
    site: "example.com", text: "A passage.", created: Date.UTC(2026, 10, 19), synced: null
  }];
  const reset = () => { calls.length = 0; store.highlights = waiting(); delete store.destinations; delete store.parent; delete store.parentType; };

  store.highlights = [];
  assert.equal(await flushHighlights(), 0, "nothing waiting sends nothing");
  assert.equal(calls.length, 0, "and does not even look for a destination");

  // No destination anywhere: the worker opens the popup, so the error says so.
  reset();
  await assert.rejects(() => flushHighlights(), (e) => e.code === "no-destination" && /Pick one in the popup/.test(e.message),
    "no destination is reported as such, so the worker can open the popup");
  assert.equal(calls.length, 0, "and nothing is sent");
  assert.equal(pending(store.highlights).length, 1, "the highlight stays queued");

  // The default: the destination picked in the popup. A page gets a new child page.
  reset();
  store.parent = PAGE; store.parentType = "page";
  assert.equal(await flushHighlights(), 1);
  assert.equal(calls.length, 1, "a page destination needs no extra read");
  assert.equal(calls[0].name, "notion-create-pages", "a highlight is a new page, never an append");
  assert.deepEqual(calls[0].arguments.parent, { page_id: PAGE });
  assert.equal(calls[0].arguments.pages[0].properties.title, "A passage.", "the passage is the title");
  assert.ok(calls[0].arguments.pages[0].content.startsWith("> A passage."), "and the page holds the quote");
  assert.match(calls[0].arguments.pages[0].content, /— \[Article A\]\(https:\/\/example\.com\/a\) · example\.com · 2026-11-19/);
  assert.equal(calls[0].arguments.allow_async, false, "and waits for the result before stamping");
  assert.equal(pending(store.highlights).length, 0, "it is stamped as sent");

  // ...and a database gets a new row, its columns matched from the schema.
  reset();
  store.parent = DB; store.parentType = "database";
  assert.equal(await flushHighlights(), 1);
  assert.equal(calls[0].name, "notion-fetch", "a database is read first, for its source and columns");
  assert.equal(writes()[0].name, "notion-create-pages");
  assert.deepEqual(writes()[0].arguments.parent, { data_source_id: SOURCE });
  assert.equal(writes()[0].arguments.pages[0].properties.Name, "A passage.", "the passage goes in the title column");
  assert.equal(writes()[0].arguments.pages[0].properties["userDefined:URL"], "https://example.com/a", "a URL column is spelled the way Notion wants");

  // A destination whose kind was never settled is worked out from what Notion says.
  reset();
  store.parent = DB; store.parentType = "";
  assert.equal(await flushHighlights(), 1);
  assert.deepEqual(writes()[0].arguments.parent, { data_source_id: SOURCE }, "an unsettled destination is read, not guessed");

  // A destination chosen in Settings wins over the popup's.
  reset();
  store.parent = PAGE; store.parentType = "page";
  store.destinations = { highlights: { kind: "database", dataSourceId: SOURCE, mapping: { text: { name: "Highlight", type: "TITLE" } } } };
  assert.equal(await flushHighlights(), 1);
  assert.deepEqual(calls[0].arguments.parent, { data_source_id: SOURCE }, "Settings overrides the popup");
  assert.equal(calls[0].arguments.pages[0].properties.Highlight, "A passage.");

  reset();
  store.destinations = { highlights: { kind: "database", dataSourceId: SOURCE } };
  await assert.rejects(() => flushHighlights(), /No passage column mapped/, "a Settings database with no passage column is not guessed at");

  reset();
  store.destinations = { highlights: { kind: "page", pageId: PAGE } };
  assert.equal(await flushHighlights(), 1);
  assert.equal(calls[0].name, "notion-create-pages", "a page chosen in Settings gets new pages too, not appended quotes");
  assert.deepEqual(calls[0].arguments.parent, { page_id: PAGE });

  reset();
  store.destinations = { highlights: { dataSourceId: SOURCE, mapping: { text: { name: "Highlight", type: "TITLE" } } } };
  await flushHighlights();
  assert.deepEqual(calls[0].arguments.parent, { data_source_id: SOURCE }, "a config stored before pages were allowed is a database");

  globalThis.fetch = realFetch;
  delete globalThis.browser;
}

// 9. The right-click menu: a highlight or an image is clipped to the destination
// picked in the menu itself - the page chosen in the popup, or a database inside it.
{
  const PAGE = "66666666-6666-4666-8666-666666666666";
  const DB1 = "88888888-8888-4888-8888-888888888888";
  const DB2 = "99999999-9999-4999-8999-999999999999";
  const SRC1 = "55555555-5555-4555-8555-555555555555";
  const FILE = "428542df-8f34-818d-aad3-00b2bb55429a";

  // The key of a plain highlight is what it always was, so history still matches.
  assert.equal(dedupeKey("https://e.com/a", " A  b "), "https://e.com/a\u0000A b", "a plain highlight's key is unchanged");
  assert.notEqual(dedupeKey("https://e.com/a", "A", "", DB1), dedupeKey("https://e.com/a", "A"), "the same passage to another destination is its own clip");
  assert.notEqual(dedupeKey("https://e.com/a", "I", "https://e.com/1.png"), dedupeKey("https://e.com/a", "I", "https://e.com/2.png"), "two images on one page are two clips");

  let r = addHighlight([], { text: "Quote", url: "https://e.com/a", target: { id: DB1, type: "database" } });
  r = addHighlight(r.list, { text: "Quote", url: "https://e.com/a", target: { id: PAGE, type: "page" } });
  assert.equal(r.added && r.list.length, 2, "one passage sent to two destinations is kept twice");
  assert.equal(addHighlight(r.list, { text: "Quote", url: "https://e.com/a", target: { id: PAGE, type: "page" } }).added, false, "and the same one twice to the same place is a repeat");
  assert.deepEqual(r.list[0].target, { id: PAGE, type: "page" }, "the record remembers where it was clipped to");

  // Images: only addresses Notion can fetch.
  assert.equal(imageSrc("https://cdn.e.com/p.png?x=1"), "https://cdn.e.com/p.png?x=1");
  assert.equal(imageSrc("data:image/png;base64,AAAA"), "", "an inline image cannot be clipped");
  assert.equal(imageSrc("blob:https://e.com/1"), "", "nor a blob");
  assert.equal(imageSrc("https://e.com/" + "x".repeat(2100)), "", "nor an address Notion would refuse");
  assert.equal(imageSrc(undefined), "");

  const pic = { text: "Image from e.com", image: "https://cdn.e.com/a_(1).png", url: "https://e.com/a", title: "Post", site: "e.com", created: Date.UTC(2026, 10, 19) };
  assert.equal(imageBlock(pic), "![](https://cdn.e.com/a_%281%29.png)", "parens in an address are escaped");
  const picPage = highlightPage(pic);
  assert.equal(picPage.title, "Image from e.com");
  assert.ok(picPage.content.startsWith("![](https://cdn.e.com/a_%281%29.png)\n\n— [Post](https://e.com/a)"), "an image's page holds the image, then where it came from");
  assert.ok(!picPage.content.includes(">"), "and no quote");

  // Notion stores a copy of the image when it can; the block then points at the file.
  assert.equal(imageBlock({ ...pic, stored: `<image source="file-upload://${FILE}" />` }), `<image source="file-upload://${FILE}" />`, "a stored copy replaces the link");
  assert.equal(imageFilename("https://cdn.e.com/a/b/Photo%20One.JPG?w=800"), "Photo-One.JPG", "the file's name comes from the end of the path");
  assert.equal(imageFilename("https://cdn.e.com/a_(1).png"), "a_-1-.png", "characters Notion may not accept in a name are replaced");
  assert.equal(imageFilename("https://pbs.twimg.com/media/Abc123?format=jpg&name=large"), "Abc123.jpg", "Twitter-style ?format= names the type");
  assert.equal(imageFilename("https://images.e.com/photo-123?w=800"), "", "an address that does not say its type is not guessed at");
  assert.equal(imageFilename("https://e.com/pic.avif"), "", "nor one of a type Notion does not take");
  assert.equal(imageFilename("https://e.com/"), "");
  assert.equal(imageFilename("not a url"), "");
  assert.ok(imageFilename(`https://e.com/${"x".repeat(300)}.png`).length <= 100 && imageFilename(`https://e.com/${"x".repeat(300)}.png`).endsWith(".png"), "a long name is shortened without losing its extension");
  assert.equal(storedImage(JSON.stringify({ status: "uploaded", markdown_source: `file-upload://${FILE}`, suggested_markdown: "..." })), `<image source="file-upload://${FILE}" />`, "the page block is built from the stored file's source");
  assert.equal(storedImage(JSON.stringify({ status: "pending", markdown_source: `file-upload://${FILE}` })), "", "a file not stored yet is not used");
  assert.equal(storedImage(JSON.stringify({ status: "uploaded", markdown_source: 'file-upload://x" /><b>' })), "", "a source that is not a file id is not put into markup");
  assert.equal(storedImage("{}"), "");
  assert.equal(storedImage("not json"), "");

  // flushPending: one destination's highlights to a batch, and one failing does not hold the rest.
  const store = {};
  globalThis.browser = { storage: { local: {
    get: async (k) => ({ [k]: store[k] }),
    set: async (o) => Object.assign(store, o)
  } } };
  const to = (id) => id ? { id, type: "database" } : undefined;
  store.highlights = [
    { key: "d1", synced: null },
    { key: "a1", synced: null, target: to(DB1) },
    { key: "b1", synced: null, target: to(DB2) },
    { key: "a2", synced: null, target: to(DB1) }
  ];
  const sent = [];
  await flushPending(async (batch, target) => { sent.push([target?.id ?? "", batch.map((h) => h.key)]); });
  assert.deepEqual(sent, [["", ["d1"]], [DB1, ["a1", "a2"]], [DB2, ["b1"]]], "a batch is one destination's, told which it is for");
  assert.equal(pending(store.highlights).length, 0);

  store.highlights = [
    { key: "a1", synced: null, target: to(DB1) },
    { key: "b1", synced: null, target: to(DB2) },
    { key: "d1", synced: null }
  ];
  await assert.rejects(
    () => flushPending(async (_batch, target) => { if (target?.id === DB1) throw new Error("gone"); }),
    /gone/,
    "the failure is reported once the others have been tried"
  );
  assert.deepEqual(pending(store.highlights).map((h) => h.key), ["a1"], "only the destination that failed stays queued");
  delete globalThis.browser;

  // The menu offers the default, the popup's page, and the databases found in it.
  assert.deepEqual(menuTargets({}), [], "no destination, no entries: the item opens the popup");
  assert.deepEqual(
    menuTargets({ parent: PAGE, parentType: "page", parentTitle: "Reading" }),
    [{ id: PAGE, type: "page", title: "Reading" }],
    "a page alone is a single plain item"
  );
  const full = menuTargets({
    parent: PAGE, parentType: "page", parentTitle: "Reading",
    parentChildren: { id: PAGE, items: [{ id: DB1, title: "Quotes", type: "database" }, { id: DB2, title: "Papers", type: "database" }, { id: PAGE, title: "self" }] },
    destinations: { highlights: { kind: "page", pageId: DB2, name: "Inbox" } }
  });
  assert.deepEqual(full.map((t) => [t.id, t.title]), [["", "Inbox"], [PAGE, "Reading"], [DB1, "Quotes"], [DB2, "Papers"]],
    "Settings' destination first, then the page, then its databases - the page itself not repeated");
  assert.equal(
    menuTargets({ parent: PAGE, parentChildren: { id: DB1, items: [{ id: DB2, title: "Old" }] } }).length, 1,
    "databases found in another page are not this page's"
  );
  assert.equal(menuTargets({ parent: PAGE, parentChildren: { id: PAGE, items: Array.from({ length: 40 }, (_, i) => ({ id: `${i}`.padStart(32, "a"), title: "d" })) } }).length, 12, "the menu is capped");

  assert.equal(menuLabel({ title: "Reading", type: "page" }), "Page: Reading");
  assert.equal(menuLabel({ title: "Quotes", type: "database" }), "Database: Quotes");
  assert.equal(menuLabel({ title: "Inbox", settings: true }), "Highlights: Inbox");
  assert.equal(menuLabel({ title: "", type: "" }), "Untitled");
  assert.equal(menuLabel({ title: "R&D 100% %s", type: "page" }), "Page: R&&D 100%% %%s", "& and %s are doubled so the menu shows them literally");
  assert.ok(menuLabel({ title: "x".repeat(100), type: "page" }).length < 60, "a long title is shortened");

  assert.deepEqual(parseMenuItemId(menuItemId("hl", DB1)), { kind: "hl", id: DB1 });
  assert.deepEqual(parseMenuItemId(menuItemId("img")), { kind: "img", id: "" }, "the default is an id with nothing after the colon");
  assert.equal(parseMenuItemId("hl"), null, "a submenu's parent is not a destination");
  assert.equal(parseMenuItemId("slipclip-clip"), null);

  // flushHighlights routes each highlight to where it was clipped.
  const kv = {};
  const calls = [];
  const realFetch = globalThis.fetch;
  useTokenSource(async () => "tok");
  globalThis.browser = { storage: { local: {
    get: async (k) => Object.fromEntries([].concat(k).map((x) => [x, kv[x]])),
    set: async (o) => Object.assign(kv, o)
  } } };
  globalThis.fetch = async (_url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === "initialize") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200, headers: { "Content-Type": "application/json", "Mcp-Session-Id": "s1" } });
    }
    if (req.method === "notifications/initialized") return new Response(null, { status: 202 });
    calls.push(req.params);
    const id = req.params.arguments?.id;
    if (req.params.name === "notion-create-attachment") {
      const a = req.params.arguments;
      if (a.source_url.includes("blocked")) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { isError: true, content: [{ text: JSON.stringify({ message: "Could not download the file" }) }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (a.source_url.includes("stored")) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ text: JSON.stringify({ file_upload_id: FILE, filename: a.filename, status: "uploaded", markdown_source: `file-upload://${FILE}` }) }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    }
    const text = req.params.name !== "notion-fetch" ? "{}"
      : id === DB1 ? JSON.stringify({
          metadata: { type: "database" },
          text: `<database url="https://app.notion.com/p/${DB1.replace(/-/g, "")}" data-source-url="collection://${SRC1}">Quotes</database>\n`
            + "<data-source-state>" + JSON.stringify({ schema: { a: { name: "Name", type: "title" } } }) + "</data-source-state>"
        })
      : "nothing here";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ text }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const writes = () => calls.filter((c) => c.name === "notion-create-pages");
  const hl = (key, extra = {}) => ({ key, canonical: "https://e.com/a", url: "https://e.com/a", title: "Post", site: "e.com", text: `Passage ${key}`, created: Date.UTC(2026, 10, 19), synced: null, ...extra });

  kv.parent = PAGE; kv.parentType = "page";
  kv.highlights = [
    hl("def"),
    hl("pg", { target: { id: PAGE, type: "page" } }),
    hl("db", { target: { id: DB1, type: "database" } }),
    hl("img", { text: "Image from e.com", image: "https://cdn.e.com/p.png", target: { id: DB1, type: "database" } })
  ];
  assert.equal(await flushHighlights(), 4);
  const parents = writes().map((c) => c.arguments.parent);
  assert.deepEqual(parents, [{ page_id: PAGE }, { page_id: PAGE }, { data_source_id: SRC1 }],
    "the default and a page target each make child pages; a database target makes rows");
  const rows = writes()[2].arguments.pages;
  assert.equal(rows[0].properties.Name, "Passage db", "a database row's title is the passage");
  assert.ok(!("content" in rows[0]), "a text row has no body");
  assert.equal(rows[1].properties.Name, "Image from e.com");
  assert.equal(rows[1].content, "![](https://cdn.e.com/p.png)", "an image row holds the image as its body");
  assert.ok(writes()[1].arguments.pages[0].content.startsWith("> Passage pg"), "a page target gets a quote page");
  assert.equal(pending(kv.highlights).length, 0);

  // An image clipped to a page is a page holding the image.
  calls.length = 0;
  kv.highlights = [hl("img2", { text: "Image from e.com", image: "https://cdn.e.com/q.png", target: { id: PAGE, type: "page" } })];
  await flushHighlights();
  assert.ok(writes()[0].arguments.pages[0].content.startsWith("![](https://cdn.e.com/q.png)"), "an image on a page destination is an image block");

  // Notion is asked to keep a copy of each image, and the page points at the copy.
  const attachments = () => calls.filter((c) => c.name === "notion-create-attachment");
  calls.length = 0;
  kv.highlights = [hl("copy", { text: "Image from e.com", image: "https://cdn.e.com/stored/pic.png", target: { id: PAGE, type: "page" } })];
  await flushHighlights();
  assert.deepEqual(attachments().map((c) => c.arguments), [{ source_url: "https://cdn.e.com/stored/pic.png", filename: "pic.png" }], "Notion is asked to download the image");
  assert.ok(writes()[0].arguments.pages[0].content.startsWith(`<image source="file-upload://${FILE}" />`), "and the page holds the copy, not the link");
  assert.ok(!JSON.stringify(kv.highlights).includes("file-upload"), "the copy's reference is not saved with the highlight");

  calls.length = 0;
  kv.highlights = [hl("copyrow", { text: "Image from e.com", image: "https://cdn.e.com/stored/pic.png", target: { id: DB1, type: "database" } })];
  await flushHighlights();
  assert.equal(writes()[0].arguments.pages[0].content, `<image source="file-upload://${FILE}" />`, "a database row holds the copy as its body");

  // When Notion cannot fetch the image, the page links it instead - the clip still lands.
  calls.length = 0;
  kv.highlights = [hl("blocked", { text: "Image from e.com", image: "https://cdn.e.com/blocked/pic.png", target: { id: PAGE, type: "page" } })];
  assert.equal(await flushHighlights(), 1);
  assert.equal(attachments().length, 1);
  assert.ok(writes()[0].arguments.pages[0].content.startsWith("![](https://cdn.e.com/blocked/pic.png)"), "an image Notion cannot download stays a link");

  // An address that does not say its type is not sent for copying at all.
  calls.length = 0;
  kv.highlights = [hl("notype", { text: "Image from e.com", image: "https://images.e.com/photo-123?w=800", target: { id: PAGE, type: "page" } })];
  await flushHighlights();
  assert.equal(attachments().length, 0, "no type, no copy attempt");
  assert.ok(writes()[0].arguments.pages[0].content.startsWith("![](https://images.e.com/photo-123?w=800)"));

  // A text highlight asks Notion for nothing extra.
  calls.length = 0;
  kv.highlights = [hl("plain", { target: { id: PAGE, type: "page" } })];
  await flushHighlights();
  assert.equal(attachments().length, 0);

  // A destination Notion cannot read does not hold up the others, and stays queued.
  calls.length = 0;
  kv.highlights = [hl("lost", { target: { id: DB2, type: "" } }), hl("ok", { target: { id: PAGE, type: "page" } })];
  await assert.rejects(() => flushHighlights(), /Pick a destination again/);
  assert.deepEqual(pending(kv.highlights).map((h) => h.key), ["lost"], "the readable destination was still sent");

  // A highlight aimed at a destination never trips the "no destination yet" path.
  calls.length = 0;
  delete kv.parent; delete kv.parentType;
  kv.highlights = [hl("t", { target: { id: PAGE, type: "page" } })];
  assert.equal(await flushHighlights(), 1, "an explicit destination needs no popup choice");

  globalThis.fetch = realFetch;
  delete globalThis.browser;
}

// 10. Notion refuses a WHOLE page when an image is not a block of its own - in a
// link, beside text, in a list item, a heading or a table cell, or right after
// another line (confirmed against the real API, 2026-11-30). notionImages
// rewrites a clip's Markdown until every image stands alone.
{
  const U = "https://e.com/a.png";
  const V = "https://e.com/b.png";

  // The rule, as Notion enforces it: outside code, an image is alone on its line
  // (after any quote marker), with a blank line either side.
  const violations = (md) => {
    const bad = [];
    const lines = md.split("\n");
    let fence = "";
    lines.forEach((line, i) => {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (f && (!fence || f[1][0] === fence)) { fence = fence ? "" : f[1][0]; return; }
      if (fence) return;
      const text = line.replace(/(`+)[^`]*?\1/g, "");
      const found = [...text.matchAll(/(?<!\\)!\[(?:\\.|[^\]\\])*\]\([^)]*\)/g)];
      if (!found.length) return;
      const body = text.replace(/^\s*(?:>\s?)*/, "");
      if (found.length > 1 || body.trim() !== found[0][0]) bad.push(`line ${i}: image not alone: ${line}`);
      const blank = (l) => l === undefined || /^[\s>]*$/.test(l);
      if (!blank(lines[i - 1]) || !blank(lines[i + 1])) bad.push(`line ${i}: no blank line around: ${line}`);
    });
    return bad;
  };
  const ok = (md, msg) => assert.deepEqual(violations(notionImages(md)), [], msg ?? md);

  // What is already fine is left alone.
  assert.equal(notionImages(`Before.\n\n![cap](${U} "t")\n\nAfter.`), `Before.\n\n![cap](${U} "t")\n\nAfter.`, "a standalone image is untouched");
  assert.equal(notionImages("Nothing to see.\n\n- a list\n- of items"), "Nothing to see.\n\n- a list\n- of items", "text without images is untouched");
  assert.equal(notionImages(`> ![](${U})\n>\n> quoted`), `> ![](${U})\n>\n> quoted`, "an image alone inside a quote is allowed");
  assert.equal(notionImages(`\`\`\`\n![](${U}) inline\n\`\`\`\n\nUse \`![](${U})\` for images.`), `\`\`\`\n![](${U}) inline\n\`\`\`\n\nUse \`![](${U})\` for images.`, "code, fenced or inline, is not touched");
  assert.equal(notionImages(`An escaped \\![x](${U}) is just text.`), `An escaped \\![x](${U}) is just text.`, "an escaped image is text");

  // Each refused shape.
  assert.equal(notionImages(`[![alt](${U})](https://e.com/page)`), `![alt](${U})`, "a linked image loses the link and keeps the picture");
  assert.equal(notionImages(`Before ![](${U}) after.`), `Before\n\n![](${U})\n\nafter.`, "an image beside text is split out, in order");
  assert.equal(notionImages(`![one](${U})\n![two](${V})`), `![one](${U})\n\n![two](${V})`, "adjacent images get a blank line between");
  assert.equal(notionImages(`Text line\n![](${U})\nNext line`), `Text line\n\n![](${U})\n\nNext line`, "an image right after or before text gets blank lines");
  assert.equal(notionImages(`- ![](${U})\n- plain`), `![](${U})\n\n- plain`, "an image-only list item becomes the image");
  assert.equal(notionImages(`- see ![](${U}) here`), `- see\n\n![](${U})\n\nhere`, "a list item keeps its words and sends the image out");
  assert.equal(notionImages(`## ![](${U}) The heading`), `## The heading\n\n![](${U})`, "a heading keeps its words, the picture follows");
  assert.equal(notionImages(`[![](${U}) A caption](https://e.com/p)`), `![](${U})\n\nA caption`, "a link holding a picture and words keeps the words");
  assert.equal(notionImages(`> quoted ![](${U}) text`), `> quoted\n>\n> ![](${U})\n>\n> text`, "inside a quote the pieces stay quoted");
  assert.equal(notionImages(`![a \\[b\\]](${U} "say \\"hi\\"")`), `![a \\[b\\]](${U} "say \\"hi\\"")`, "alt and title with escapes survive");

  // A link's address can hold escaped parentheses - turndown writes Taxonomy_(biology) as
  // Taxonomy_\(biology\) - and must not be cut at the first one. (Real Wikipedia output.)
  const WIKI = "https://en.wikipedia.org/wiki/File:Felis_chaus_-_Print_-_%28White%29_\\(1845\\).jpg";
  assert.equal(notionImages(`[![](${U})](${WIKI})`), `![](${U})`, "a linked image whose link has escaped parentheses leaves nothing behind");
  assert.equal(notionImages(`![Mural](${U})\n\n[![](${V})](${WIKI})\n\nA caption.`), `![Mural](${U})\n\n![](${V})\n\nA caption.`);
  assert.equal(
    notionImages(`| A | B |\n| --- | --- |\n| [![](${U})](${WIKI}) | x |`),
    `| A | B |\n| --- | --- |\n| [image](${WIKI}) | x |`,
    "and in a table the link keeps its whole address"
  );

  // A table cell becomes a link, not an image.
  assert.equal(
    notionImages(`| A | B |\n| --- | --- |\n| ![logo](${U}) | [![](${V})](https://e.com/p) |`),
    `| A | B |\n| --- | --- |\n| [logo](${U}) | [image](https://e.com/p) |`,
    "in a table an image is a link to it, and a linked image links where it linked"
  );

  // Whatever the mix, the result is acceptable, rewriting twice changes nothing, and no text is lost.
  const bits = [
    `![](${U})`, `![alt text](${V} "title")`, `[![](${U})](https://e.com/p)`, `[![](${V})](https://e.com/File:A_\\(b\\).jpg)`, `[![x](${U}) cap](https://e.com/Tax_\\(c\\))`, `[![x](${V}) caption](https://e.com/q)`,
    "plain words", "**bold** and `code ![](" + U + ")`", "- list item", "1. numbered", "## Heading", "> quoted",
    "| a | b |", "| --- | --- |", `| ![](${U}) | x |`, "```", "~~~", "", "", "", `![](${U}) trailing`, `leading ![](${V})`
  ];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const md = Array.from({ length: 1 + rnd(12) }, () => bits[rnd(bits.length)]).join(rnd(3) ? "\n" : "\n\n");
    const once = notionImages(md);
    assert.deepEqual(violations(once), [], `fuzz ${round}: ${JSON.stringify(md)} -> ${JSON.stringify(once)}`);
    assert.equal(notionImages(once), once, `fuzz ${round}: not idempotent for ${JSON.stringify(md)}`);
    const words = (t) => t.replace(/!\[[^\]]*\]\((?:\\.|[^)\\])*\)|\]\((?:\\.|[^)\\])*\)|[\[\]|>#*`~\-\d.\s]/g, "").length;
    if (!/^\s*\|/m.test(md) && !/^(`{3}|~{3})/m.test(md)) assert.equal(words(once), words(md), `fuzz ${round}: text lost for ${JSON.stringify(md)}`);
  }

  // A real clip with a linked thumbnail, an infobox image and inline pictures builds a page Notion accepts.
  const clipMd = buildMarkdown({
    url: "https://en.wikipedia.org/wiki/Python", title: "Python", kind: "article", siteName: "Wikipedia", truncated: false,
    body: `[![](${U})](https://en.wikipedia.org/wiki/File:Python.png)\n\n| Python |  |\n| --- | --- |\n| [![](${V})](https://en.wikipedia.org/wiki/File:Logo.svg) |  |\n\nThe language ![](${U}) is popular.`
  });
  assert.deepEqual(violations(clipMd), [], "a clip's finished Markdown never holds an image Notion would refuse");
  assert.ok(clipMd.includes(`![](${U})`) && clipMd.includes("[image](https://en.wikipedia.org/wiki/File:Logo.svg)"));
}

// 11. Notion also refuses a whole page for tag-like text in running prose
// ("<page> is a block tag and cannot be used inline", confirmed against the real
// API, 2026-11-30). Text outside code has its tags escaped the way Notion's own
// spec says; code is left alone.
{
  assert.equal(
    escapeTags('Use <div> and <page url="x">here</page> or a < b, x<y.'),
    'Use \\<div> and \\<page url="x">here\\</page> or a < b, x\\<y.',
    "a tag in prose is escaped; a bare < is not a tag"
  );
  assert.equal(
    escapeTags("```html\n<div>kept</div>\n```\n\nInline `<b>` is code, <b> is not."),
    "```html\n<div>kept</div>\n```\n\nInline `<b>` is code, \\<b> is not.",
    "fenced and inline code are literal already"
  );
  assert.equal(escapeTags("done \\<twice> and <!-- c --> and <?php"), "done \\<twice> and \\<!-- c --> and \\<?php", "an escaped tag is not escaped again; comments and instructions are");
  assert.equal(escapeTags(escapeTags("a <b> c")), escapeTags("a <b> c"), "escaping twice changes nothing");
  assert.equal(plainText("see <page>x</page> and ![a](https://e.com/i.png)"), "see \\<page>x\\</page> and !\\[a](https://e.com/i.png)", "text of the page's own can be neither a tag nor an image");

  const unescaped = (md) => md.replace(/(`+)[^`]*?\1/g, "").match(/(?<!\\)<(?=[A-Za-z\/!?])/g) || [];
  const clip = buildMarkdown({
    url: "https://e.com/a", title: "Using <div> and [brackets]", kind: "article", siteName: "A <b> Site", author: "Ann <ann@e.com>",
    body: 'Text <span class="x">hi</span> and `<code>` too.\n\n```\n<keep>\n```', truncated: false
  });
  assert.deepEqual(unescaped(clip.replace(/```[\s\S]*?```/g, "")), [], "a clip's title, byline and body carry no tag Notion would read");
  assert.ok(clip.includes("`<code>`") && clip.includes("<keep>"), "and its code is intact");
  assert.equal(
    buildMarkdown({ url: "https://e.com/a", title: "T", kind: "article", selection: "see <page>x</page> and ![a](https://e.com/i.png)" }),
    "[T](https://e.com/a)\n\n> see \\<page>x\\</page> and !\\[a](https://e.com/i.png)",
    "a selected passage is quoted as words"
  );

  const page = highlightPage({ text: "a ![x](https://e.com/i.png) <b>b</b>", title: "A <b> title", url: "https://e.com/a", site: "e.com" });
  assert.ok(page.content.startsWith("> a !\\[x](https://e.com/i.png) \\<b>b\\</b>"), "a highlight's quote is words too");
  assert.deepEqual(unescaped(page.content), [], "and so is the title in its source line");
}

console.log("ok");
