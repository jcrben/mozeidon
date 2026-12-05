(() => {
  let targetCreated = false

  async function createDiscardedTab(sourceTab) {
    if (
      targetCreated ||
      !sourceTab.url ||
      !sourceTab.url.includes("/tabs-screenshot.html") ||
      sourceTab.url.includes("background=1")
    ) {
      return
    }
    targetCreated = true

    const targetUrl = new URL(sourceTab.url)
    targetUrl.searchParams.set("background", "1")
    const targetTab = await browser.tabs.create({
      active: false,
      windowId: sourceTab.windowId,
      url: targetUrl.toString(),
    })

    let discardStarted = false
    const onUpdated = async (tabId, changeInfo, updatedTab) => {
      if (
        discardStarted ||
        tabId !== targetTab.id ||
        changeInfo.status !== "complete" ||
        !updatedTab.url?.includes("/tabs-screenshot.html?background=1")
      ) return
      discardStarted = true
      browser.tabs.onUpdated.removeListener(onUpdated)
      await browser.tabs.discard(targetTab.id)
    }
    browser.tabs.onUpdated.addListener(onUpdated)
    const currentTarget = await browser.tabs.get(targetTab.id)
    if (
      currentTarget.status === "complete" &&
      currentTarget.url?.includes("/tabs-screenshot.html?background=1")
    ) {
      await onUpdated(targetTab.id, { status: "complete" }, currentTarget)
    }
  }

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete") void createDiscardedTab(tab)
  })
  browser.tabs.query({}).then((tabs) => {
    for (const tab of tabs) void createDiscardedTab(tab)
  })
})()
