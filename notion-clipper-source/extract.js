// Runs inside the page. scripting.executeScript serializes this function's
// source, so it must not reference anything outside itself. Readability and
// turndown are injected as files first and exist as globals in the same world.
export function extractPage() {
  const meta = (key) =>
    document.querySelector(`meta[property="${key}"]`)?.content?.trim() ||
    document.querySelector(`meta[name="${key}"]`)?.content?.trim() ||
    "";

  // Pages declare what they are in JSON-LD. That, not a text heuristic, is how
  // a video page avoids the article walker.
  const linked = [];
  for (const tag of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(tag.textContent);
      linked.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      for (const node of parsed?.["@graph"] || []) linked.push(node);
    } catch { /* malformed JSON-LD is everywhere; ignore it */ }
  }
  const typeOf = (node) => [].concat(node?.["@type"] || []).join(" ");
  const find = (re) => linked.find((node) => re.test(typeOf(node))) || null;

  // YouTube and others put video facts in microdata, not JSON-LD.
  const micro = (prop) => {
    const el = document.querySelector(`[itemprop="${prop}"]`);
    // A value that is itself a thing - YouTube's author is a Person - keeps its
    // text in a nested name, and the wrapper has neither content nor text.
    const named = el?.hasAttribute?.("itemscope") ? el.querySelector('[itemprop="name"]') : null;
    const source = named || el;
    return (source?.getAttribute("content") || source?.textContent || "").trim();
  };
  const hasVideoMicrodata = Boolean(document.querySelector('[itemtype*="VideoObject" i]'));

  const video = find(/VideoObject/i);
  const article = find(/Article|BlogPosting|NewsArticle/i);
  const ogType = meta("og:type");

  const kind =
    video || hasVideoMicrodata || ogType.startsWith("video") ? "video" :
    article || ogType === "article" || document.querySelector("article") ? "article" :
    "link";

  const nameOf = (value) =>
    Array.isArray(value) ? value.map(nameOf).filter(Boolean).join(", ")
    : typeof value === "string" ? value.trim()
    : typeof value?.name === "string" ? value.name.trim()
    : "";

  // Notion takes a cover or an icon only as an external http(s) address up to
  // 2000 characters, so a relative path is resolved and anything else - data:
  // placeholders or oversized signed URLs - dropped.
  const absolute = (src) => {
    if (!src) return "";
    try {
      const u = new URL(src, location.href);
      return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : "";
    } catch { return ""; }
  };

  const mdHref = (href) => href.replace(/\(/g, "%28").replace(/\)/g, "%29");

  const page = {
    url: location.href,
    title: (meta("og:title") || micro("name") || document.title || document.querySelector("h1")?.textContent?.replace(/\s+/g, " ") || "").trim(),
    description: (meta("og:description") || micro("description") || meta("description") || "").trim().slice(0, 1200),
    siteName: meta("og:site_name"),
    author: nameOf(video?.author ?? article?.author) || micro("channelName") || micro("author") || meta("author"),
    published: String(video?.uploadDate || article?.datePublished || micro("uploadDate") || meta("article:published_time") || "").slice(0, 10),
    duration: (typeof video?.duration === "string" ? video.duration : "") || micro("duration"),
    selection: (getSelection()?.toString().trim() || "").slice(0, 10000),
    image: absolute(meta("og:image") || meta("twitter:image")),
    icon: absolute(document.querySelector('link[rel="apple-touch-icon"], link[rel~="icon"]')?.getAttribute("href")),
    kind,
    body: "",
    truncated: false
  };

  // A bare image - the browser's own page for a .png or .gif - has no markup to
  // read: the clip is the image.
  if (/^image\//i.test(document.contentType || "")) {
    const src = absolute(location.href);
    if (src) page.body = `![](${mdHref(src)})`;
    return page;
  }

  // A highlighted passage is an explicit "just this", and a video page is
  // chrome, comments and recommendations. Neither is worth walking.
  if (kind === "video" || page.selection) return page;

  // Prose length ignoring link text, so a page that is mostly links reads as
  // short however many words its anchors hold.
  const proseLength = (markdown) =>
    markdown.replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/\s+/g, " ").trim().length;

  // An index page - a list of orders, posts, results - has no prose for
  // Readability to find. Its links are the content.
  const collectLinks = () => {
    const root = document.querySelector("main, [role='main'], #main-content, #main, article") || document.body;
    if (!root) return "";
    const scope = root.cloneNode(true);
    for (const junk of scope.querySelectorAll(
      "nav, header, footer, aside, script, style, noscript, form, [role='navigation'], [role='banner'], [role='contentinfo'], [role='complementary'], [aria-hidden='true']"
    )) junk.remove();

    const seen = new Set();
    const rows = [];
    for (const anchor of scope.querySelectorAll("a[href]")) {
      const href = anchor.href;
      const text = anchor.textContent.replace(/\s+/g, " ").trim();
      if (typeof href !== "string" || !/^https?:/.test(href) || href === location.href) continue;
      if (text.length < 3 || text.length > 140 || seen.has(href)) continue;
      seen.add(href);
      rows.push(`- [${text.replace(/[[\]]/g, "\\$&")}](${mdHref(href)})`);
      if (rows.length === 150) break;
    }
    return rows.join("\n");
  };

  try {
    const parsed = new Readability(document.cloneNode(true), { charThreshold: 200 }).parse();
    if (parsed?.content) {
      const service = new TurndownService({
        headingStyle: "atx",
        codeBlockStyle: "fenced",
        bulletListMarker: "-",
        hr: "---"
      });

      // Tables, strikethrough and task lists are GitHub extensions. Core
      // turndown has none of them, so a <table> arrives as a run of
      // unreadable text.
      turndownPluginGfm.gfm(service);

      // Tables are built from the DOM, not from what turndown made of their
      // cells. turndown-plugin-gfm converts a table only when its first row is a
      // heading row - and a <tbody> that follows a <caption> is not "first" to
      // it, so nearly every Wikipedia table was kept as raw HTML, attributes
      // and all, which Notion's markup parser can reject. It also crashes on an
      // empty <table>, and a cell holding a paragraph or a list split its row
      // across lines. A table that is data becomes a pipe table - the first row
      // its header, the caption a line above - and one used for layout (tables
      // nested inside, or a single column) becomes the paragraphs it holds.
      service.addRule("safeTable", {
        filter: "table",
        replacement: (_content, node) => {
          // A clip holds 60,000 characters, which 600 rows already fill: reading a
          // table of a hundred thousand cells to throw most of it away would only
          // stall the page.
          const rows = Array.from(node.rows || []).slice(0, 600);
          if (!rows.length) return "";

          const cells = (tr) => Array.from(tr.cells || []);
          const columns = rows.reduce((most, tr) => Math.max(most, cells(tr).reduce((n, c) => n + Math.min(Math.max(parseInt(c.getAttribute("colspan"), 10) || 1, 1), 50), 0)), 0);

          if (columns < 2 || node.querySelector("table")) {
            const blocks = rows.flatMap((tr) => cells(tr).map((c) => service.turndown(c).trim())).filter(Boolean);
            return blocks.length ? "\n\n" + blocks.join("\n\n") + "\n\n" : "";
          }

          const text = (c) => service.turndown(c).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
          const grid = rows.map((tr) => cells(tr).flatMap((c) => {
            const span = Math.min(Math.max(parseInt(c.getAttribute("colspan"), 10) || 1, 1), 50);
            return [text(c), ...Array(span - 1).fill("")];
          }));
          if (!grid.some((r) => r.some(Boolean))) return "";

          const line = (r) => "| " + Array.from({ length: columns }, (_, i) => r[i] || "").join(" | ") + " |";
          const caption = node.caption ? service.turndown(node.caption).replace(/\s+/g, " ").trim() : "";
          const table = [line(grid[0]), line(Array(columns).fill("---")), ...grid.slice(1).map(line)].join("\n");
          return "\n\n" + [caption, table].filter(Boolean).join("\n\n") + "\n\n";
        }
      });

      // Most sites park the real image in a data-* attribute and serve a
      // placeholder in src, which the built-in rule reads blindly - so a lazy
      // image arrives broken or not at all. Added after gfm so it wins.
      service.addRule("lazyImage", {
        filter: "img",
        replacement: (content, node) => {
          const at = (name) => (node.getAttribute(name) || "").trim();
          // "url-a 1x, url-b 2x" - the last candidate is the largest.
          const widest = (set) => set.split(",").pop().trim().split(/\s+/)[0];
          const src = at("data-src") || at("data-original") || at("data-lazy-src")
            || widest(at("srcset")) || widest(at("data-srcset")) || at("src");

          // A data: URI is a placeholder or a tracking pixel, and Notion
          // cannot render one.
          if (!src || src.startsWith("data:")) return "";

          // Only an address Notion can load: a src that parses but is not http(s)
          // ("n:default" does), or is longer than it takes, is not worth the page.
          const url = absolute(src);
          if (!url) return "";

          // Alt text becomes Notion's caption and the title is dropped by it, so
          // neither is worth more than a sentence or two - cut before escaping, and
          // never between the halves of a surrogate pair.
          const brief = (text, n) => { const t = text.slice(0, n); return /[\uD800-\uDBFF]$/.test(t) ? t.slice(0, -1) : t; };
          const alt = brief(at("alt"), 500).replace(/([\[\]])/g, "\\$1");
          const title = brief(at("title"), 200).replace(/\s+/g, " ").replace(/"/g, '\\"');
          return `![${alt}](${mdHref(url)}${title ? ` "${title}"` : ""})`;
        }
      });

      const markdown = service.turndown(parsed.content);

      const LIMIT = 60000;
      page.truncated = markdown.length > LIMIT;
      let body = page.truncated ? markdown.slice(0, LIMIT) : markdown;
      if (page.truncated) {
        // Stop at the end of a line when there is one close by, so a link, an
        // image or a table row is not cut in half.
        const cut = body.lastIndexOf("\n");
        if (cut > LIMIT - 2000) body = body.slice(0, cut);
        // Avoid leaving a trailing high surrogate or an unclosed code fence.
        if (/[\uD800-\uDBFF]$/.test(body)) body = body.slice(0, -1);
        if (((body.match(/^```/gm) || []).length % 2) === 1) body += "\n```";
      }
      page.body = body;
      page.author ||= (parsed.byline || "").trim();
      page.siteName ||= parsed.siteName || "";
    }
  } catch { /* unreadable page: the metadata above still stands */ }

  if (proseLength(page.body) < 600) {
    try {
      const links = collectLinks();
      if (links) {
        page.kind = "index";
        page.body = links;
        page.truncated = false;
      }
    } catch { /* metadata above still stands */ }
  }

  return page;
}

// Also runs inside the page, so it too references nothing outside itself.
// Notion takes a cover or an icon address without loading it: one that is dead,
// refused, not an image or only a pixel is saved as a blank banner or a blank
// icon slot, never as an error. So the page is asked to load each address and
// only one that decodes at a usable size is kept. No Referer is sent, so a
// hotlink check that trusts this site's own pages does not wave it through.
// ponytail: this is the browser's view of the image. Notion fetches it from its
// own servers, so one that only they are refused still slips through, and a page
// whose CSP forbids the image just loses its cover.
export function probeImages({ image = "", icon = "", wait = 4000 } = {}) {
  // A vector scales to whatever it is shown at, so its declared size says nothing.
  const check = (src, min) => new Promise((resolve) => {
    if (!src) return resolve("");
    const vector = /\.svg(?:$|[?#])/i.test(src);
    const img = new Image();
    const finish = (ok) => {
      clearTimeout(timer);
      img.onload = img.onerror = null;
      resolve(ok ? src : "");
    };
    const timer = setTimeout(() => finish(false), wait);
    img.referrerPolicy = "no-referrer";
    img.onload = () => finish(vector || Math.min(img.naturalWidth, img.naturalHeight) >= min);
    img.onerror = () => finish(false);
    img.src = src;
  });
  return Promise.all([check(image, 100), check(icon, 16)])
    .then(([cover, symbol]) => ({ image: cover, icon: symbol }));
}
