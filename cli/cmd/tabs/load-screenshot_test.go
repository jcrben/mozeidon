package tabs

import (
	"testing"
	"time"
)

func TestLoadTabCommand(t *testing.T) {
	if LoadTabCmd.Use != "load <windowId>:<tabId>" {
		t.Fatalf("unexpected command usage: %q", LoadTabCmd.Use)
	}
	if err := LoadTabCmd.Args(LoadTabCmd, []string{"12:34"}); err != nil {
		t.Fatalf("valid tab reference rejected: %v", err)
	}
	if err := LoadTabCmd.Args(LoadTabCmd, nil); err == nil {
		t.Fatal("expected missing tab reference to be rejected")
	}
	wait := LoadTabCmd.Flags().Lookup("wait")
	if wait == nil || wait.DefValue != "false" {
		t.Fatalf("unexpected wait flag default: %#v", wait)
	}
	timeout := LoadTabCmd.Flags().Lookup("timeout")
	if timeout == nil || timeout.DefValue != (30*time.Second).String() {
		t.Fatalf("unexpected timeout flag default: %#v", timeout)
	}
}

func TestScreenshotTabCommand(t *testing.T) {
	if ScreenshotTabCmd.Use != "screenshot <windowId>:<tabId>" {
		t.Fatalf("unexpected command usage: %q", ScreenshotTabCmd.Use)
	}
	if err := ScreenshotTabCmd.Args(ScreenshotTabCmd, []string{"12:34"}); err != nil {
		t.Fatalf("valid tab reference rejected: %v", err)
	}
	if err := ScreenshotTabCmd.Args(ScreenshotTabCmd, nil); err == nil {
		t.Fatal("expected missing tab reference to be rejected")
	}
	out := ScreenshotTabCmd.Flags().Lookup("out")
	if out == nil || out.DefValue != "" {
		t.Fatalf("unexpected output flag: %#v", out)
	}
	enable := ScreenshotTabCmd.Flags().Lookup("enable")
	if enable == nil || enable.DefValue != "false" {
		t.Fatalf("unexpected screenshot opt-in flag: %#v", enable)
	}
	if err := ScreenshotTabCmd.PreRunE(ScreenshotTabCmd, []string{"12:34"}); err == nil {
		t.Fatal("expected screenshot to require --enable")
	}
	screenshotEnabled = true
	defer func() { screenshotEnabled = false }()
	if err := ScreenshotTabCmd.PreRunE(ScreenshotTabCmd, []string{"12:34"}); err != nil {
		t.Fatalf("explicit screenshot opt-in rejected: %v", err)
	}
}
