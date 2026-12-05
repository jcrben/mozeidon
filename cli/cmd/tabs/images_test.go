package tabs

import "testing"

func TestImagesTabCommand(t *testing.T) {
	if ImagesTabCmd.Use != "images <windowId>:<tabId>" {
		t.Fatalf("unexpected command usage: %q", ImagesTabCmd.Use)
	}
	if err := ImagesTabCmd.Args(ImagesTabCmd, []string{"12:34"}); err != nil {
		t.Fatalf("valid tab reference rejected: %v", err)
	}
	if err := ImagesTabCmd.Args(ImagesTabCmd, nil); err == nil {
		t.Fatal("expected missing tab reference to be rejected")
	}
	for name, want := range map[string]string{
		"out-dir":       "tab-images",
		"list-only":     "false",
		"min-size":      "0",
		"allow-refetch": "false",
		"arm":           "false",
	} {
		flag := ImagesTabCmd.Flags().Lookup(name)
		if flag == nil || flag.DefValue != want {
			t.Errorf("unexpected --%s flag: %#v", name, flag)
		}
	}
}
