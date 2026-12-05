import { Port } from "../models/port"
import { Command } from "../models/command"
import { log } from "../logger"
import { Response } from "../models/response"
import { delay, handleError } from "../utils"
import { GroupColor } from "../models/group-colors"
import browser from "webextension-polyfill"

export async function newGroupTab(port: Port, { args }: Command) {
  // create a new group from a given tab
  const startTime = Date.now()
  if (!args) {
    log("missing args in new group tab")
    return port.postMessage(Response.end())
  }
  try {
    const userArgs = args.split(":")
    if (userArgs.length !== 4) {
      log("missing some args in new group tab")
      return port.postMessage(Response.end())
    }
    log(`Starting newGroupTab with args ${userArgs}`)
    const tabId = Number(userArgs[0])
    const windowId = userArgs[1] !== "-1" ? Number(userArgs[1]) : undefined
    const groupTitle = userArgs[2]
    const groupColor = userArgs[3]

    const groupId = await browser.tabs.group({
      createProperties: { windowId },
      tabIds: [tabId],
    })
    if (groupTitle !== "" || groupColor !== "") {
      await browser.tabGroups.update(groupId, {
        title: groupTitle || undefined,
        color: (groupColor || undefined) as GroupColor | undefined,
      })
    }
    log(`Sending back a new groupId ${groupId} for tab ${windowId}:${tabId}`)
    port.postMessage(Response.data(`${groupId}`))
    const endTime = Date.now()
    log(`ending newGroupTab in ${endTime - startTime} ms`)
    // pause 10ms, or this end message may be received before the message above
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    const endTime = Date.now()
    log(`ending newGroupTab with error in ${endTime - startTime} ms`)
    return handleError(e, port)
  }
}

export async function newTab(port: Port, { args }: Command) {
  try {
    if (!args) {
      log("open empty tab")
      await browser.tabs.create({})
      return port.postMessage(Response.end())
    }

    try {
      const url = new URL(args)
      log("open tab at url: ", url)
      await browser.tabs.create({ url: url.toString() })
    } catch (_) {
      // if not an url, use google
      const url = `https://www.google.com/search?q=${encodeURIComponent(args)}`
      log("open google tab")
      await browser.tabs.create({ url })
    }
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

export async function duplicateTab(port: Port, { args }: Command) {
  try {
    if (!args) {
      log("missing args in duplicate-tab")
      return port.postMessage(Response.end())
    }

    let windowId: number | undefined = undefined
    let tabIndex: number | undefined = undefined
    let isTabPinned: boolean | undefined = undefined

    try {
      const userArgs = args.split(":")
      const tabId = Number(userArgs[0])
      windowId = userArgs[1] !== "-1" ? Number(userArgs[1]) : undefined
      const tab = await browser.tabs.get(tabId)
      tabIndex = tab.index
      isTabPinned = tab.pinned
      log("duplicating tab: ", JSON.stringify(tab))
      const newTab = await browser.tabs.create({
        active: false,
        windowId: windowId,
        url: tab.url,
        pinned: tab.pinned,
        index: tab.index + 1,
      })
      log("duplicated tab: ", JSON.stringify(newTab))
      const response = [
        {
          id: newTab.id,
          windowId: newTab.windowId,
          title: tab.title,
          pinned: newTab.pinned,
          url: tab.url,
          active: newTab.active,
          domain: tab.url ? new URL(tab.url).hostname : "",
          // we created the tab with active: false, to this tab was not accessed yet
          lastAccessed: tab.lastAccessed ? Math.round(tab.lastAccessed) : 0,
          index: newTab.index ?? 0,
          groupId: (newTab as any).groupId ?? -1,
        },
      ]
      port.postMessage(Response.data(response))
    } catch (e) {
      log("error while duplicating tab", JSON.stringify(e))
      const tab = await browser.tabs.create({
        active: false,
        windowId,
        index: tabIndex !== undefined ? tabIndex + 1 : undefined,
        pinned: isTabPinned,
      })
      log("defaults to creating a new empty tab")
      const response = [
        {
          id: tab.id,
          windowId: tab.windowId,
          title: tab.title,
          pinned: tab.pinned,
          url: tab.url,
          active: tab.active,
          domain: tab.url ? new URL(tab.url).hostname : "",
          // we created the tab with active: false, to this tab was not accessed yet
          lastAccessed: tab.lastAccessed ? Math.round(tab.lastAccessed) : 0,
          index: tab.index ?? 0,
          groupId: (tab as any).groupId ?? -1,
        },
      ]
      port.postMessage(Response.data(response))
    }
    // pause 10ms, or this end message may be received before the message above
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

export async function getRecentlyClosedTabs(
  port: Port,
  { command: _cmd }: Command
) {
  try {
    const sessions = await browser.sessions.getRecentlyClosed()
    const sessionTabs = sessions
      .sort((s1, s2) => s2.lastModified - s1.lastModified)
      .filter((session) => session.tab)
      .map((i) => i.tab)
      .filter((t): t is browser.Tabs.Tab => !!t)

    log("Sending back ", sessionTabs.length, " recently closed tabs")
    const tabs = sessionTabs.map((tab) => ({
      id: tab.lastAccessed
        ? Math.round(tab.lastAccessed)
        : Math.floor(Math.random() * 1000),
      groupId: (tab as any).groupId ?? -1,
      windowId: tab.windowId,
      title: tab.title,
      pinned: tab.pinned,
      url: tab.url,
      active: tab.active,
      domain: tab.url ? new URL(tab.url).hostname : "",
      lastAccessed: tab.lastAccessed ? Math.round(tab.lastAccessed) : 0,
      index: tab.index ?? 0,
    }))
    port.postMessage(Response.data(tabs))
    // pause 100ms, or this end message may be received before the message above
    await delay(100)
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

export async function getTabs(port: Port, { command: _cmd, args }: Command) {
  try {
    let browserTabs = await browser.tabs.query({})
    let returnedTabs = browserTabs.slice()

    // if requested in args, the first 10 items are the 10 latest accessed tabs.
    if (args === "latest-10-first") {
      const { id: lastFocusedWindowId } = await browser.windows.getLastFocused()
      const inFocusedWindow = browserTabs.filter(
        (t) => t.windowId === lastFocusedWindowId
      )
      const others = browserTabs.filter(
        (t) => t.windowId !== lastFocusedWindowId
      )
      inFocusedWindow.sort(
        (a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)
      )
      others.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))

      const firstOrderedTabs = [...inFocusedWindow, ...others].slice(0, 10)
      returnedTabs = [
        ...firstOrderedTabs,
        ...returnedTabs.filter((t) => !firstOrderedTabs.includes(t)),
      ]
    }

    log("Sending back ", returnedTabs.length, " tabs")
    const tabs = returnedTabs.map((tab) => ({
      id: tab.id,
      groupId: (tab as any).groupId ?? -1,
      windowId: tab.windowId,
      title: tab.title,
      pinned: tab.pinned,
      url: tab.url,
      active: tab.active,
      domain: tab.url ? new URL(tab.url).hostname : "",
      lastAccessed: tab.lastAccessed ? Math.round(tab.lastAccessed) : 0,
      index: tab.index,
    }))
    port.postMessage(Response.data(tabs))
    // pause 10ms, or this end message may be received before the message above
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

export async function switchToTab(port: Port, { args }: Command) {
  try {
    if (!args) {
      log("invalid args, received: ", args)
      return port.postMessage(Response.end())
    }

    let windowId: number, tabId: number
    const ids = args.split(":")
    if (ids.length !== 2) {
      log("invalid args, cannot find both window and tab ids. Received: ", args)
      return port.postMessage(Response.end())
    }

    try {
      windowId = Number.parseInt(ids[0])
      tabId = Number.parseInt(ids[1])
    } catch (e) {
      log("invalid args, cannot parse both window and tab ids as int", args)
      return port.postMessage(Response.end())
    }

    const tabItems = await browser.tabs.query({ windowId })
    for (let tab of tabItems) {
      if (tab.id === tabId) {
        log("found tab to switch to", tab)
        await browser.windows.update(windowId, { focused: true })
        browser.tabs.update(tab.id!, { active: true })
        break
      }
    }

    return port.postMessage(Response.end())
  } catch (e) {
    return await handleError(e, port)
  }
}

export async function closeTabs(port: Port, { args }: Command) {
  try {
    if (!args) {
      log("invalid args, received: ", args)
      return port.postMessage(Response.end())
    }

    const tabToCloseIds: number[] = []

    /*
     * array of strings, each one should have following format:
     * `{windowId}:{tabId}`
     */
    const tabIds = args.split(",")

    const tabItems = await browser.tabs.query({})
    for (let tab of tabItems) {
      if (!tab.id) continue
      if (tabIds.some((id) => `${tab.windowId}:${tab.id}` === id)) {
        log("found tab to close", tab)
        tabToCloseIds.push(tab.id)
      }
    }

    log("closing tabs", tabToCloseIds)
    await browser.tabs.remove(tabToCloseIds)

    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

type TabContentFormat = "text" | "html"

type TabContent = {
  title: string
  url: string
  text: string
}

function readPageContent(format: unknown): TabContent {
  const mainContent = document.querySelector("main") || document.body
  return {
    title: document.title,
    url: location.href,
    text:
      format === "html"
        ? document.documentElement.outerHTML
        : (mainContent?.innerText ?? ""),
  }
}

async function injectPageReader(
  tabId: number,
  format: TabContentFormat
): Promise<TabContent | undefined> {
  if (browser.scripting?.executeScript) {
    const results = await browser.scripting.executeScript({
      target: { tabId },
      func: readPageContent,
      args: [format],
    })
    const mainFrame = results.find((result) => result.frameId === 0)
    return mainFrame?.result as TabContent | undefined
  }

  // Firefox's Manifest V2 API runs in the extension's isolated world.
  const tabs = browser.tabs as unknown as {
    executeScript?: (
      tabId: number,
      details: { code: string }
    ) => Promise<unknown[]>
  }
  if (!tabs.executeScript) {
    throw new Error("this browser does not support script injection")
  }
  const results = await tabs.executeScript(tabId, {
    code: `(${readPageContent.toString()})(${JSON.stringify(format)})`,
  })
  return results[0] as TabContent | undefined
}

export async function getTabContent(port: Port, { args }: Command) {
  try {
    if (!args) throw new Error("missing tab content arguments")
    const parts = args.split(":")
    if (parts.length !== 3) throw new Error("expected windowId:tabId:format")

    const windowId = Number(parts[0])
    const tabId = Number(parts[1])
    const format = parts[2]
    if (
      !Number.isSafeInteger(windowId) ||
      windowId < 0 ||
      !Number.isSafeInteger(tabId) ||
      tabId < 0
    ) {
      throw new Error("windowId and tabId must be integers")
    }
    if (format !== "text" && format !== "html") {
      throw new Error("format must be text or html")
    }

    const tab = await browser.tabs.get(tabId)
    if (tab.windowId !== windowId)
      throw new Error(`no tab ${windowId}:${tabId}`)
    if (tab.discarded)
      throw new Error("cannot read content from a discarded or unloaded tab")

    const tabUrl = tab.url ?? ""
    let parsedUrl: URL
    try {
      parsedUrl = new URL(tabUrl)
    } catch (_) {
      throw new Error(
        `cannot read content from restricted page: ${tabUrl || "unknown URL"}`
      )
    }
    const path = parsedUrl.pathname.toLowerCase()
    if (
      (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
      path.endsWith(".pdf")
    ) {
      throw new Error(`cannot read content from restricted page: ${tabUrl}`)
    }

    const content = await injectPageReader(tabId, format as TabContentFormat)
    if (!content) throw new Error("content script returned no result")
    port.postMessage(Response.data(content))
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

function watchForTabLoad(tabId: number, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let removeListener = () => {}
  const promise = new Promise<void>((resolve, reject) => {
    const listener: Parameters<typeof browser.tabs.onUpdated.addListener>[0] = (
      updatedTabId,
      changeInfo
    ) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        removeListener()
        resolve()
      }
    }
    removeListener = () => {
      if (timer !== undefined) clearTimeout(timer)
      browser.tabs.onUpdated.removeListener(listener)
    }
    browser.tabs.onUpdated.addListener(listener)
    timer = setTimeout(() => {
      removeListener()
      reject(
        new Error(
          `timed out after ${timeoutMs}ms waiting for tab ${tabId} to finish loading`
        )
      )
    }, timeoutMs)
  })
  return { promise, cancel: () => removeListener() }
}

export async function loadTab(port: Port, { args }: Command) {
  let watcher: ReturnType<typeof watchForTabLoad> | undefined
  try {
    if (!args) throw new Error("missing tab load arguments")
    const parts = args.split(":")
    if (parts.length !== 4 && parts.length !== 5) {
      throw new Error("expected windowId:tabId:wait:timeoutMs[:reload]")
    }
    const [windowPart, tabPart, waitPart, timeoutPart] = parts
    const reloadPart = parts[4] ?? "false"
    const windowId = Number(windowPart)
    const tabId = Number(tabPart)
    const timeoutMs = Number(timeoutPart)
    if (
      !Number.isSafeInteger(windowId) ||
      windowId < 0 ||
      !Number.isSafeInteger(tabId) ||
      tabId < 0
    ) {
      throw new Error("windowId and tabId must be non-negative integers")
    }
    if (waitPart !== "true" && waitPart !== "false") {
      throw new Error("wait must be true or false")
    }
    if (reloadPart !== "true" && reloadPart !== "false") {
      throw new Error("reload must be true or false")
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error("timeout must be a positive number of milliseconds")
    }

    const wait = waitPart === "true"
    const reload = reloadPart === "true"
    const tab = await browser.tabs.get(tabId)
    if (tab.windowId !== windowId)
      throw new Error(`no tab ${windowId}:${tabId}`)

    if (tab.discarded || reload) {
      if (wait) watcher = watchForTabLoad(tabId, timeoutMs)
      await browser.tabs.reload(tabId)
      if (wait) await watcher?.promise
    } else if (wait && tab.status !== "complete") {
      watcher = watchForTabLoad(tabId, timeoutMs)
      const current = await browser.tabs.get(tabId)
      if (current.status === "complete") watcher.cancel()
      else await watcher.promise
    }

    watcher?.cancel()
    const loadedTab = await browser.tabs.get(tabId)
    if (loadedTab.discarded) {
      throw new Error("Firefox did not load the discarded tab after reload")
    }
    if (wait && loadedTab.status !== "complete") {
      throw new Error(`tab ${windowId}:${tabId} did not reach complete status`)
    }
    port.postMessage(
      Response.data({
        id: loadedTab.id,
        windowId: loadedTab.windowId,
        discarded: loadedTab.discarded ?? false,
        status: loadedTab.status ?? "unknown",
        active: loadedTab.active,
      })
    )
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    watcher?.cancel()
    return handleError(e, port)
  }
}

export async function screenshotTab(port: Port, { args }: Command) {
  try {
    if (!args) throw new Error("missing tab screenshot arguments")
    const parts = args.split(":")
    if (parts.length !== 2) throw new Error("expected windowId:tabId")
    const windowId = Number(parts[0])
    const tabId = Number(parts[1])
    if (
      !Number.isSafeInteger(windowId) ||
      windowId < 0 ||
      !Number.isSafeInteger(tabId) ||
      tabId < 0
    ) {
      throw new Error("windowId and tabId must be non-negative integers")
    }

    const tab = await browser.tabs.get(tabId)
    if (tab.windowId !== windowId)
      throw new Error(`no tab ${windowId}:${tabId}`)
    if (tab.discarded) {
      throw new Error(
        "cannot capture a discarded or unloaded tab; run tabs load first"
      )
    }

    let warmup = "unsupported"
    const tabsWithWarmup = browser.tabs as unknown as {
      warmup?: (id: number) => Promise<void>
    }
    if (tabsWithWarmup.warmup) {
      try {
        await tabsWithWarmup.warmup(tabId)
        warmup = "warmed"
        await delay(150)
      } catch (error) {
        warmup = `failed: ${error instanceof Error ? error.message : String(error)}`
      }
    }

    let dataUrl: string
    try {
      dataUrl = await browser.tabs.captureTab(tabId, { format: "png" })
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      throw new Error(
        `Firefox could not capture tab ${windowId}:${tabId}: ${reason}`
      )
    }
    const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      dataUrl
    )
    if (!match) {
      throw new Error(
        "Firefox returned an unsupported or empty screenshot data URL"
      )
    }

    port.postMessage(
      Response.data({ mimeType: "image/png", data: match[1], warmup })
    )
    await delay(10)
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}

export async function updateTabs(port: Port, { args }: Command) {
  try {
    if (!args) {
      log("invalid args, received: ", args)
      return port.postMessage(Response.end())
    }
    const userArgs = args.split(":")
    const tabId = Number.parseInt(userArgs[0])
    const windowId = Number.parseInt(userArgs[1])
    const tabIndex = Number.parseInt(userArgs[2])
    const groupId = Number.parseInt(userArgs[3])
    const shouldPin = userArgs[4]
    const shouldBeUngrouped = userArgs[5]

    // first check if tab should be pinned or unpinned
    if (shouldPin === "true") {
      await browser.tabs.update(tabId, { pinned: true })
      log("successfully pinned tab ", tabId)
    }
    if (shouldPin === "false") {
      await browser.tabs.update(tabId, { pinned: false })
      log("successfully unpinned tab ", tabId)
    }

    // -2 is default for groupId, meaning the user did not requested to update the group-id
    if (groupId !== -2) {
      if (groupId === -1) {
        browser.tabs.ungroup([tabId])
      } else {
        await browser.tabs.group({ tabIds: [tabId], groupId })
      }
    }

    // -2 is default for tabIndex, meaning the user did not requested to update the index
    if (tabIndex !== -2) {
      const movedTabResponse = await browser.tabs.move(tabId, {
        index: tabIndex,
        windowId: windowId,
      })
      log(`successfully moved tab ${windowId}:${tabId} to index ${tabIndex}`)
      if (shouldBeUngrouped === "true") {
        if (Array.isArray(movedTabResponse)) {
          if (movedTabResponse[0] && movedTabResponse[0].id !== undefined) {
            browser.tabs.ungroup(movedTabResponse[0].id)
          }
        } else {
          if (movedTabResponse.id !== undefined) {
            browser.tabs.ungroup(movedTabResponse.id)
          }
        }
      }
    }
    return port.postMessage(Response.end())
  } catch (e) {
    return handleError(e, port)
  }
}
