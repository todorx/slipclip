// Highlights are captured by background.js and sent to Notion straight away;
// storage.local only holds them while a send is failing or in flight, and
// afterwards as a record of what was sent. Everything that shapes a Notion write
// is pure and covered by test.mjs.

import { normalizeId, unwrapPayload } from "./mcp.js";

// Notion caps a rich-text value at 2000 characters.
export const TEXT_LIMIT = 2000;
export const HIGHLIGHTS_KEY = "highlights";

// Share links vary in the parameters and fragments that decorate the same page.
// ponytail: a fixed list, not a registry - add a parameter when a real link
// fails to dedupe against its twin.
const TRACKING = /^(utm_|fbclid$|gclid$|dclid$|msclkid$|mc_cid$|mc_eid$|igshid$|si$|ref_src$|_hsenc$|_hsmi$|yclid$|twclid$)/i;

// The identity of "the same page". The record keeps the raw url for linking;
// this is only ever used to compare.
export function canonicalUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return String(raw ?? ""); }
  if (!/^https?:$/.test(u.protocol)) return String(raw ?? "");
  u.hash = "";
  u.hostname = u.hostname.replace(/^www\./i, "").toLowerCase();
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  if (u.pathname !== "/") u.pathname = u.pathname.replace(/\/+$/, "");
  return u.href;
}

// The site a highlight came from - the Source column's fallback label when a
// page title is missing.
export function siteOf(url) {
  try { return new URL(url).hostname.replace(/^www\./i, "").toLowerCase(); } catch { return ""; }
}

// A passage is identified by where it came from and what it says. An image is
// told apart by its address, and the same passage sent to another destination is
// a clip of its own - both parts are added only when present, so the key of a
// plain highlight stays what it always was and still matches the sent history.
export function dedupeKey(url, text, image = "", target = "") {
  return `${canonicalUrl(url)}\u0000${String(text ?? "").replace(/\s+/g, " ").trim()}`
    + (image ? `\u0000image:${image}` : "")
    + (target ? `\u0000to:${target}` : "");
}

// Notion fetches an image block's address itself, so only a plain web address
// of a size it accepts can be clipped: a data: or blob: image lives in the page.
export function imageSrc(raw) {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && u.href.length <= TEXT_LIMIT ? u.href : "";
  } catch { return ""; }
}

// Newest first. A duplicate is rejected rather than replaced, so re-highlighting
// something never resets its synced state or its position.
export function addHighlight(list, record) {
  const text = String(record.text ?? "").replace(/\s+/g, " ").trim();
  const key = dedupeKey(record.url, text, record.image, record.target?.id);
  if (list.some((h) => h.key === key)) return { list, added: false };
  return {
    list: [{
      ...record,
      text: text.slice(0, TEXT_LIMIT),
      truncated: text.length > TEXT_LIMIT,
      key,
      canonical: canonicalUrl(record.url),
      note: record.note ?? "",
      created: record.created || Date.now(),
      synced: null
    }, ...list],
    added: true
  };
}

export const pending = (list) => list.filter((h) => !h.synced);

// A sent highlight stays only so that highlighting the same passage again is
// recognised as a repeat. Nothing in the UI lists or deletes them, so they are
// capped - newest kept, the way clip history is. A waiting one is never dropped.
export const SYNCED_CAP = 500;
export function prune(list, cap = SYNCED_CAP) {
  let kept = 0;
  return list.filter((h) => !h.synced || ++kept <= cap);
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// Every line prefixed, blanks included, so a multi-line quote stays one
// blockquote in Notion instead of splitting into a stack of them. Lives here
// rather than in popup.js because both markdown builders need it and this is
// the module without a DOM.
export const quoteLines = (text) =>
  String(text ?? "").split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");

// Notion property names have two sharp edges: "id" and "url" collide with
// reserved names case-insensitively, and a date is three fields, not one.
export function applyMapping(highlight, mapping) {
  const nameOf = (field) => {
    const name = mapping?.[field]?.name;
    if (!name) return null;
    return /^(id|url)$/i.test(name) ? `userDefined:${name}` : name;
  };

  const props = {};
  const simple = {
    text: highlight.text,
    url: highlight.url,
    title: highlight.title,
    author: highlight.author,
    site: highlight.site,
    note: highlight.note
  };
  for (const [field, value] of Object.entries(simple)) {
    const name = nameOf(field);
    if (!name || !value) continue;
    props[name] = String(value).slice(0, TEXT_LIMIT);
  }

  const dateName = nameOf("created");
  if (dateName && highlight.created) {
    props[`date:${dateName}:start`] = day(highlight.created);
    props[`date:${dateName}:is_datetime`] = 0;
  }
  return props;
}

// ponytail: global, because a schema can arrive as a single line. A non-global
// regex returns only the first match per call, which silently truncates the
// schema to one column and writes a partial row rather than failing.
const COLUMN = /(?:^|[(,])\s*"([^"]+)"\s+(TITLE|RICH_TEXT|DATE|URL|EMAIL|PHONE_NUMBER|STATUS|FILES|PEOPLE|CHECKBOX|NUMBER|SELECT|MULTI_SELECT|UNIQUE_ID|CREATED_TIME|LAST_EDITED_TIME|FORMULA|RELATION|ROLLUP)\b/g;

// notion-fetch describes a database's columns as JSON inside <data-source-state>,
// with lowercase types and select options. notion-create-database echoes the
// CREATE TABLE it was given instead, on one line or on several. Both read into
// the same { name, TYPE } shape.
export function parseProperties(raw) {
  const text = unwrapPayload(raw);

  // ponytail: the first data source only - the same one parseDataSourceId
  // picks. A multi-source database needs a source picker before it needs more.
  const state = /<data-source-state>\s*([\s\S]*?)\s*<\/data-source-state>/.exec(text);
  if (state) {
    try {
      return Object.values(JSON.parse(state[1]).schema || {}).map((p) => ({
        name: p.name,
        // Notion's own word for a rich-text column is `text`; the typed CREATE
        // TABLE below says RICH_TEXT, and every rule here is written in that.
        type: p.type === "text" ? "RICH_TEXT" : String(p.type).toUpperCase(),
        ...(Array.isArray(p.options) && {
          options: p.options.filter((o) => o?.name).map((o) => ({ name: o.name, color: o.color || "default" }))
        })
      }));
    } catch { /* not JSON after all; fall through to the CREATE TABLE form */ }
  }

  const out = [];
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(COLUMN)) {
      if (!out.some((p) => p.name === m[1])) out.push({ name: m[1], type: m[2] });
    }
  }
  return out;
}

// Highlights can go into a database or under an ordinary page, so a fetch has
// to say which one it got. Read it from metadata, not from whether
// a collection:// id turns up: a page holding an inline database carries one
// too, and would be taken for a database.
export function parseFetchKind(raw) {
  try {
    const type = JSON.parse(raw)?.metadata?.type;
    if (type === "page" || type === "database") return type;
  } catch { /* markup with no JSON envelope; fall through to the tag */ }
  const m = /<(page|database)\b/.exec(unwrapPayload(raw));
  return m ? m[1] : null;
}

// ---------- images in a clip's Markdown ----------

// Notion's Markdown parser takes an image only as a block of its own - at the
// top level or inside a quote, with a blank line either side. An image in a link,
// beside text, in a list item, a heading or a table cell, or on the line
// after another, is refused, and it refuses the WHOLE page: "Inline image
// Markdown is not supported in rich text". Real pages are full of them
// (Wikipedia's thumbnails and infobox, a gallery of linked pictures, a logo in a
// heading), so a clip's Markdown is rewritten until every image stands alone.
// A link destination may hold escaped characters: turndown writes the parentheses
// of Taxonomy_(biology) as \( and \), which a bare [^)] would stop at.
const ALT = String.raw`(?:\\.|[^\]\\]){0,1000}`;
const DEST = String.raw`(?:\\.|[^)\s\\])`;
const TITLE = String.raw`(?:\s+"(?:\\.|[^"\\]){0,500}")?`;
// The quantifiers are bounded - 2000 is Notion's own limit on an address - so a
// page full of unclosed "![" cannot make the search quadratic in the page.
const IMG_SRC = String.raw`!\[${ALT}\]\(\s*${DEST}{1,2000}${TITLE}\s*\)`;
const IMAGE = new RegExp(String.raw`(?<!\\)!\[(${ALT})\]\(\s*(${DEST}{1,2000})(?:\s+"((?:\\.|[^"\\]){0,500})")?\s*\)`, "g");
const LINK_WITH_IMAGE = new RegExp(String.raw`\[((?:${IMG_SRC}|\\.|[^\[\]\\]){0,5000})\]\(\s*(${DEST}{0,2000})${TITLE}\s*\)`, "g");

export function notionImages(markdown) {
  const out = [];
  let fence = "";
  let owed = null; // the blank line owed after an image, once the next line shows up
  const isBlank = (l) => /^[\s>]*$/.test(l);

  for (const line of String(markdown ?? "").split("\n")) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f && (!fence || f[1][0] === fence)) fence = fence ? "" : f[1][0];
    if (owed !== null) { if (!isBlank(line)) out.push(owed); owed = null; }
    if (f || fence || !line.includes("![")) { out.push(line); continue; }

    // Inline code is text: an image written inside backticks is not one.
    const codes = [];
    const masked = line.replace(/(`+)[^`]*?\1/g, (m) => { codes.push(m); return `\u0000${codes.length - 1}\u0000`; });
    const unmask = (t) => t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[i]);
    if (!masked.includes("![")) { out.push(line); continue; }

    // A table row cannot hold an image: it becomes a link to it.
    if (/^\s*\|/.test(masked)) {
      out.push(unmask(masked
        .replace(LINK_WITH_IMAGE, (m, text, href) => {
          if (!text.includes("![")) return m;
          const label = text.replace(IMAGE, (_, alt) => alt).replace(/\s+/g, " ").trim() || "image";
          return `[${label}](${href})`;
        })
        .replace(IMAGE, (_, alt, src) => `[${alt.trim() || "image"}](${src})`)));
      continue;
    }

    // A link around a picture cannot be kept: Notion's image block carries none.
    const [, quote = "", lead = "", rest] = /^(\s*(?:>\s?)*)((?:[-*+]|\d+[.)])\s+|#{1,6}\s+)?([\s\S]*)$/.exec(masked);
    const plain = rest.replace(LINK_WITH_IMAGE, (m, text) => (text.includes("![") ? text : m));

    const pieces = [];
    let last = 0;
    const text = (t) => { t = t.trim(); if (t) pieces.push({ text: unmask(t) }); };
    for (const m of plain.matchAll(IMAGE)) {
      text(plain.slice(last, m.index));
      pieces.push({ image: unmask(`![${m[1]}](${m[2]}${m[3] ? ` "${m[3]}"` : ""})`) });
      last = m.index + m[0].length;
    }
    text(plain.slice(last));

    // A heading keeps its words and sends the pictures after it.
    if (/^#/.test(lead)) pieces.sort((a, b) => !!a.image - !!b.image);

    const sep = quote.trimEnd();
    if (out.length && !isBlank(out.at(-1))) out.push(sep);
    pieces.forEach((piece, i) => {
      if (i) out.push(sep);
      out.push(quote + (piece.text !== undefined && i === 0 ? lead : "") + (piece.text ?? piece.image));
    });
    owed = sep;
  }
  return out.join("\n");
}

// ---------- tag-like text ----------

// Notion reads <tag> in running text as markup, and refuses the whole page for a
// tag it cannot use there ("<page> is a block tag and cannot be used inline") -
// so a page that mentions <div> or <page> outside code, in a title or in a
// quoted passage, could not be clipped at all. Notion's own rule is to escape a
// literal tag as \<tag>. Code, fenced or inline, is already literal.
export function escapeTags(markdown) {
  let fence = "";
  return String(markdown ?? "").split("\n").map((line) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f && (!fence || f[1][0] === fence)) { fence = fence ? "" : f[1][0]; return line; }
    if (fence || !line.includes("<")) return line;
    const codes = [];
    return line
      .replace(/(`+)[^`]*?\1/g, (m) => { codes.push(m); return `\u0000${codes.length - 1}\u0000`; })
      .replace(/(?<!\\)<(?=[A-Za-z\/!?])/g, "\\<")
      .replace(/\u0000(\d+)\u0000/g, (_, i) => codes[i]);
  }).join("\n");
}

// Text of the page's own - a title, a byline, a passage you selected - which is
// words, not Markdown: nothing in it may be read as a tag or as an image.
export const plainText = (text) => escapeTags(text).replace(/(?<!\\)!\[/g, "!\\[");

// A clipped image is an image block. Once Notion has stored a copy (`stored`, set
// only while sending, never saved) the block points at that file; otherwise it
// links the original address, which Notion's markup writes as ![](address).
export const imageBlock = (h) =>
  h.stored || (h.image ? `![](${String(h.image).replace(/\(/g, "%28").replace(/\)/g, "%29")})` : "");

// Notion names the file it stores and rejects a name whose extension is not an
// image type it knows, so the name comes from the address: the end of its path,
// or Twitter-style ?format=jpg when the path has no extension. Empty when the
// address does not say - an image whose type cannot be told stays a link, since
// guessing a type risks a file stored as the wrong kind.
const STORED_IMAGE = /\.(png|jpe?g|gif|webp|svg|heic|tiff?)$/i;
export function imageFilename(address) {
  try {
    const u = new URL(address);
    const last = decodeURIComponent(u.pathname.split("/").pop() || "").replace(/[^\w.-]+/g, "-").replace(/^[-.]+|-+$/g, "");
    const clip = (name) => (name.length > 100 ? name.slice(name.length - 100) : name);
    if (STORED_IMAGE.test(last)) return clip(last);
    const format = u.searchParams.get("format") || "";
    return /^(png|jpe?g|gif|webp)$/i.test(format) && last ? clip(`${last}.${format.toLowerCase()}`) : "";
  } catch { return ""; }
}

// notion-create-attachment answers with the file it stored; the page then points
// at it as file-upload://<id>. Anything else means the copy was not made.
export function storedImage(raw) {
  try {
    const { status, markdown_source: source } = JSON.parse(raw);
    return status === "uploaded" && /^file-upload:\/\/[0-9a-f-]{36}$/i.test(source) ? `<image source="${source}" />` : "";
  } catch { return ""; }
}

// A highlight is a page of its own, the way a clip is: the passage, shortened to
// a line, is the title, and the page holds the whole quote and where it came from.
// An image's page holds the image instead of a quote; its text is only a label.
export function highlightPage(h) {
  const text = String(h.text ?? "");
  const flat = text.replace(/\s+/g, " ").trim();
  const title = flat.length > 80 ? flat.slice(0, 79).trimEnd() + "…" : flat;

  // Notion's markup reads a bare < as the start of a tag, and a ![ as an image.
  const quote = h.image ? imageBlock(h) : quoteLines((h.truncated ? text + "…" : text).replace(/</g, "\\<").replace(/!\[/g, "!\\["));
  const label = String(h.title || h.site || h.canonical || h.url || "").replace(/[[\]]/g, "\\$&");
  const href = String(h.url || "").replace(/\(/g, "%28").replace(/\)/g, "%29");
  const link = href ? `[${label || href}](${href})` : label;
  const source = escapeTags([link, h.site, h.author, h.created && day(h.created)].filter(Boolean).join(" · "));

  return { title: title || (h.image ? "Image" : "Highlight"), content: [quote, source && `— ${source}`].filter(Boolean).join("\n\n") };
}

export function parseDataSourceId(raw) {
  const m = /collection:\/\/([0-9a-f-]{36})/i.exec(unwrapPayload(raw));
  return m ? normalizeId(m[1]) : null;
}

// Ordered, and each field takes the first unused property that fits it, so the
// title column cannot be stolen by the Source field. `guess` is true only where
// the field's own rule is a property TYPE - there is exactly one title column
// and the spec says "any url-typed property". For the name-based fields, taking
// the first rich_text column would quietly write the article title into
// whichever column happened to come first.
const FIELD_RULES = [
  ["text",    (p) => p.type === "TITLE",     /highlight|quote|passage|text/i,       true],
  ["url",     (p) => p.type === "URL",       /url|link/i,                         true],
  ["created", (p) => p.type === "DATE",      /highlight|saved|created|date/i,      true],
  ["title",   (p) => p.type === "RICH_TEXT", /source|article|book|page|title/i,    false],
  ["author",  (p) => p.type === "RICH_TEXT", /author|byline|writer|creator/i,      false],
  ["site",    (p) => p.type === "RICH_TEXT", /site|publication|domain|publisher/i, false],
  ["note",    (p) => p.type === "RICH_TEXT", /note|comment|thought/i,              false]
];

// A clip fills different fields from the same columns, so it brings its own rules.
export function matchProperties(properties, rules = FIELD_RULES) {
  const mapping = {};
  const taken = new Set();
  for (const [field, byType, byName, guess] of rules) {
    const pool = properties.filter((p) => !taken.has(p.name) && byType(p));
    const pick = pool.find((p) => byName.test(p.name)) || (guess ? pool[0] : null);
    if (!pick) continue;
    taken.add(pick.name);
    mapping[field] = { name: pick.name, type: pick.type };
  }
  return mapping;
}

export async function readHighlights() {
  const { highlights } = await browser.storage.local.get(HIGHLIGHTS_KEY);
  return Array.isArray(highlights) ? highlights : [];
}

export async function writeHighlights(list) {
  await browser.storage.local.set({ [HIGHLIGHTS_KEY]: list });
  return list;
}

// The flush's whole storage story, kept here so it can be tested without a
// network: read, send, then stamp - against a FRESH read, because a capture
// that lands mid-request must not be erased by the stale copy we started with.
// A highlight carries the destination it was clipped to (`target`), so a batch is
// always one destination's, and `createPages(batch, target)` is told which. One
// destination failing leaves its highlights queued and does not hold the others
// back; the first failure is thrown once the rest have been tried.
// ponytail: at-least-once. A worker killed after Notion commits but before the
// stamp re-sends that batch on the next send; the window is about a second and
// the failure mode is a visible duplicate row.
export async function flushPending(createPages, { chunkSize = 50 } = {}) {
  const todo = pending(await readHighlights());
  if (!todo.length) return 0;

  const byTarget = new Map();
  for (const h of todo) {
    const id = h.target?.id || "";
    if (!byTarget.has(id)) byTarget.set(id, []);
    byTarget.get(id).push(h);
  }

  let sent = 0;
  let failure = null;
  for (const group of byTarget.values()) {
    try {
      for (let i = 0; i < group.length; i += chunkSize) {
        const batch = group.slice(i, i + chunkSize);
        await createPages(batch, group[0].target);

        const stamped = Date.now();
        const done = new Set(batch.map((h) => h.key));
        const fresh = await readHighlights();
        await writeHighlights(prune(fresh.map((h) => (done.has(h.key) ? { ...h, synced: stamped } : h))));
        sent += batch.length;
      }
    } catch (e) { failure ??= e; }
  }
  if (failure) throw failure;
  return sent;
}

// ---------- the right-click menu ----------

// Where a right-click can send a highlight or an image: what Settings set for
// highlights (id "", which the flush resolves on its own), the page or database
// picked in the popup, and the databases the popup found inside that page. A
// browser builds a menu before it is opened, so this is worked out whenever
// the choice changes, not at the click.
const MENU_CAP = 12;
export function menuTargets(stored = {}) {
  const out = [];
  const own = stored.destinations?.highlights;
  if (own?.pageId || own?.dataSourceId) {
    out.push({ id: "", type: own.kind ?? "database", title: own.name || "", settings: true });
  }

  const id = normalizeId(stored.parent);
  if (id) {
    out.push({ id, type: stored.parentType || "", title: stored.parentTitle || "" });
    // Children found for another page are not this page's.
    const found = stored.parentChildren?.id === id ? stored.parentChildren.items : [];
    for (const k of Array.isArray(found) ? found : []) {
      if (k?.id && k.id !== id && !out.some((t) => t.id === k.id)) out.push({ id: k.id, type: "database", title: k.title || "" });
    }
  }
  return out.slice(0, MENU_CAP);
}

// A menu title: `&` marks an access key and `%s` stands for the selection, so
// both are doubled to be read literally.
export function menuLabel({ title, type, settings }) {
  const name = String(title || "").trim() || "Untitled";
  const short = name.length > 40 ? name.slice(0, 39).trimEnd() + "…" : name;
  const kind = settings ? "Highlights" : type === "page" ? "Page" : /^(database|data_source)$/.test(type) ? "Database" : "";
  return (kind ? `${kind}: ${short}` : short).replace(/[&%]/g, "$&$&");
}

// Menu item ids carry what the click should do: "hl:<destination>" or
// "img:<destination>", with nothing after the colon for the default.
export const menuItemId = (kind, id = "") => `${kind}:${id}`;
export function parseMenuItemId(raw) {
  const m = /^(hl|img):(.*)$/.exec(String(raw ?? ""));
  return m ? { kind: m[1], id: m[2] } : null;
}
