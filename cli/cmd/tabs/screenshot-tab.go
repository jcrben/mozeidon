package tabs

import (
	"fmt"

	"github.com/spf13/cobra"

	"github.com/egovelox/mozeidon/cmd/flags"
	"github.com/egovelox/mozeidon/core"
)

var screenshotOutput string
var screenshotEnabled bool

var ScreenshotTabCmd = &cobra.Command{
	Use:   "screenshot <windowId>:<tabId>",
	Short: "Save an opted-in tab screenshot as a PNG without activating it",
	Args:  cobra.ExactArgs(1),
	PreRunE: func(_ *cobra.Command, _ []string) error {
		if !screenshotEnabled {
			return fmt.Errorf("tabs screenshot is an opt-in fallback; pass --enable after reviewing when a screenshot is warranted")
		}
		return nil
	},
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
	ScreenshotTabCmd.Flags().BoolVar(&screenshotEnabled, "enable", false, "opt in to a screenshot of the tab")
	_ = ScreenshotTabCmd.MarkFlagRequired("out")
}
