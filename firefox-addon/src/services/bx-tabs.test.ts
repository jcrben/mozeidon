import { createHash } from "node:crypto"
import { runInNewContext } from "node:vm"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { handler } from "../handler"
import { CommandName } from "../models/command"
import type { Port } from "../models/port"

const { api, manifest, query, modern, mv2, mutate, log, onMessage } =
  vi.hoisted(() => {
    const manifest = vi.fn()
    const query = vi.fn()
    const modern = vi.fn()
    const mv2 = vi.fn()
    const mutate = vi.fn(() => {
      throw new Error("unexpected browser mutation")
    })
    const log = vi.fn()
    const onMessage = vi.fn()
    return {
      manifest,
      query,
      modern,
      mv2,
      mutate,
      log,
      onMessage,
      api: {
        runtime: {
          getManifest: manifest,
          connectNative: vi.fn(() => ({
            onMessage: { addListener: onMessage },
            onDisconnect: { addListener: vi.fn() },
            postMessage: vi.fn(),
          })),
        },
        tabs: {
          query,
          executeScript: mv2,
          create: mutate,
          reload: mutate,
          update: mutate,
          remove: mutate,
          captureTab: mutate,
          captureVisibleTab: mutate,
          warmup: mutate,
        },
        windows: { update: mutate },
        scripting: { executeScript: modern } as
          | { executeScript: typeof modern }
          | undefined,
      },
    }
  })

vi.mock("webextension-polyfill", () => ({ default: api }))
vi.mock("../logger", () => ({ log }))
vi.mock("./bookmarks", () => ({ getBookmarks: vi.fn() }))
vi.mock("./bookmarks-writer", () => ({ writeBookmark: vi.fn() }))
vi.mock("./history", () => ({ getHistory: vi.fn(), deleteHistory: vi.fn() }))
vi.mock("./process-map", () => ({ getProcessMap: vi.fn() }))
vi.mock("./profiles", () => ({ updateProfiles: vi.fn() }))
vi.mock("./groups", () => ({
  getGroups: vi.fn(),
  moveGroup: vi.fn(),
  updateGroup: vi.fn(),
}))
vi.mock("./windows", () => ({ getWindows: vi.fn() }))
vi.mock("./tabs-images", () => ({
  armTabImageCapture: vi.fn(),
  getTabImages: vi.fn(),
}))
vi.mock("./registration", () => ({ register: vi.fn().mockResolvedValue({}) }))

const normal = {
  windowId: 12,
  id: 34,
  title: "Example",
  url: "https://example.test/article?query=hidden#fragment",
  discarded: false,
  incognito: false,
  status: "complete",
  active: false,
}

function expectedRow(tab: Pick<typeof normal, "windowId" | "id" | "title" | "url" | "discarded">) {
  const { windowId, id, title, url, discarded } = tab
  const { origin, pathname } = new URL(url)
  return {
    windowId,
    id: String(id),
    title,
    url: origin + pathname,
    discarded,
    key: createHash("sha256")
      .update(JSON.stringify([windowId, String(id), title, url]))
      .digest("hex"),
  }
}

const row = expectedRow(normal)
const ref = { windowId: row.windowId, id: row.id, key: row.key }
const end = { data: "end" }
const renderedText = "Rendered body"

async function send(command: CommandName, args?: string) {
  const postMessage = vi.fn()
  await handler({ postMessage } as unknown as Port, { command, args })
  return postMessage.mock.calls.map(([message]) => message)
}

function simulatePage(page = normal) {
  const readDOM = vi.fn(() => ({ innerText: renderedText }))
  return {
    readDOM,
    context: {
      location: { href: page.url },
      document: {
        title: page.title,
        readyState: page.status,
        body: { innerText: "Not the main content" },
        querySelector: readDOM,
      },
      fetch: mutate,
      scrollBy: mutate,
      scrollTo: mutate,
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  manifest.mockReturnValue({ version: "4.5" })
  query.mockReset().mockResolvedValue([normal])
  modern.mockReset()
  mv2.mockReset()
  api.scripting = { executeScript: modern }
})

function expectRefusal(messages: unknown, error: string) {
  expect(messages).toEqual([{ data: { v: 1, error } }, end])
  expect(mutate).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
}

describe("read-only bx-tab commands", () => {
  it("returns the running manifest version without inspecting tabs", async () => {
    manifest.mockReturnValue({ version: "4.5.1" })
    expect(await send(CommandName.BX_TAB_INFO)).toEqual([
      { data: { v: 1, addonVersion: "4.5.1" } },
      end,
    ])
    expect(query).not.toHaveBeenCalled()
  })

  it.each([CommandName.BX_TAB_INFO, CommandName.BX_TAB_LIST])(
    "refuses unexpected args to %s without logging them",
    async (command) => {
      expectRefusal(await send(command, normal.url), "invalid")
      expect(query).not.toHaveBeenCalled()
    }
  )

  it("does not log bx payloads even before parsing their arguments", async () => {
    await import("../app")
    const listener = onMessage.mock.calls.at(-1)?.[0]
    expect(listener).toBeTypeOf("function")
    log.mockClear()
    for (const command of [
      CommandName.BX_TAB_INFO,
      CommandName.BX_TAB_LIST,
      CommandName.BX_TAB_READ,
    ]) {
      listener({ payload: { command, args: normal.url } })
    }
    expect(log).not.toHaveBeenCalled()
  })

  it("redacts URLs and leaves no row or count for ineligible tabs", async () => {
    const discarded = { ...normal, id: 35, discarded: true }
    query.mockResolvedValue([
      normal,
      discarded,
      { ...normal, id: 36, incognito: true },
      { ...normal, id: 37, incognito: undefined },
      { ...normal, id: 38, url: "about:preferences" },
      { ...normal, id: 39, url: "https://user:pass@example.test/path" },
      { ...normal, id: 40, url: "https://@example.test/path" },
      { ...normal, id: 41, url: "https://?not-a-host" },
      { ...normal, id: 42, title: undefined },
      { ...normal, id: 43, discarded: undefined },
      { ...normal, id: 44 },
      { ...normal, id: 44 },
    ])
    expect(await send(CommandName.BX_TAB_LIST)).toEqual([
      { data: { v: 1, tabs: [row, expectedRow(discarded)] } },
      end,
    ])
    expect(query).toHaveBeenCalledExactlyOnceWith({ windowType: "normal" })
    expect(modern).not.toHaveBeenCalled()
    expect(mv2).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    "{not JSON}",
    JSON.stringify({ ...ref, id: "034" }),
    JSON.stringify({ ...ref, id: "9007199254740992" }),
    JSON.stringify({ ...ref, id: 34 }),
    JSON.stringify({ ...ref, windowId: -1 }),
    JSON.stringify({ ...ref, key: ref.key.toUpperCase() }),
    JSON.stringify({ ...ref, url: normal.url }),
    `{"id":"35",${JSON.stringify(ref).slice(1)}`,
  ])("refuses malformed refs before browser access (%s)", async (args) => {
    expectRefusal(await send(CommandName.BX_TAB_READ, args), "invalid")
    expect(query).not.toHaveBeenCalled()
  })

  it.each([
    { tabs: [], error: "stale" },
    { tabs: [normal, normal], error: "stale" },
    { tabs: [{ ...normal, id: 35 }], error: "stale" },
    { tabs: [{ ...normal, windowId: 13 }], error: "stale" },
    { tabs: [{ ...normal, title: "New title" }], error: "stale" },
    { tabs: [{ ...normal, url: normal.url + "2" }], error: "stale" },
    { tabs: [{ ...normal, discarded: true }], error: "discarded" },
    { tabs: [{ ...normal, status: "loading" }], error: "unavailable" },
    { tabs: [{ ...normal, pendingUrl: "https://other.test/" }], error: "unavailable" },
    { tabs: [{ ...normal, incognito: true }], error: "stale" },
    { tabs: [{ ...normal, incognito: undefined }], error: "stale" },
    { tabs: [{ ...normal, url: "file:///tmp/example" }], error: "stale" },
    { tabs: [{ ...normal, url: "https://user@example.test/" }], error: "stale" },
  ])("refuses ineligible and stale targets before injection ($#)", async ({ tabs, error }) => {
    query.mockResolvedValue(tabs)
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), error)
    expect(modern).not.toHaveBeenCalled()
    expect(mv2).not.toHaveBeenCalled()
  })

  it.each(["scripting", "tabs"])("reads rendered text in the top isolated frame via %s", async (apiName) => {
    const { context, readDOM } = simulatePage()
    if (apiName === "scripting") {
      modern.mockImplementation(async ({ func, args }) => [
        { frameId: 0, result: runInNewContext(`(${func})(...${JSON.stringify(args)})`, context) },
      ])
    } else {
      api.scripting = undefined
      mv2.mockImplementation(async (_, { code }) => [runInNewContext(code, context)])
    }
    expect(await send(CommandName.BX_TAB_READ, JSON.stringify(ref))).toEqual([
      { data: { v: 1, tab: row, text: renderedText } },
      end,
    ])
    expect(query.mock.calls).toEqual(Array.from({ length: 3 }, () => [
      { windowType: "normal", windowId: normal.windowId },
    ]))
    if (apiName === "scripting") {
      expect(modern).toHaveBeenCalledExactlyOnceWith({
        target: { tabId: normal.id, frameIds: [0] },
        world: "ISOLATED",
        injectImmediately: true,
        func: expect.any(Function),
        args: [normal.url, normal.title],
      })
      expect(mv2).not.toHaveBeenCalled()
    } else {
      expect(mv2).toHaveBeenCalledExactlyOnceWith(normal.id, {
        frameId: 0,
        runAt: "document_start",
        code: expect.any(String),
      })
      expect(modern).not.toHaveBeenCalled()
    }
    expect(readDOM).toHaveBeenCalledExactlyOnceWith("main")
    expect(mutate).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it.each([
    { page: { ...normal, url: normal.url + "2" }, error: "stale" },
    { page: { ...normal, title: "Changed in page" }, error: "stale" },
    { page: { ...normal, status: "loading" }, error: "unavailable" },
  ])("checks page identity and readiness before reading DOM ($#)", async ({ page, error }) => {
    const { context, readDOM } = simulatePage(page)
    modern.mockImplementation(async ({ func, args }) => [
      { frameId: 0, result: runInNewContext(`(${func})(...${JSON.stringify(args)})`, context) },
    ])
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), error)
    expect(readDOM).not.toHaveBeenCalled()
  })

  it("checks the returned page URL even when tab metadata is unchanged", async () => {
    modern.mockResolvedValue([
      { frameId: 0, result: { url: `${normal.url}2`, title: normal.title, text: renderedText } },
    ])
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), "stale")
  })

  it.each([
    [{ ...normal, url: normal.url.replace("query=hidden", "query=changed") }],
    [{ ...normal, title: "New title" }],
    [{ ...normal, windowId: 99 }],
    [{ ...normal, id: 99 }],
    [normal, normal],
  ])("withholds returned text on a post-read identity change ($#)", async (...postRead) => {
    query.mockResolvedValueOnce([normal]).mockResolvedValueOnce([normal]).mockResolvedValueOnce(postRead)
    modern.mockResolvedValue([
      { frameId: 0, result: { url: normal.url, title: normal.title, text: renderedText } },
    ])
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), "stale")
    expect(modern).toHaveBeenCalledTimes(1)
  })

  it("refuses a change after hashing but before injection", async () => {
    query.mockResolvedValueOnce([normal]).mockResolvedValueOnce([{ ...normal, title: "Changed" }])
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), "stale")
    expect(modern).not.toHaveBeenCalled()
  })

  it("sanitizes browser errors without trying the other injection API", async () => {
    modern.mockRejectedValue(new Error(normal.url))
    expectRefusal(await send(CommandName.BX_TAB_READ, JSON.stringify(ref)), "unavailable")
    expect(mv2).not.toHaveBeenCalled()
  })
})
