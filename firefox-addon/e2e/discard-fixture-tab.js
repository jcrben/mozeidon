(() => {
  let fixtureTabsCreated = false

  async function createFixtureTabs(sourceTab) {
    if (
      fixtureTabsCreated ||
      !sourceTab.url ||
      !sourceTab.url.includes("/tabs-screenshot.html") ||
      sourceTab.url.includes("background=1")
    ) {
      return
    }
    fixtureTabsCreated = true
    async function sizeDesktopWindow() {
      for (let attempt = 0; attempt < 10; attempt++) {
        await browser.windows.update(sourceTab.windowId, {
          state: "normal",
          left: 0,
          top: 0,
          width: 1920,
          height: 1080,
        })
        const sized = await browser.windows.get(sourceTab.windowId)
        if (sized.width === 1920 && sized.height === 1080) return
      }
    }
    await sizeDesktopWindow()

    const targetUrl = new URL("/tabs-screenshot.html?background=1", sourceTab.url)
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

    for (const mode of ["a", "b", "c"]) {
      const imageUrl = new URL(`/tabs-images.html?mode=${mode}`, sourceTab.url)
      await browser.tabs.create({
        active: false,
        windowId: sourceTab.windowId,
        url: imageUrl.toString(),
      })
    }
    await sizeDesktopWindow()
  }

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete") void createFixtureTabs(tab)
  })
  browser.tabs.query({}).then((tabs) => {
    for (const tab of tabs) void createFixtureTabs(tab)
  })
})()
