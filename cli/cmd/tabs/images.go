package tabs

import (
	"fmt"

	"github.com/spf13/cobra"

	"github.com/egovelox/mozeidon/cmd/flags"
	"github.com/egovelox/mozeidon/core"
)

var imagesOutDir string
var imagesListOnly bool
var imagesMinSize int
var imagesAllowRefetch bool
var imagesArm bool

var ImagesTabCmd = &cobra.Command{
	Use:   "images <windowId>:<tabId>",
	Short: "Save images already loaded by a tab",
	Args:  cobra.ExactArgs(1),
	PreRunE: func(_ *cobra.Command, _ []string) error {
		if imagesMinSize < 0 {
			return fmt.Errorf("--min-size must be non-negative")
		}
		if imagesArm && (imagesListOnly || imagesAllowRefetch || imagesMinSize != 0) {
			return fmt.Errorf("--arm cannot be combined with --list-only, --allow-refetch, or --min-size")
		}
		return nil
	},
	Run: func(_ *cobra.Command, args []string) {
		app, err := core.NewAppWithProfile(flags.ProfileID)
		if err != nil {
			core.PrintError(err.Error())
			return
		}
		if imagesArm {
			app.TabsImagesArm(args[0])
			return
		}
		app.TabsImages(args[0], imagesOutDir, imagesListOnly, imagesMinSize, imagesAllowRefetch)
	},
}

func init() {
	ImagesTabCmd.Flags().StringVar(&imagesOutDir, "out-dir", "tab-images", "write images and manifest into this directory")
	ImagesTabCmd.Flags().BoolVar(&imagesListOnly, "list-only", false, "list discovered image URLs without reading or writing image bytes")
	ImagesTabCmd.Flags().IntVar(&imagesMinSize, "min-size", 0, "minimum natural width and height in pixels")
	ImagesTabCmd.Flags().BoolVar(&imagesAllowRefetch, "allow-refetch", false, "permit an extra network request when page-loaded and cache-only bytes are unavailable")
	ImagesTabCmd.Flags().BoolVar(&imagesArm, "arm", false, "capture this tab's next image responses before a reload or navigation")
}
