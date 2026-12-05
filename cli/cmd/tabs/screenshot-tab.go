package tabs

import (
	"github.com/spf13/cobra"

	"github.com/egovelox/mozeidon/cmd/flags"
	"github.com/egovelox/mozeidon/core"
)

var screenshotOutput string

var ScreenshotTabCmd = &cobra.Command{
	Use:   "screenshot <windowId>:<tabId>",
	Short: "Save a tab screenshot as a PNG without activating it",
	Args:  cobra.ExactArgs(1),
	Run: func(_ *cobra.Command, args []string) {
		app, err := core.NewAppWithProfile(flags.ProfileID)
		if err != nil {
			core.PrintError(err.Error())
			return
		}
		app.TabsScreenshot(args[0], screenshotOutput)
	},
}

func init() {
	ScreenshotTabCmd.Flags().StringVar(&screenshotOutput, "out", "", "write the PNG image to this file")
	_ = ScreenshotTabCmd.MarkFlagRequired("out")
}
