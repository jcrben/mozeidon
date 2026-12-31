import browser from "webextension-polyfill"
import { Command } from "../models/command"
import { Port } from "../models/port"
import { Response } from "../models/response"
import { delay } from "../utils"

type RefusalCode = "invalid" | "stale" | "discarded" | "unavailable"

class Refusal extends Error {
  constructor(readonly code: RefusalCode) {
    super(code)
  }
}

type TabRef = { windowId: number; id: string; key: string }
type TabData = TabRef & { title: string; url: string; discarded: boolean }
type TabIdentity = Omit<TabData, "key"> & { fullUrl: string }

async function respond<T extends object>(
  port: Port,
  operation: () => T | Promise<T>
) {
  let payload: T | { error: RefusalCode }
  try {
    payload = await operation()
  } catch (error) {
    payload = { error: error instanceof Refusal ? error.code : "unavailable" }
  }
  port.postMessage(Response.data({ v: 1, ...payload }))
  // Keep the existing native-message data/end ordering convention.
  await delay(10)
  return port.postMessage(Response.end())
}

function noArgs(args: unknown) {
  if (args !== undefined) throw new Refusal("invalid")
}

function integerId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function parseRef(args: unknown): TabRef {
  if (typeof args !== "string") throw new Refusal("invalid")
  let ref: Partial<TabRef> | null
  try {
    ref = JSON.parse(args)
  } catch (_) {
    throw new Refusal("invalid")
  }
  // JSON.parse accepts repeated keys. Count only separators outside strings.
  const separators = args.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter((token) => token === ":")
  if (
    separators?.length !== 3 ||
    !ref ||
    typeof ref !== "object" ||
    Object.keys(ref).length !== 3 ||
    !integerId(ref.windowId) ||
    typeof ref.id !== "string" ||
    !integerId(Number(ref.id)) ||
    String(Number(ref.id)) !== ref.id ||
    typeof ref.key !== "string" ||
    ref.key.length !== 64 ||
    !/^[0-9a-f]{64}$/.test(ref.key)
  ) {
    throw new Refusal("invalid")
  }
  return { windowId: ref.windowId, id: ref.id, key: ref.key }
}

function eligibleTab(tab: browser.Tabs.Tab): TabIdentity | undefined {
  if (
    tab.incognito !== false ||
    !integerId(tab.windowId) ||
    !integerId(tab.id) ||
    typeof tab.title !== "string" ||
    typeof tab.url !== "string" ||
    typeof tab.discarded !== "boolean"
  ) {
    return undefined
  }
  // Check the raw authority too: URL parsing normalizes away empty userinfo.
  const authority = /^https?:\/\/([^/?#\\]+)/i.exec(tab.url)?.[1]
  if (!authority || authority.includes("@")) return undefined
  let url: URL
  try {
    url = new URL(tab.url)
  } catch (_) {
    return undefined
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password
  ) {
    return undefined
  }
  return {
    windowId: tab.windowId,
    id: String(tab.id),
    title: tab.title,
    url: url.origin + url.pathname,
    discarded: tab.discarded,
    fullUrl: tab.url,
  }
}

async function identityKey({ windowId, id, title, fullUrl }: TabIdentity) {
  const identity = new TextEncoder().encode(JSON.stringify([windowId, id, title, fullUrl]))
  const digest = await crypto.subtle.digest("SHA-256", identity)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")
}

function tabData({ windowId, id, title, url, discarded }: TabIdentity, key: string): TabData {
  return { windowId, id, title, url, discarded, key }
}

export function bxTabInfo(port: Port, { args }: Command) {
  return respond(port, () => {
    noArgs(args)
    const addonVersion = browser.runtime.getManifest().version
    if (!addonVersion) throw new Refusal("unavailable")
    return { addonVersion }
  })
}

export function bxTabList(port: Port, { args }: Command) {
  return respond(port, async () => {
    noArgs(args)
    const tabs = await browser.tabs.query({ windowType: "normal" })
    const eligible = tabs.map(eligibleTab).filter((tab): tab is TabIdentity => tab !== undefined)
    const seen = new Set<string>()
    const ambiguous = new Set<string>()
    for (const { id } of eligible) {
      if (seen.has(id)) ambiguous.add(id)
      seen.add(id)
    }
    return {
      tabs: await Promise.all(
        eligible.filter(({ id }) => !ambiguous.has(id)).map(async (tab) =>
          tabData(tab, await identityKey(tab))
        )
      ),
    }
  })
}

async function readableTab({ windowId, id }: TabRef): Promise<TabIdentity> {
  const tabs = await browser.tabs.query({ windowType: "normal", windowId })
  const matches = tabs.filter((tab) => tab.id === Number(id))
  if (matches.length !== 1 || matches[0].windowId !== windowId) {
    throw new Refusal("stale")
  }
  const tab = matches[0]
  const identity = eligibleTab(tab)
  if (!identity) throw new Refusal("stale")
  if (identity.discarded) throw new Refusal("discarded")
  if (tab.status !== "complete" || tab.pendingUrl !== undefined) {
    throw new Refusal("unavailable")
  }
  return identity
}

function verifyIdentity(expected: TabIdentity, current: TabIdentity) {
  if (
    current.id !== expected.id ||
    current.windowId !== expected.windowId ||
    current.fullUrl !== expected.fullUrl ||
    current.title !== expected.title
  ) {
    throw new Refusal("stale")
  }
}

type PageResult =
  | { error: "stale" | "unavailable" }
  | { url: string; title: string; text: string }

// Serialized into the top frame's isolated world; keep it closure-free.
function readPage(expectedUrl: string, expectedTitle: string): PageResult {
  const url = location.href
  const title = document.title
  if (url !== expectedUrl || title !== expectedTitle) return { error: "stale" }
  if (document.readyState !== "complete" || !document.body) {
    return { error: "unavailable" }
  }
  const text = (document.querySelector("main") ?? document.body).innerText
  return { url, title, text }
}

async function injectReader(tab: TabIdentity): Promise<unknown> {
  const tabId = Number(tab.id)
  const args = [tab.fullUrl, tab.title]
  if (browser.scripting?.executeScript) {
    const results = await browser.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "ISOLATED",
      injectImmediately: true,
      func: readPage,
      args,
    })
    if (results.length !== 1 || results[0].frameId !== 0) {
      throw new Refusal("unavailable")
    }
    return results[0].result
  }

  // Firefox MV2's tabs API executes code in the extension's isolated world.
  const results = await browser.tabs.executeScript(tabId, {
    frameId: 0,
    runAt: "document_start",
    code: `(${readPage.toString()})(...${JSON.stringify(args)})`,
  })
  if (results.length !== 1) throw new Refusal("unavailable")
  return results[0]
}

function pageText(result: unknown, tab: TabIdentity): string {
  if (!result || typeof result !== "object") throw new Refusal("unavailable")
  if ("error" in result) {
    throw new Refusal(result.error === "stale" ? "stale" : "unavailable")
  }
  if (!("url" in result) || !("title" in result) || !("text" in result)) {
    throw new Refusal("unavailable")
  }
  if (result.url !== tab.fullUrl || result.title !== tab.title) {
    throw new Refusal("stale")
  }
  if (typeof result.text !== "string") throw new Refusal("unavailable")
  return result.text
}

export function bxTabRead(port: Port, { args }: Command) {
  return respond(port, async () => {
    const ref = parseRef(args)
    const tab = await readableTab(ref)
    if ((await identityKey(tab)) !== ref.key) throw new Refusal("stale")
    // The digest operation is asynchronous. Recheck before dispatching the read.
    verifyIdentity(tab, await readableTab(ref))
    const text = pageText(await injectReader(tab), tab)
    verifyIdentity(tab, await readableTab(ref))
    return { tab: tabData(tab, ref.key), text }
  })
}
