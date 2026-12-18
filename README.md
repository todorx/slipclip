<p align="center">
  <img src="slipclip-logo.png" width="180" alt="SlipClip logo" />
</p>

<h1 align="center">SlipClip for Notion</h1>

<p align="center">
  Clip the article, not the furniture. A free, open-source Firefox and Chrome extension that extracts the readable part of a page and files it into Notion as Markdown.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT" /></a>
  <a href="https://www.mozilla.org/firefox/"><img src="https://img.shields.io/badge/Firefox-140%2B-orange?logo=firefox" alt="Firefox 140+" /></a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/slipclip-for-notion/"><img src="https://img.shields.io/amo/v/slipclip-for-notion?label=Firefox%20Add-on" alt="Firefox Add-on" /></a>
  <a href="https://github.com/todorx/slipclip/actions/workflows/test.yml"><img src="https://github.com/todorx/slipclip/actions/workflows/test.yml/badge.svg" alt="Test extension" /></a>
  <a href="https://slipclip.todorx.dev"><img src="https://img.shields.io/badge/site-slipclip.todorx.dev-blue" alt="Site" /></a>
</p>

<p align="center">
  <a href="https://slipclip.todorx.dev">Website</a> ·
  <a href="https://addons.mozilla.org/en-US/firefox/addon/slipclip-for-notion/">Install on Firefox</a> ·
  <a href="notion-clipper-source/">Source</a> ·
  <a href="notion-clipper-site/privacy.html">Privacy</a> ·
  <a href="#quick-start">Quick start</a>
</p>

## Features

- One-click clip: URL + title + selection or full readable article as Markdown.
- Smart extraction: articles, YouTube/video pages, index/listing pages, or plain links — picked from JSON-LD / `og:type`.
- Sign in with Notion, nothing to paste — OAuth 2.1 + PKCE via Notion's hosted MCP server, no backend or secret.
- Every clip is a new page inside the page you pick, or a new row in a database; inline databases discovered automatically.
- Database rows come filled in: URL, tags, and author / site / published date / note when the database has columns named for them. Pages get the site's preview image as cover and its icon, when the page can load them.
- Notes, pinned destinations, an "Already clipped" warning with a link to the earlier page, and an **Open in Notion** link after every clip.
- Quick clip: `Alt+Shift+C` or **Clip page to Notion** in the context menu clips straight to the last destination.
- Highlights: select text, right-click, **Clip highlight to Notion** (or `Alt+Shift+H`) — it goes straight into Notion as a new page. The right-click menu lets you pick where: the page chosen in the popup, or a database inside it. Right-click an image for **Clip image to Notion**, with the same choice — Notion stores a copy of the image, so it stays if the site drops it.
- No build step, no dependencies. Just load `manifest.json`.

## Quick start

1. Firefox: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → pick `notion-clipper-source/manifest.json`. Chrome: `chrome://extensions` → Developer mode → Load unpacked → pick `notion-clipper-source/`.
2. Click the add-on → **Connect Notion** → choose which pages to share.
3. Pick a destination → Clip.

## Usage

A clip is always a new page inside the destination you pick — it lands after what is already on that page — or, if the destination is a database, a new row. There is no append mode. Title and note sit behind **Add a title or note**; tags appear when the database has a tags column.

The dropdown loads recent pages on open (`notion-list-recent-pages`); typing searches the workspace (`notion-search`). Selecting a page also lists inline databases inside it, indented with `↳`. Both only ever see pages shared during consent. Pasting a link still works for anything the list misses.

A database destination is read once when you pick it, so the popup can offer its tags as chips (type new ones comma-separated; they are added to the database's tag column for you) and the clip can fill the matching columns. ★ pins the current destination to the top of the list.

**Quick clip** (`Alt+Shift+C`, or **Clip page to Notion** in the context menu) skips the popup and clips to the destination you last picked in it — no note, tags or custom title. The badge shows `…`, then `✓` or `!`; a failure is explained the next time you open the popup. With no destination yet, it opens the popup instead.

**Highlights** are for the passage, not the page. Select text and right-click → **Clip highlight to Notion** (the item only appears when text is selected), or press `Alt+Shift+H`. It is sent to Notion straight away; the badge shows `…`, then `✓` or `!`. Every highlight is a new page, the way a clip is: inside the page you picked in the popup, or a row if that is a database. When that page holds databases, the right-click item opens a menu listing the page and each database, so one right-click chooses where this highlight goes (the popup lists a page's databases when it opens, so open it once after picking a page). The same menu is on an image — **Clip image to Notion** — and the image becomes a page, or a row, holding it; Notion is asked to download a copy of the image and keep it as a file, so it stays even if the site later takes it down; an image Notion cannot fetch (blocked, behind a login, a redirect, over its size limit, or an address that does not say its type) is linked instead and can show blank if the site drops it. To send highlights somewhere else, use **Send highlights elsewhere**, the link at the bottom of the popup (or let it create a database for you). With no destination picked yet, the right-click opens the popup, and the highlight goes out the moment you pick one. If a send fails, the highlight waits, the badge keeps its count, and the popup retries when you open it. The same passage saved twice, or from two URLs of one article, is one highlight. Context menu and shortcut are desktop-only; Firefox for Android has neither API.


A text selection outranks everything: highlight something and the clip is that quote alone. Article bodies cap at 60,000 characters and are marked when truncated.

## How it works

- Auth talks to Notion's hosted MCP server (`https://mcp.notion.com`) with dynamic client registration (RFC 7591, `token_endpoint_auth_method: "none"`) — designed for public clients. Each install registers as its own OAuth client. Notion's REST OAuth is intentionally avoided: it needs a `client_secret` a public extension cannot hold.
- Sign-in runs in the background page (`auth.js`), not the popup — Firefox destroys popups when focus moves to the auth window, killing the exchange mid-flight.
- Pages are created with the `notion-create-pages` MCP tool (Markdown in, no block JSON).
- Extraction is [@mozilla/readability](https://github.com/mozilla/readability) 0.6.0 + [turndown](https://github.com/mixmark-io/turndown) 7.2.0 + [turndown-plugin-gfm](https://github.com/mixmark-io/turndown-plugin-gfm) 1.0.2, vendored unmodified in `vendor/`. A page counts as an index when Readability finds under 600 characters of prose (link text excluded).

See [notion-clipper-source/README.md](notion-clipper-source/README.md) for the full technical notes.

## Repo layout

- **[notion-clipper-source/](notion-clipper-source/)** — the extension. No build step; load `manifest.json` directly.
- **[notion-clipper-site/](notion-clipper-site/)** — landing page + privacy policy, served at [slipclip.todorx.dev](https://slipclip.todorx.dev).

## Testing

```bash
cd notion-clipper-source && node test.mjs
```

Bare Node 18+, no dependencies. `.github/workflows/test.yml` runs it on every push touching the extension.

## Packaging

The extension is the zip of `notion-clipper-source/`, with `manifest.json` at the archive root:

```bash
npx -y web-ext build --source-dir notion-clipper-source --artifacts-dir dist --overwrite-dest
```

Firefox only installs signed packages, and Mozilla does the signing: upload `dist/*.zip` on the add-on's *Upload New Version* page on addons.mozilla.org (a listed version is signed once it is approved), or sign with [AMO API credentials](https://addons.mozilla.org/developers/addon/api/key/):

```bash
npx -y web-ext sign --source-dir notion-clipper-source --channel unlisted --api-key "$AMO_JWT_ISSUER" --api-secret "$AMO_JWT_SECRET"
```

`--channel unlisted` returns a self-distributable `.xpi`; `--channel listed` submits for review. Users install from the listing: the site's **Add to Firefox** button points at it and **Chrome & source** at this repository, so there is no GitHub release to publish.

Firefox 140 is the floor (MV3 service workers); Chrome 120+ for DNR modifyHeaders. (`strict_min_version`): host permissions grant-at-install needs 127+, `data_collection_permissions` needs 140. Firefox for Android reads that key only from 142, which is why the manifest's `gecko_android` block sets 142 as the Android floor; the Android listing on AMO stays on.

## Site deploy

`.github/workflows/deploy.yml` publishes `notion-clipper-site/` to GitHub Pages on pushes to `main` touching it (or by hand from Actions). One-time setup:

1. **Settings → Pages → Source: GitHub Actions** (not branch deploy).
2. **Settings → Pages → Custom domain: `slipclip.todorx.dev`**, Enforce HTTPS once issued.

DNS on `todorx.dev`: `CNAME slipclip → todorx.github.io`. `notion-clipper-site/CNAME` pins the hostname so redeploys keep it. `og.png` is rendered from `og.svg` (scrapers don't read SVG):

```bash
cd notion-clipper-site && npx -y @resvg/resvg-js-cli og.svg og.png --font-serif-family Georgia
```

## Privacy

Tokens live in `storage.local` (~8h access, ~180d refresh, rotated on use). The manifest declares `data_collection_permissions` (`websiteContent`, `searchTerms`) — shown on the AMO install prompt. Full policy: [privacy.html](notion-clipper-site/privacy.html).

## Third-party code

`vendor/` holds unmodified release builds; licenses in [THIRD-PARTY-NOTICES.md](notion-clipper-source/THIRD-PARTY-NOTICES.md) (ships inside the extension). SlipClip's own code is MIT — see [LICENSE](LICENSE).

## License

SlipClip is free and open source under the MIT license — see [LICENSE](LICENSE). The code is all in this repository: read it, fork it, send a pull request. There is no server, so nothing runs that is not here.

Not affiliated with Notion Labs, Inc.
