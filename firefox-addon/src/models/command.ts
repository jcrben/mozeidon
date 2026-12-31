export enum CommandName {
  CLOSE_TABS = "close-tabs",
  GET_BOOKMARKS = "get-bookmarks",
  WRITE_BOOKMARK = "write-bookmark",
  GET_HISTORY_ITEMS = "get-history-items",
  DELETE_HISTORY_ITEMS = "delete-history-items",
  GET_RECENTLY_CLOSED_TABS = "get-recently-closed-tabs",
  GET_TABS = "get-tabs",
  GET_TAB_CONTENT = "get-tab-content",
  BX_TAB_INFO = "bx-tab-info",
  BX_TAB_LIST = "bx-tab-list",
  BX_TAB_READ = "bx-tab-read",
  GET_TAB_IMAGES = "get-tab-images",
  ARM_TAB_IMAGE_CAPTURE = "arm-tab-image-capture",
  LOAD_TAB = "load-tab",
  SCREENSHOT_TAB = "screenshot-tab",
  NEW_TAB = "new-tab",
  SWITCH_TAB = "switch-tab",
  UPDATE_TAB = "update-tab",
  DUPLICATE_TAB = "duplicate-tab",
  GET_GROUPS = "get-groups",
  UPDATE_GROUP = "update-group",
  MOVE_GROUP = "move-group",
  NEW_GROUP_TAB = "new-group-tab",
  UPDATE_PROFILE = "update-profile",
  GET_WINDOWS = "get-windows",
  GET_PROCESS_MAP = "get-process-map",
}
export type Command = {
  command: CommandName
  args?: string
}
