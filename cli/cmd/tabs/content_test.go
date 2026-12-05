package tabs

import "testing"

func TestContentTabCommand(t *testing.T) {
	if ContentTabCmd.Use != "content <windowId>:<tabId>" {
		t.Fatalf("unexpected command usage: %q", ContentTabCmd.Use)
	}
	if err := ContentTabCmd.Args(ContentTabCmd, []string{"12:34"}); err != nil {
		t.Fatalf("valid tab reference rejected: %v", err)
	}
	if err := ContentTabCmd.Args(ContentTabCmd, nil); err == nil {
		t.Fatal("expected missing tab reference to be rejected")
	}
	format := ContentTabCmd.Flags().Lookup("format")
	if format == nil || format.DefValue != "text" {
		t.Fatalf("unexpected format flag default: %#v", format)
	}
}
