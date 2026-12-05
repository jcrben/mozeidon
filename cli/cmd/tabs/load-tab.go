package tabs

import (
	"time"

	"github.com/spf13/cobra"

	"github.com/egovelox/mozeidon/cmd/flags"
	"github.com/egovelox/mozeidon/core"
)

var loadWait bool
var loadTimeout time.Duration
var loadReload bool

var LoadTabCmd = &cobra.Command{
	Use:   "load <windowId>:<tabId>",
	Short: "Load a discarded tab without activating it",
	Args:  cobra.ExactArgs(1),
	Run: func(_ *cobra.Command, args []string) {
		app, err := core.NewAppWithProfile(flags.ProfileID)
		if err != nil {
			core.PrintError(err.Error())
			return
		}
		app.TabsLoad(args[0], loadWait, loadTimeout, loadReload)
	},
}

func init() {
	LoadTabCmd.Flags().BoolVar(&loadWait, "wait", false, "wait for the tab to finish loading")
	LoadTabCmd.Flags().DurationVar(&loadTimeout, "timeout", 30*time.Second, "maximum time to wait when --wait is set")
	LoadTabCmd.Flags().BoolVar(&loadReload, "reload", false, "reload this tab even when it is already loaded")
}
