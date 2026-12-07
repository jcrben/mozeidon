# Tabs images and gated screenshot notes

## `tabs images`

```bash
mozeidon tabs images <window:tab> [--out-dir DIR] [--list-only] [--min-size N] [--arm] [--allow-refetch]
```

Collects image URLs from a tab without activating it, then writes files plus `manifest.json` (`url`, `alt`, `size`, `sha256`, `file`, `path_used`, `refetched`). Per-image failures are recorded on that manifest row; the command does not silently skip or silently re-fetch.

Sources, in document order, deduped by canonical URL:

- `<img>` `currentSrc` and the largest `srcset` candidate
- `<picture><source>` `srcset` candidates
- `og:image` / `twitter:image` / `twitter:image:src` meta
- CSS `background-image` on elements that are currently visible

For `pbs.twimg.com/media/...` URLs the collector sets `name=orig` (verified by `image-utils.test.ts`; other `pbs.twimg.com` paths are left unchanged).

### No second download (default)

A re-fetch is an extra request the site can see. Bytes come from the page's own download, in this order, recorded as `path_used`:

1. **`stream-filter`** — Firefox `webRequest.filterResponseData` (StreamFilter) on `image` and `imageset` responses for that tab. Arm with `tabs images <ref> --arm`, then `tabs load <ref> --reload --wait`. Bytes are passed through unchanged and copied. Zero extra requests.
2. **`canvas-reencoded`** — draw a complete same-origin (or CORS-approved) `<img>` to a canvas and export PNG. Re-encodes; not original bytes. Tainted canvas is an error for that image, not a fall-through to the network.
3. **`cache-only`** — page-context `fetch(url, { cache: "only-if-cached", mode: "same-origin" })`. If the cache has no entry, that image fails.
4. **`refetch`** — only with `--allow-refetch`. Manifest sets `refetched: true`. Never automatic.

`--list-only` discovers URLs and does not read or write bytes (`path_used: not-attempted`). `--arm` cannot be combined with `--list-only`, `--allow-refetch`, or `--min-size`.

### Stream-filter cost

The Firefox add-on now requests `webRequest`, `webRequestBlocking`, and `<all_urls>` in addition to the existing `tabs` / native-messaging permissions. `<all_urls>` was already required by `tabs.captureTab()`. Side effects while armed: the listener is installed only while a capture session is active (5-minute TTL, cleared on tab remove). Responses are written through unchanged; the page should load as it would without the filter. The add-on does not modify request headers or block requests.

## `tabs screenshot` (opt-in fallback)

```bash
mozeidon tabs screenshot <window:tab> --enable --out <file.png>
```

Without `--enable` the CLI refuses: `tabs screenshot is an opt-in fallback; pass --enable after reviewing when a screenshot is warranted`. The add-on calls `browser.tabs.warmup(tabId)` when present, waits briefly, then `captureTab(tabId, { format: "png" })`. It does not activate the tab. Uniform (blank) PNGs are still refused. The CLI prints `warmup: warmed|unsupported|failed: ...`.

### When a screenshot is warranted

Use `tabs images` first. A screenshot is the right tool only when you need pixels the DOM/image pipeline cannot give you:

- Canvas / WebGL / video frames drawn by the page (not `<img>` / CSS backgrounds)
- Images blocked from extraction (tainted canvas, no cache, no prior `--arm`, no `--allow-refetch`)
- Layout or visual-evidence needs (how it looked, not the asset bytes)

### Detection footprint

- `captureTab` does not issue a network request for the page; it serializes already-painted pixels.
- `tabs.warmup()` is a Firefox hint that the tab is likely to be used. It may cause the compositor to paint an inactive tab (CPU/GPU). It is not documented to navigate or fetch. Whether it triggers lazy content that an inactive tab would otherwise not load is not guaranteed by the API; treat that as possible on real sites and keep the command gated.
- Live Firefox on iridium14 (2026-12-05) returned a blank PNG for a background tab without warmup. Hermetic headless E2E can still paint inactive tabs; do not take a passing isolated E2E as proof that live desktop Firefox will.

## Isolation / E2E

`firefox-addon/e2e/tabs-load-screenshot-e2e.sh` (scratch HOME/XDG, tarball Firefox, fixture server access log). Image paths a/b/c must each show exactly one GET per asset. Screenshot checks the `--enable` gate, `warmup: warmed`, inactive-tab stay-inactive, and a desktop-sized window (`MOZ_HEADLESS_WIDTH/HEIGHT=1920x1080` plus `-width/-height`). `captureTab` returns the tab viewport, not the outer window: Firefox 161.0.1 headless produced **1920x994** (86px tab strip). The E2E requires width 1920 and height in [900, 1080].
