package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/egovelox/mozeidon/profiles"
)

func synthetic(t *testing.T, engine, profile, instance string) source {
	t.Helper()
	p := profiles.Profile{BrowserEngine: engine, ProfileId: profile, InstanceId: instance, RegisteredAt: "2026-01-02T14:12:30Z"}
	s, err := registration(p)
	if err != nil {
		t.Fatal(err)
	}
	s.request = func(_ context.Context, cmd, args string) (json.RawMessage, error) {
		entry := fmt.Sprintf(`{"windowId":17,"id":"32","url":"https://example.org/docs","title":"Same article","key":"%s","discarded":false}`, strings.Repeat("e", 64))
		switch cmd {
		case "bx-tab-info":
			return json.RawMessage(`{"v":1,"addonVersion":"4.5"}`), nil
		case "bx-tab-list":
			return json.RawMessage(`{"v":1,"tabs":[` + entry + `]}`), nil
		case "bx-tab-read":
			var selected selector
			if json.Unmarshal([]byte(args), &selected) != nil || selected != (selector{17, "32", strings.Repeat("e", 64)}) {
				t.Fatal("unexpected read selector")
			}
			return json.RawMessage(`{"v":1,"tab":` + entry + `,"text":"` + profile + ` text"}`), nil
		default:
			t.Fatalf("unexpected action %s", cmd)
			return nil, nil
		}
	}
	return s
}

func invoke(sources []source, args ...string) (string, error) {
	var stdout bytes.Buffer
	root := newCommand(func(_ context.Context, o options) ([]source, error) {
		var selected []source
		for _, s := range sources {
			if (o.browser == "all" || s.browser == o.browser) && (o.profile == "" || s.profile == o.profile) {
				selected = append(selected, s)
			}
		}
		return selected, nil
	})
	root.SetOut(&stdout)
	root.SetArgs(args)
	err := root.Execute()
	return stdout.String(), err
}

func TestProfilesAndBoundRead(t *testing.T) {
	sources := []source{synthetic(t, "gecko", "one", "a"), synthetic(t, "chromium", "two", "b"), synthetic(t, "gecko", "three", "c")}
	out, err := invoke(sources, "profiles", "--json")
	var caps []capability
	if err != nil || json.Unmarshal([]byte(out), &caps) != nil || len(caps) != 3 || !caps[1].Ready {
		t.Fatalf("profiles: %s %v", out, err)
	}
	out, err = invoke(sources, "tab", "find", "ARTICLE", "--json")
	var matches []match
	if err != nil || json.Unmarshal([]byte(out), &matches) != nil || len(matches) != 3 {
		t.Fatalf("find: %s %v", out, err)
	}
	for _, m := range matches {
		got, err := invoke(sources, "tab", "read", m.Ref)
		if err != nil || got != m.Profile+" text\n" {
			t.Fatalf("confused tabs: %s %v", got, err)
		}
	}
	got, err := invoke(sources, "tab", "find", "--regex", "--profile", "two", "--browser", "chrome", `example\.org/docs$`, "--json")
	if err != nil || !strings.Contains(got, matches[1].Ref) || strings.Contains(got, matches[0].Ref) {
		t.Fatalf("wrong selection: %s %v", got, err)
	}
	sources[0] = synthetic(t, "gecko", "one", "new")
	if got, err := invoke(sources, "tab", "read", matches[0].Ref); err == nil || got != "" {
		t.Fatal("stale registration allowed")
	}
}

func TestIncompleteSearchDoesNotEmitPartialResults(t *testing.T) {
	ok := synthetic(t, "gecko", "one", "a")
	failed := synthetic(t, "chromium", "two", "b")
	failed.request = func(context.Context, string, string) (json.RawMessage, error) { return nil, context.DeadlineExceeded }
	if got, err := invoke([]source{ok, failed}, "tab", "find", "article", "--json"); !errors.Is(err, context.DeadlineExceeded) || got != "" {
		t.Fatalf("leaked partial results: %s %v", got, err)
	}
	if got, err := invoke([]source{ok}, "tab", "find", "unrelated", "--json"); !errors.Is(err, noMatch) || got != "[]\n" {
		t.Fatalf("wrong no-match response: %s %v", got, err)
	}
	if got, err := invoke([]source{failed}, "profiles", "--json"); err == nil || !strings.Contains(got, `"ready":false`) {
		t.Fatal("unavailable reader was not diagnosed")
	}
}

func TestRefusalsDoNotReleaseContent(t *testing.T) {
	s := synthetic(t, "gecko", "one", "a")
	out, err := invoke([]source{s}, "tab", "find", "article", "--json")
	var ms []match
	if err != nil || json.Unmarshal([]byte(out), &ms) != nil || len(ms) != 1 {
		t.Fatal(out, err)
	}
	for _, bad := range []string{`{"v":1,"error":"stale","text":"SECRET"}`, `{"v":1,"error":"discarded"}`, `{"v":2,"text":"SECRET"}`, `{"v":1,"text":"SECRET","tab":{"id":"8","windowId":17,"url":"https://example.org/","key":"` + strings.Repeat("e", 64) + `","discarded":false}}`, `{"v":1,"error":"SECRET"}`} {
		s.request = func(context.Context, string, string) (json.RawMessage, error) { return json.RawMessage(bad), nil }
		if got, err := invoke([]source{s}, "tab", "read", ms[0].Ref); err == nil || got != "" || strings.Contains(err.Error(), "SECRET") {
			t.Fatalf("unsafe reply: %s %v", got, err)
		}
	}
	for _, arg := range []string{"", "1:7", ms[0].Ref + ":extra", strings.Replace(ms[0].Ref, ":32:", ":032:", 1)} {
		if _, err := parseRef(arg); err == nil {
			t.Fatal("accepted malformed ref")
		}
	}
}

func TestMetadataBoundary(t *testing.T) {
	s := synthetic(t, "chromium", "two", "b")
	discarded := false
	row := tab{selector: selector{1, "2", strings.Repeat("a", 64)}, Discarded: &discarded}
	for _, raw := range []string{"https://user:pass@example.org/", "https://example.org/?private", "https://example.org/#frag", "file:///etc", "about:blank"} {
		row.URL = raw
		if _, err := s.metadata(row); err == nil {
			t.Fatal("accepted unsafe URL")
		}
	}
	if got := printable("word\x1b[0m\nnext", false); strings.ContainsAny(got, "\x1b\n") {
		t.Fatal("terminal controls in output")
	}
}
