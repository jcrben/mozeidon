package tabs

import (
	"github.com/spf13/cobra"

	"github.com/egovelox/mozeidon/cmd/flags"
	"github.com/egovelox/mozeidon/core"
)

var contentFormat string

var ContentTabCmd = &cobra.Command{
	Use:   "content <windowId>:<tabId>",
	Short: "Read text or HTML from a tab without activating it",
	Args:  cobra.ExactArgs(1),
	Run: func(_ *cobra.Command, args []string) {
		app, err := core.NewAppWithProfile(flags.ProfileID)
		if err != nil {
			core.PrintError(err.Error())
			return
		}
		app.TabsContent(args[0], contentFormat)
	},
}

func init() {
	ContentTabCmd.Flags().StringVar(&contentFormat, "format", "text", "content format: text or html")
}
