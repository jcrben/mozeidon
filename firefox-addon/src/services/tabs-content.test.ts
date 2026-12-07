import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Port } from "../models/port"
import { handler } from "../handler"

const {
  getTab,
  executeScript,
  reload,
  captureTab,
  warmup,
  tabState,
  updatedListeners,
  addUpdatedListener,
  removeUpdatedListener,
} = vi.hoisted(() => ({
  getTab: vi.fn(),
  executeScript: vi.fn(),
  reload: vi.fn(),
  captureTab: vi.fn(),
  warmup: vi.fn(),
  tabState: { current: {} as any },
  updatedListeners: [] as Array<(tabId: number, changeInfo: any) => void>,
  addUpdatedListener: vi.fn(
    (listener: (tabId: number, changeInfo: any) => void) => {
      updatedListeners.push(listener)
    }
  ),
  removeUpdatedListener: vi.fn(
    (listener: (tabId: number, changeInfo: any) => void) => {
      const index = updatedListeners.indexOf(listener)
      if (index >= 0) updatedListeners.splice(index, 1)
    }
  ),
}))

vi.mock("webextension-polyfill", () => ({
  default: {
    tabs: {
      get: getTab,
      reload,
      captureTab,
      warmup,
      onUpdated: {
        addListener: addUpdatedListener,
        removeListener: removeUpdatedListener,
      },
      onRemoved: {
        addListener: vi.fn(),
      },
    },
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
    updatedListeners.splice(0)
    tabState.current = {
      id: 34,
      windowId: 12,
      url: "https://example.test/",
      discarded: false,
      active: false,
      status: "complete",
    }
    getTab.mockImplementation(async () => ({ ...tabState.current }))
    reload.mockImplementation(async (tabId: number) => {
      tabState.current.discarded = false
      tabState.current.status = "loading"
      for (const listener of [...updatedListeners]) {
        listener(tabId, { status: "loading" })
      }
      tabState.current.status = "complete"
      for (const listener of [...updatedListeners]) {
        listener(tabId, { status: "complete" })
      }
    })
    warmup.mockResolvedValue(undefined)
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
    tabState.current.discarded = true

    await getTabContent(port, {
      command: "get-tab-content" as any,
      args: "12:34:text",
    })

    expect(executeScript).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] cannot read content from a discarded or unloaded tab",
    })
  })

  it("reloads a discarded tab and waits for complete without activating it", async () => {
    tabState.current.discarded = true

    await handler(port, {
      command: "load-tab" as any,
      args: "12:34:true:1000",
    })

    expect(reload).toHaveBeenCalledWith(34)
    expect(updatedListeners).toHaveLength(0)
    expect(tabState.current.active).toBe(false)
    expect(port.postMessage).toHaveBeenCalledWith({
      data: {
        id: 34,
        windowId: 12,
        discarded: false,
        status: "complete",
        active: false,
      },
    })
  })

  it("returns a timeout error when a discarded tab never completes", async () => {
    vi.useFakeTimers()
    reload.mockResolvedValue(undefined)
    tabState.current.discarded = true

    const pending = handler(port, {
      command: "load-tab" as any,
      args: "12:34:true:5",
    })
    await vi.runAllTimersAsync()
    await pending

    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] timed out after 5ms waiting for tab 34 to finish loading",
    })
    expect(updatedListeners).toHaveLength(0)
    vi.useRealTimers()
  })

  it("returns a PNG data payload for a screenshot without activating the tab", async () => {
    captureTab.mockResolvedValue("data:image/png;base64,aGVsbG8=")

    await handler(port, {
      command: "screenshot-tab" as any,
      args: "12:34",
    })

    expect(captureTab).toHaveBeenCalledWith(34, { format: "png" })
    expect(warmup).toHaveBeenCalledWith(34)
    expect(warmup.mock.invocationCallOrder[0]).toBeLessThan(
      captureTab.mock.invocationCallOrder[0]
    )
    expect(tabState.current.active).toBe(false)
    expect(port.postMessage).toHaveBeenCalledWith({
      data: { mimeType: "image/png", data: "aGVsbG8=", warmup: "warmed" },
    })
  })

  it("fails clearly when screenshot capture is unsupported or the tab is discarded", async () => {
    captureTab.mockRejectedValue(new Error("capture is unavailable"))
    await handler(port, {
      command: "screenshot-tab" as any,
      args: "12:34",
    })
    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] Firefox could not capture tab 12:34: capture is unavailable",
    })

    vi.clearAllMocks()
    tabState.current.discarded = true
    await handler(port, {
      command: "screenshot-tab" as any,
      args: "12:34",
    })
    expect(captureTab).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith({
      data: "[Error] cannot capture a discarded or unloaded tab; run tabs load first",
    })
  })
})
