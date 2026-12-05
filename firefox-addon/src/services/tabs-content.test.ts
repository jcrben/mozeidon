import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Port } from "../models/port"
import { handler } from "../handler"

const { getTab, executeScript } = vi.hoisted(() => ({
  getTab: vi.fn(),
  executeScript: vi.fn(),
}))

vi.mock("webextension-polyfill", () => ({
  default: {
    tabs: { get: getTab },
    scripting: { executeScript },
  },
}))

vi.mock("../services/bookmarks", () => ({ getBookmarks: vi.fn() }))
vi.mock("../services/bookmarks-writer", () => ({ writeBookmark: vi.fn() }))
vi.mock("../services/history", () => ({
  getHistory: vi.fn(),
  deleteHistory: vi.fn(),
}))
vi.mock("../services/process-map", () => ({ getProcessMap: vi.fn() }))
vi.mock("../services/profiles", () => ({ updateProfiles: vi.fn() }))
vi.mock("../services/groups", () => ({
  getGroups: vi.fn(),
  moveGroup: vi.fn(),
  updateGroup: vi.fn(),
}))
vi.mock("../services/windows", () => ({ getWindows: vi.fn() }))

import { getTabContent } from "./tabs"

describe("getTabContent", () => {
  const port = { postMessage: vi.fn() } as unknown as Port

  beforeEach(() => {
    vi.clearAllMocks()
    getTab.mockResolvedValue({
      id: 34,
      windowId: 12,
      url: "https://example.test/",
      discarded: false,
    })
    executeScript.mockResolvedValue([
      {
        frameId: 0,
        result: {
          url: "https://example.test/",
          title: "Example",
          text: "Rendered body",
        },
      },
    ])
  })

  it("reads only the requested tab in the isolated scripting API and returns content", async () => {
    await getTabContent(port, {
      command: "get-tab-content" as any,
      args: "12:34:text",
    })

    expect(executeScript).toHaveBeenCalledWith({
      target: { tabId: 34 },
      func: expect.any(Function),
      args: ["text"],
    })
    const injectedFunction = executeScript.mock.calls[0][0]
      .func as () => unknown
    expect(injectedFunction.toString()).toContain(
      'document.querySelector("main")'
    )
    expect(injectedFunction.toString()).toContain("innerText")
    expect(port.postMessage).toHaveBeenCalledWith({
      data: {
        url: "https://example.test/",
        title: "Example",
        text: "Rendered body",
      },
    })
  })

  it("routes the get-tab-content command through the message handler", async () => {
    await handler(port, {
      command: "get-tab-content" as any,
      args: "12:34:text",
    })

    expect(getTab).toHaveBeenCalledWith(34)
    expect(executeScript).toHaveBeenCalledTimes(1)
  })

  it("requests document outerHTML for html format", async () => {
    await getTabContent(port, {
      command: "get-tab-content" as any,
      args: "12:34:html",
    })

    expect(executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ args: ["html"] })
    )
    const injectedFunction = executeScript.mock.calls[0][0]
      .func as () => unknown
    expect(injectedFunction.toString()).toContain(
      "document.documentElement.outerHTML"
    )
  })

  it("fails on restricted pages without injecting", async () => {
    getTab.mockResolvedValue({
      id: 34,
      windowId: 12,
      url: "about:preferences",
      discarded: false,
    })

    await getTabContent(port, {
      command: "get-tab-content" as any,
      args: "12:34:text",
    })

    expect(executeScript).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] cannot read content from restricted page: about:preferences",
    })
  })

  it("fails on discarded tabs without activating or reloading them", async () => {
    getTab.mockResolvedValue({
      id: 34,
      windowId: 12,
      url: "https://example.test/",
      discarded: true,
    })

    await getTabContent(port, {
      command: "get-tab-content" as any,
      args: "12:34:text",
    })

    expect(executeScript).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] cannot read content from a discarded or unloaded tab",
    })
  })
})
