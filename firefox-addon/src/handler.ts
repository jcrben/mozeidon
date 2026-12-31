import { Command, CommandName } from "./models/command"
import { Port } from "./models/port"
import { getBookmarks } from "./services/bookmarks"
import { writeBookmark } from "./services/bookmarks-writer"
import { getHistory, deleteHistory } from "./services/history"
import { log } from "./logger"
import { Response } from "./models/response"
import {
  closeTabs,
  duplicateTab,
  getRecentlyClosedTabs,
  getTabContent,
  loadTab,
  getTabs,
  screenshotTab,
  newGroupTab,
  newTab,
  switchToTab,
  updateTabs,
} from "./services/tabs"
import { getProcessMap } from "./services/process-map"
import { updateProfiles } from "./services/profiles"
import { getGroups, moveGroup, updateGroup } from "./services/groups"
import { getWindows } from "./services/windows"
import { armTabImageCapture, getTabImages } from "./services/tabs-images"
import { bxTabInfo, bxTabList, bxTabRead } from "./services/bx-tabs"

export async function handler(port: Port, cmd: Command) {
  switch (cmd.command) {
    case CommandName.BX_TAB_INFO:
      return await bxTabInfo(port, cmd)
    case CommandName.BX_TAB_LIST:
      return await bxTabList(port, cmd)
    case CommandName.BX_TAB_READ:
      return await bxTabRead(port, cmd)
    case CommandName.GET_TABS:
      return await getTabs(port, cmd)
    case CommandName.GET_TAB_CONTENT:
      return await getTabContent(port, cmd)
    case CommandName.GET_TAB_IMAGES:
      return await getTabImages(port, cmd)
    case CommandName.ARM_TAB_IMAGE_CAPTURE:
      return await armTabImageCapture(port, cmd)
    case CommandName.LOAD_TAB:
      return await loadTab(port, cmd)
    case CommandName.SCREENSHOT_TAB:
      return await screenshotTab(port, cmd)
    case CommandName.GET_RECENTLY_CLOSED_TABS:
      return await getRecentlyClosedTabs(port, cmd)
    case CommandName.SWITCH_TAB:
      return await switchToTab(port, cmd)
    case CommandName.UPDATE_TAB:
      return await updateTabs(port, cmd)
    case CommandName.CLOSE_TABS:
      return await closeTabs(port, cmd)
    case CommandName.NEW_TAB:
      return await newTab(port, cmd)
    case CommandName.DUPLICATE_TAB:
      return await duplicateTab(port, cmd)
    case CommandName.GET_BOOKMARKS:
      return await getBookmarks(port, cmd)
    case CommandName.WRITE_BOOKMARK:
      return await writeBookmark(port, cmd)
    case CommandName.GET_HISTORY_ITEMS:
      return await getHistory(port, cmd)
    case CommandName.DELETE_HISTORY_ITEMS:
      return await deleteHistory(port, cmd)
    case CommandName.GET_GROUPS:
      return await getGroups(port, cmd)
    case CommandName.UPDATE_GROUP:
      return await updateGroup(port, cmd)
    case CommandName.MOVE_GROUP:
      return await moveGroup(port, cmd)
    case CommandName.NEW_GROUP_TAB:
      return await newGroupTab(port, cmd)
    case CommandName.UPDATE_PROFILE:
      return await updateProfiles(port, cmd)
    case CommandName.GET_WINDOWS:
      return await getWindows(port, cmd)
    case CommandName.GET_PROCESS_MAP:
      return await getProcessMap(port, cmd)
    default:
      log("unknown command received in handler")
      return port.postMessage(Response.end())
  }
}
