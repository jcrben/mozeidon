import browser from "webextension-polyfill"
import { Command } from "../models/command"
import { Port } from "../models/port"
import { Response } from "../models/response"
import { delay, handleError } from "../utils"
import { ImageCandidate } from "./image-utils"

type CapturedImage = { bytes: Uint8Array; mimeType: string }
type CaptureSession = {
  images: Map<string, CapturedImage>
  errors: Map<string, string>
  capturing: boolean
  expiresAt: number
  totalBytes: number
  pendingBytes: number
}
type StreamFilter = {
  ondata: ((event: { data: ArrayBuffer }) => void) | null
  onstop: (() => void) | null
  onerror: ((event: { error?: string }) => void) | null
  write(data: ArrayBuffer): void
  close(): void
  disconnect(): void
}
type RequestDetails = {
  requestId: string
  tabId: number
  url: string
}
type WebRequestFilterApi = {
  onBeforeRequest: {
    addListener(
      listener: (details: RequestDetails) => Record<string, never>,
      filter: { urls: string[]; types: string[] },
      extraInfoSpec: string[]
    ): void
    removeListener(
      listener: (details: RequestDetails) => Record<string, never>
    ): void
  }
  filterResponseData?: (requestId: string) => StreamFilter
}
type PageInventory = { title: string; url: string; images: ImageCandidate[] }
type TransferEntry = {
  url: string
  sourceUrl: string
  alt: string
  naturalWidth: number
  naturalHeight: number
  order: number
  pathUsed: string
  refetched: boolean
  sizeBytes: number
  mimeType: string
  error?: string
  filtered?: boolean
  chunks: number
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_TAB_BYTES = 100 * 1024 * 1024
const CAPTURE_TTL_MS = 5 * 60 * 1000
const TRANSFER_CHUNK_BYTES = 256 * 1024
const captureSessions = new Map<number, CaptureSession>()
let imageRequestListenerInstalled = false

const webRequestApi = browser.webRequest as unknown as WebRequestFilterApi
const imageRequestListener = (details: RequestDetails) => {
  const session = captureSessions.get(details.tabId)
  if (
    !session ||
    !session.capturing ||
    Date.now() > session.expiresAt ||
    !webRequestApi.filterResponseData
  ) {
    return {}
  }

  let filter: StreamFilter
  try {
    filter = webRequestApi.filterResponseData(details.requestId)
  } catch (error) {
    session.errors.set(details.url, errorMessage(error))
    return {}
  }

  const chunks: Uint8Array[] = []
  let size = 0
  let captureError = ""
  filter.ondata = ({ data }) => {
    try {
      filter.write(data)
    } catch (error) {
      captureError = `could not pass image response through: ${errorMessage(error)}`
      try {
        filter.disconnect()
      } catch (_) {}
    }
    if (captureError) return
    size += data.byteLength
    session.pendingBytes += data.byteLength
    if (
      size > MAX_IMAGE_BYTES ||
      session.totalBytes + session.pendingBytes > MAX_TAB_BYTES
    ) {
      captureError =
        "image response capture exceeded the 20 MiB per-image or 100 MiB per-tab limit"
      chunks.length = 0
      return
    }
    chunks.push(new Uint8Array(data).slice())
  }
  filter.onstop = () => {
    try {
      filter.close()
    } catch (_) {}
    if (captureError)
      session.pendingBytes = Math.max(0, session.pendingBytes - size)
    if (captureError) {
      session.errors.set(details.url, captureError)
      return
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    session.totalBytes += size
    session.images.set(details.url, {
      bytes,
      mimeType: imageMimeType(details.url),
    })
  }
  filter.onerror = (event) => {
    session.errors.set(
      details.url,
      event.error || "Firefox image stream filter failed"
    )
    session.pendingBytes = Math.max(0, session.pendingBytes - size)
    try {
      filter.disconnect()
    } catch (_) {}
  }
  return {}
}

function startImageResponseListener() {
  if (imageRequestListenerInstalled) return
  webRequestApi.onBeforeRequest.addListener(
    imageRequestListener,
    { urls: ["<all_urls>"], types: ["image", "imageset"] },
    ["blocking"]
  )
  imageRequestListenerInstalled = true
}

function stopImageResponseListenerWhenIdle() {
  const active = Array.from(captureSessions.values()).some(
    (session) => session.capturing && Date.now() <= session.expiresAt
  )
  if (active || !imageRequestListenerInstalled) return
  webRequestApi.onBeforeRequest.removeListener(imageRequestListener)
  imageRequestListenerInstalled = false
}

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const session = captureSessions.get(tabId)
  if (!session?.capturing || changeInfo.status !== "loading") return
  session.images.clear()
  session.errors.clear()
  session.totalBytes = 0
  session.pendingBytes = 0
  session.capturing = true
  session.expiresAt = Date.now() + CAPTURE_TTL_MS
})
browser.tabs.onRemoved?.addListener((tabId) => {
  captureSessions.delete(tabId)
  stopImageResponseListenerWhenIdle()
})

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function imageMimeType(url: string): string {
  const path = new URL(url).pathname.toLowerCase()
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg"
  if (path.endsWith(".png")) return "image/png"
  if (path.endsWith(".webp")) return "image/webp"
  if (path.endsWith(".gif")) return "image/gif"
  if (path.endsWith(".avif")) return "image/avif"
  if (path.endsWith(".svg")) return "image/svg+xml"
  return "application/octet-stream"
}

function collectPageImages(listOnly: boolean): Promise<PageInventory> {
  const largestCandidate = (srcset: string): string | undefined => {
    const candidates = srcset
      .split(",")
      .map((part, candidateOrder) => {
        const tokens = part.trim().split(/\s+/)
        const candidateUrl = tokens[0]
        if (!candidateUrl) return undefined
        const match = /^(\d+(?:\.\d+)?)(w|x)$/.exec(tokens[1] ?? "1x")
        const score = match ? Number(match[1]) : 1
        return {
          url: candidateUrl,
          score: match?.[2] === "w" ? score * 1000000 : score,
          order: candidateOrder,
        }
      })
      .filter(
        (candidate): candidate is NonNullable<typeof candidate> => !!candidate
      )
    candidates.sort((a, b) => b.score - a.score || b.order - a.order)
    return candidates[0]?.url
  }
  const everySrcsetCandidate = (srcset: string): string[] =>
    srcset
      .split(",")
      .map((part) => part.trim().split(/\s+/)[0])
      .filter((candidate): candidate is string => !!candidate)
  const canonicalUrl = (input: string) => {
    try {
      const url = new URL(input)
      if (
        url.hostname.toLowerCase() === "pbs.twimg.com" &&
        url.pathname.startsWith("/media/")
      ) {
        url.searchParams.set("name", "orig")
      }
      return url.toString()
    } catch (_) {
      return input
    }
  }
  const images: ImageCandidate[] = []
  const byUrl = new Map<string, ImageCandidate>()
  let order = 0

  const add = (
    rawUrl: string,
    alt: string,
    naturalWidth: number,
    naturalHeight: number
  ) => {
    let resolved: string
    try {
      resolved = new URL(rawUrl, location.href).toString()
    } catch (_) {
      return
    }
    if (!/^https?:/i.test(resolved)) return
    const url = canonicalUrl(resolved)
    const found = byUrl.get(url)
    if (found) {
      if (!found.alt && alt) found.alt = alt
      found.naturalWidth = Math.max(found.naturalWidth, naturalWidth)
      found.naturalHeight = Math.max(found.naturalHeight, naturalHeight)
      return
    }
    const item: ImageCandidate = {
      url,
      sourceUrl: resolved,
      alt,
      naturalWidth,
      naturalHeight,
      order: order++,
    }
    byUrl.set(url, item)
    images.push(item)
  }

  const elements = Array.from(document.querySelectorAll("*"))
  for (const element of elements) {
    const tag = element.tagName.toLowerCase()
    if (tag === "img") {
      const img = element as HTMLImageElement
      if (img.currentSrc) {
        add(img.currentSrc, img.alt, img.naturalWidth, img.naturalHeight)
      }
      const largest = largestCandidate(img.srcset)
      if (largest) {
        add(largest, img.alt, 0, 0)
      }
    } else if (
      tag === "source" &&
      element.parentElement?.tagName === "PICTURE"
    ) {
      const pictureImage = element.parentElement.querySelector("img")
      const sourceCandidates = everySrcsetCandidate(
        (element as HTMLSourceElement).srcset
      )
      for (const candidate of sourceCandidates) {
        add(candidate, pictureImage?.alt ?? "", 0, 0)
      }
    } else if (tag === "meta") {
      const meta = element as HTMLMetaElement
      const key = (meta.getAttribute("property") || meta.name).toLowerCase()
      if (
        ["og:image", "twitter:image", "twitter:image:src"].includes(key) &&
        meta.content
      ) {
        add(meta.content, meta.getAttribute("alt") || "", 0, 0)
      }
    }

    const style = getComputedStyle(element)
    if (style.backgroundImage && style.backgroundImage !== "none") {
      const rect = element.getBoundingClientRect()
      const visible =
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity) > 0 &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < innerHeight &&
        rect.left < innerWidth
      if (visible) {
        const urls = style.backgroundImage.matchAll(/url\(["']?(.*?)["']?\)/g)
        for (const match of urls) add(match[1], "", 0, 0)
      }
    }
  }

  if (!listOnly) {
    const imgs = Array.from(document.images)
    for (const img of imgs) {
      if (!img.currentSrc || !img.complete || img.naturalWidth === 0) continue
      const resolved = new URL(img.currentSrc, location.href).toString()
      const item = byUrl.get(canonicalUrl(resolved))
      if (!item || item.url !== resolved) continue
      try {
        const canvas = document.createElement("canvas")
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const context = canvas.getContext("2d")
        if (!context) throw new Error("canvas 2D context is unavailable")
        context.drawImage(img, 0, 0)
        const dataUrl = canvas.toDataURL("image/png")
        const comma = dataUrl.indexOf(",")
        item.canvasData = dataUrl.slice(comma + 1)
        item.canvasMimeType = "image/png"
      } catch (error) {
        item.canvasError =
          error instanceof Error ? error.message : String(error)
      }
    }

    const readCacheOnly = (item: ImageCandidate) =>
      new Promise<void>((resolve) => {
        const channel = `mozeidon-cache-${Date.now()}-${Math.random()}`
        const timeout = setTimeout(() => {
          window.removeEventListener("message", onMessage)
          item.cacheError = "page did not return a cache-only response in time"
          resolve()
        }, 3000)
        const onMessage = (event: MessageEvent) => {
          const result = event.data as {
            channel?: string
            data?: string
            error?: string
            mimeType?: string
          }
          if (result?.channel !== channel) return
          clearTimeout(timeout)
          window.removeEventListener("message", onMessage)
          if (result.error) {
            item.cacheError = result.error
          } else if (result.data && result.mimeType) {
            item.cacheData = result.data
            item.cacheMimeType = result.mimeType
          } else {
            item.cacheError = "page returned no cache-only image bytes"
          }
          resolve()
        }
        window.addEventListener("message", onMessage)
        const code = `(() => {
          const channel = ${JSON.stringify(channel)};
          const url = ${JSON.stringify(item.url)};
          window.fetch(url, {
            cache: "only-if-cached",
            mode: "same-origin",
            credentials: "include",
          }).then((response) => {
            if (!response.ok) throw new Error("cache returned HTTP " + response.status);
            const mimeType = response.headers.get("content-type") || "application/octet-stream";
            return response.arrayBuffer().then((buffer) => ({ buffer, mimeType }));
          }).then(({ buffer, mimeType }) => {
            const bytes = new Uint8Array(buffer);
            let binary = "";
            for (let offset = 0; offset < bytes.length; offset += 0x8000) {
              binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
            }
            window.postMessage({ channel, data: btoa(binary), mimeType }, "*");
          }).catch((error) => {
            window.postMessage({ channel, error: error instanceof Error ? error.message : String(error) }, "*");
          });
        })()`
        try {
          window.eval(code)
        } catch (error) {
          clearTimeout(timeout)
          window.removeEventListener("message", onMessage)
          item.cacheError =
            error instanceof Error ? error.message : String(error)
          resolve()
        }
      })
    const cacheReads = images
      .filter((item) => item.sourceUrl === item.url)
      .map(readCacheOnly)
    return Promise.all(cacheReads).then(() => ({
      title: document.title,
      url: location.href,
      images,
    }))
  }

  return Promise.resolve({ title: document.title, url: location.href, images })
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    const part = bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length))
    binary += String.fromCharCode(...part)
  }
  return btoa(binary)
}

function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

async function injectImageInventory(tabId: number, listOnly: boolean) {
  if (browser.scripting?.executeScript) {
    const results = await browser.scripting.executeScript({
      target: { tabId },
      func: collectPageImages,
      args: [listOnly],
    })
    return results.find((result) => result.frameId === 0)?.result as
      | PageInventory
      | undefined
  }
  const tabs = browser.tabs as unknown as {
    executeScript?: (
      tabId: number,
      details: { code: string }
    ) => Promise<unknown[]>
  }
  if (!tabs.executeScript)
    throw new Error("this browser does not support script injection")
  const results = await tabs.executeScript(tabId, {
    code: `(${collectPageImages.toString()})(${JSON.stringify(listOnly)})`,
  })
  return results[0] as PageInventory | undefined
}

function capturedFor(session: CaptureSession | undefined, url: string) {
  if (!session) return undefined
  return session.images.get(url)
}

async function extensionRefetch(url: string) {
  const response = await fetch(url, { cache: "no-store", credentials: "omit" })
  if (!response.ok) throw new Error(`refetch returned HTTP ${response.status}`)
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mimeType:
      response.headers.get("content-type") || "application/octet-stream",
  }
}

function recordBytes(
  bytes: Uint8Array,
  mimeType: string,
  item: ImageCandidate,
  pathUsed: string,
  refetched: boolean
) {
  return {
    bytes,
    entry: {
      url: item.url,
      sourceUrl: item.sourceUrl,
      alt: item.alt,
      naturalWidth: item.naturalWidth,
      naturalHeight: item.naturalHeight,
      order: item.order,
      pathUsed,
      refetched,
      sizeBytes: bytes.byteLength,
      mimeType,
      chunks: Math.ceil(bytes.byteLength / TRANSFER_CHUNK_BYTES),
    } as TransferEntry,
  }
}

export async function armTabImageCapture(port: Port, { args }: Command) {
  try {
    if (!args) throw new Error("missing tab image capture arguments")
    const parts = args.split(":")
    if (parts.length !== 2) throw new Error("expected windowId:tabId")
    const windowId = Number(parts[0])
    const tabId = Number(parts[1])
    if (!Number.isSafeInteger(windowId) || !Number.isSafeInteger(tabId)) {
      throw new Error("windowId and tabId must be integers")
    }
    const tab = await browser.tabs.get(tabId)
    if (tab.windowId !== windowId)
      throw new Error(`no tab ${windowId}:${tabId}`)
    if (tab.discarded)
      throw new Error("cannot arm a discarded tab; run tabs load first")
    if (!webRequestApi.filterResponseData) {
      throw new Error("Firefox does not expose webRequest.filterResponseData")
    }
    captureSessions.set(tabId, {
      images: new Map(),
      errors: new Map(),
      capturing: true,
      expiresAt: Date.now() + CAPTURE_TTL_MS,
      totalBytes: 0,
      pendingBytes: 0,
    })
    startImageResponseListener()
    setTimeout(() => {
      const session = captureSessions.get(tabId)
      if (session && Date.now() >= session.expiresAt) {
        session.capturing = false
        stopImageResponseListenerWhenIdle()
      }
    }, CAPTURE_TTL_MS + 10)
    port.postMessage(
      Response.data({
        armed: true,
        tabId,
        expiresInSeconds: CAPTURE_TTL_MS / 1000,
        message:
          "Image response capture is armed. Reload or navigate this tab, then run tabs images again.",
      })
    )
    await delay(10)
    return port.postMessage(Response.end())
  } catch (error) {
    return handleError(error, port)
  }
}

export async function getTabImages(port: Port, { args }: Command) {
  try {
    if (!args) throw new Error("missing tab image arguments")
    const parts = args.split(":")
    if (parts.length !== 5) {
      throw new Error("expected windowId:tabId:listOnly:minSize:allowRefetch")
    }
    const [windowPart, tabPart, listPart, minSizePart, refetchPart] = parts
    const windowId = Number(windowPart)
    const tabId = Number(tabPart)
    const minSize = Number(minSizePart)
    if (
      !Number.isSafeInteger(windowId) ||
      windowId < 0 ||
      !Number.isSafeInteger(tabId) ||
      tabId < 0 ||
      !Number.isSafeInteger(minSize) ||
      minSize < 0
    ) {
      throw new Error(
        "windowId, tabId, and min-size must be non-negative integers"
      )
    }
    if (listPart !== "true" && listPart !== "false") {
      throw new Error("list-only must be true or false")
    }
    if (refetchPart !== "true" && refetchPart !== "false") {
      throw new Error("allow-refetch must be true or false")
    }
    const listOnly = listPart === "true"
    const allowRefetch = refetchPart === "true" && !listOnly
    const tab = await browser.tabs.get(tabId)
    if (tab.windowId !== windowId)
      throw new Error(`no tab ${windowId}:${tabId}`)
    if (tab.discarded) {
      throw new Error(
        "cannot read images from a discarded or unloaded tab; run tabs load first"
      )
    }
    const tabUrl = tab.url ?? ""
    let parsedUrl: URL
    try {
      parsedUrl = new URL(tabUrl)
    } catch (_) {
      throw new Error(
        `cannot read images from restricted page: ${tabUrl || "unknown URL"}`
      )
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`cannot read images from restricted page: ${tabUrl}`)
    }

    const inventory = await injectImageInventory(tabId, listOnly)
    if (!inventory)
      throw new Error("image collection script returned no result")
    const session = captureSessions.get(tabId)
    if (session) session.capturing = false
    stopImageResponseListenerWhenIdle()
    const entries: TransferEntry[] = []
    const transferBytes = new Map<number, Uint8Array>()

    for (const item of inventory.images) {
      const isBelowMin =
        minSize > 0 &&
        item.naturalWidth > 0 &&
        item.naturalHeight > 0 &&
        (item.naturalWidth < minSize || item.naturalHeight < minSize)
      if (listOnly) {
        entries.push({
          url: item.url,
          sourceUrl: item.sourceUrl,
          alt: item.alt,
          naturalWidth: item.naturalWidth,
          naturalHeight: item.naturalHeight,
          order: item.order,
          pathUsed: "not-attempted",
          refetched: false,
          sizeBytes: 0,
          mimeType: "",
          chunks: 0,
        })
        continue
      }
      if (isBelowMin) {
        entries.push({
          url: item.url,
          sourceUrl: item.sourceUrl,
          alt: item.alt,
          naturalWidth: item.naturalWidth,
          naturalHeight: item.naturalHeight,
          order: item.order,
          pathUsed: "filtered",
          refetched: false,
          sizeBytes: 0,
          mimeType: "",
          filtered: true,
          chunks: 0,
        })
        continue
      }

      const captured = capturedFor(session, item.url)
      if (captured) {
        const result = recordBytes(
          captured.bytes,
          captured.mimeType,
          item,
          "stream-filter",
          false
        )
        const index = entries.length
        entries.push(result.entry)
        transferBytes.set(index, result.bytes)
        continue
      }
      if (item.canvasData && item.canvasMimeType) {
        const result = recordBytes(
          base64ToBytes(item.canvasData),
          item.canvasMimeType,
          item,
          "canvas-reencoded",
          false
        )
        const index = entries.length
        entries.push(result.entry)
        transferBytes.set(index, result.bytes)
        continue
      }
      if (item.cacheData && item.cacheMimeType) {
        const result = recordBytes(
          base64ToBytes(item.cacheData),
          item.cacheMimeType.split(";")[0],
          item,
          "cache-only",
          false
        )
        const index = entries.length
        entries.push(result.entry)
        transferBytes.set(index, result.bytes)
        continue
      }
      if (allowRefetch) {
        try {
          const fetched = await extensionRefetch(item.url)
          const result = recordBytes(
            fetched.bytes,
            fetched.mimeType,
            item,
            "refetch",
            true
          )
          const index = entries.length
          entries.push(result.entry)
          transferBytes.set(index, result.bytes)
          continue
        } catch (error) {
          entries.push({
            url: item.url,
            sourceUrl: item.sourceUrl,
            alt: item.alt,
            naturalWidth: item.naturalWidth,
            naturalHeight: item.naturalHeight,
            order: item.order,
            pathUsed: "refetch",
            refetched: true,
            sizeBytes: 0,
            mimeType: "",
            error: errorMessage(error),
            chunks: 0,
          })
          continue
        }
      }
      const details = [
        item.canvasError,
        item.cacheError,
        session?.errors.get(item.sourceUrl),
      ]
        .filter(Boolean)
        .join("; ")
      entries.push({
        url: item.url,
        sourceUrl: item.sourceUrl,
        alt: item.alt,
        naturalWidth: item.naturalWidth,
        naturalHeight: item.naturalHeight,
        order: item.order,
        pathUsed: "unavailable",
        refetched: false,
        sizeBytes: 0,
        mimeType: "",
        error:
          details ||
          "bytes were not captured during page load, canvas access failed or was unavailable, and no same-origin cache entry was available; use --arm before navigation or opt in with --allow-refetch",
        chunks: 0,
      })
    }

    port.postMessage(
      Response.data({
        kind: "image-results",
        pageUrl: inventory.url,
        title: inventory.title,
        minSize,
        listOnly,
        images: entries,
      })
    )
    if (!listOnly) {
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]
        const bytes = transferBytes.get(index)
        if (!bytes || entry.error) continue
        for (let chunkIndex = 0; chunkIndex < entry.chunks; chunkIndex++) {
          const start = chunkIndex * TRANSFER_CHUNK_BYTES
          const chunk = bytes.subarray(
            start,
            Math.min(start + TRANSFER_CHUNK_BYTES, bytes.length)
          )
          port.postMessage(
            Response.data({
              kind: "image-chunk",
              index,
              chunkIndex,
              data: bytesToBase64(chunk),
            })
          )
        }
      }
    }
    await delay(10)
    return port.postMessage(Response.end())
  } catch (error) {
    if (error instanceof Error && error.stack) {
      console.error("tabs images failed", error.stack)
      return handleError(new Error(error.stack), port)
    }
    return handleError(error, port)
  }
}
