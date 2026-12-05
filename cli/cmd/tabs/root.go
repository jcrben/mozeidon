package tabs

import (
	"github.com/spf13/cobra"
)

var TabsCmd = &cobra.Command{
	Use:   "tabs",
	Short: "Manage tabs",
}

func init() {
	TabsCmd.AddCommand(GetTabsCmd)
	TabsCmd.AddCommand(ContentTabCmd)
	TabsCmd.AddCommand(ImagesTabCmd)
	TabsCmd.AddCommand(LoadTabCmd)
	TabsCmd.AddCommand(ScreenshotTabCmd)
	TabsCmd.AddCommand(SwitchTabCmd)
	TabsCmd.AddCommand(CloseTabCmd)
	TabsCmd.AddCommand(NewTabCmd)
	TabsCmd.AddCommand(UpdateTabCmd)
	TabsCmd.AddCommand(DuplicateTabCmd)
	TabsCmd.AddCommand(InitGroupCmd)
	TabsCmd.AddCommand(ProcessMapCmd)
}
