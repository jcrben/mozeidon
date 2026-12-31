package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/egovelox/mozeidon/internal/tabwire"
	"github.com/egovelox/mozeidon/profiles"
)

type requestFunc func(context.Context, string, string) (json.RawMessage, error)
type source struct {
	browser, profile, identity string
	request                    requestFunc
}

type capability struct {
	Browser string `json:"browser"`
	Profile string `json:"profile"`
	Ready   bool   `json:"ready"`
	Version string `json:"version,omitempty"`
	Problem string `json:"problem,omitempty"`
}

type selector struct {
	Window int64  `json:"windowId"`
	ID     string `json:"id"`
	Key    string `json:"key"`
}
type reference struct {
	browser, identity string
	selector
}
type tab struct {
	selector
	Title     string `json:"title"`
	URL       string `json:"url"`
	Discarded *bool  `json:"discarded"`
}
type match struct {
	Browser   string `json:"browser"`
	Profile   string `json:"profile"`
	Ref       string `json:"ref"`
	Title     string `json:"title"`
	URL       string `json:"url"`
	Discarded bool   `json:"discarded"`
}
type page struct {
	match
	Text string `json:"text"`
}
type reply struct {
	Version      int     `json:"v"`
	AddonVersion string  `json:"addonVersion"`
	Error        string  `json:"error"`
	Tabs         []tab   `json:"tabs"`
	Tab          *tab    `json:"tab"`
	Text         *string `json:"text"`
}

var (
	badResponse    = errors.New("invalid or incomplete response from tab reader; verify the installed extension")
	badRef         = errors.New("expected one unchanged REF printed by bx browser tab find")
	safeProfile    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	safeVersion    = regexp.MustCompile(`^[0-9]+(\.[0-9]+){1,3}$`)
	keyPattern     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	profilePattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

func registration(p profiles.Profile) (source, error) {
	var browser string
	switch p.BrowserEngine {
	case "gecko":
		browser = "firefox"
	case "chromium":
		browser = "chrome"
	default:
		return source{}, errors.New("unknown browser engine; check native host registration")
	}
	if !safeProfile.MatchString(p.ProfileId) || p.InstanceId == "" || p.RegisteredAt == "" {
		return source{}, errors.New("incomplete browser registration; reconnect the add-on")
	}
	// Opaque binding to one native host incarnation, independent of mutable profile rank.
	value, err := json.Marshal([]string{browser, p.ProfileId, p.InstanceId, p.IpcName, p.RegisteredAt})
	if err != nil {
		return source{}, err
	}
	hash := sha256.Sum256(value)
	return source{browser: browser, profile: p.ProfileId, identity: hex.EncodeToString(hash[:16]), request: func(ctx context.Context, cmd, args string) (json.RawMessage, error) {
		return tabwire.Request(ctx, p, cmd, args)
	}}, nil
}

func discover(ctx context.Context, opts options) ([]source, error) {
	ps, err := tabwire.Discover()
	if err != nil {
		return nil, err
	}
	var sources []source
	for _, p := range ps {
		if opts.profile != "" && opts.profile != p.ProfileId {
			continue
		}
		s, err := registration(p)
		if err != nil {
			return nil, err
		}
		if opts.browser == "all" || s.browser == opts.browser {
			sources = append(sources, s)
		}
	}
	if opts.profile != "" && len(sources) > 1 {
		return nil, errors.New("multiple registrations for this profile; resolve the duplicate in the native host")
	}
	return sources, ctx.Err()
}

func (s source) call(ctx context.Context, cmd, arg string) (reply, error) {
	if err := ctx.Err(); err != nil {
		return reply{}, err
	}
	raw, err := s.request(ctx, cmd, arg)
	if err != nil {
		return reply{}, err
	}
	var r reply
	if json.Unmarshal(raw, &r) != nil || r.Version != 1 {
		return reply{}, badResponse
	}
	switch r.Error {
	case "":
		return r, nil
	case "stale":
		return reply{}, errors.New("the tab changed; run bx browser tab find again")
	case "discarded":
		return reply{}, errors.New("tab is unloaded; open it yourself before finding it again")
	case "unavailable":
		return reply{}, errors.New("page is not readable; check that it has loaded and the add-on is enabled for this site")
	default:
		return reply{}, badResponse
	}
}

func (s source) probe(ctx context.Context) capability {
	row := capability{Browser: s.browser, Profile: s.profile}
	r, err := s.call(ctx, "bx-tab-info", "")
	if err != nil {
		row.Problem = err.Error()
	} else if !safeVersion.MatchString(r.AddonVersion) {
		row.Problem = badResponse.Error()
	} else {
		row.Ready = true
		row.Version = r.AddonVersion
	}
	return row
}

func printable(text string, body bool) string {
	return strings.Map(func(r rune) rune {
		if body && (r == '\n' || r == '\t') {
			return r
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return ' '
		}
		return r
	}, text)
}

func validID(id string) bool {
	n, err := strconv.ParseUint(id, 10, 53)
	return err == nil && strconv.FormatUint(n, 10) == id
}

func parseRef(raw string) (reference, error) {
	fields := strings.Split(raw, ":")
	if len(fields) != 5 || (fields[0] != "firefox" && fields[0] != "chrome") || !profilePattern.MatchString(fields[1]) || !validID(fields[2]) || !validID(fields[3]) || !keyPattern.MatchString(fields[4]) {
		return reference{}, badRef
	}
	window, err := strconv.ParseInt(fields[2], 10, 54)
	if err != nil {
		return reference{}, badRef
	}
	return reference{fields[0], fields[1], selector{window, fields[3], fields[4]}}, nil
}

func (s source) metadata(t tab) (match, error) {
	u, err := url.Parse(t.URL)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || strings.ContainsAny(t.URL, "?#\\") || t.Discarded == nil || t.Window < 0 || t.Window > 1<<53-1 || !keyPattern.MatchString(t.Key) || !validID(t.ID) {
		return match{}, badResponse
	}
	ref := fmt.Sprintf("%s:%s:%d:%s:%s", s.browser, s.identity, t.Window, t.ID, t.Key)
	return match{Browser: s.browser, Profile: s.profile, Ref: ref, Title: printable(t.Title, false), URL: t.URL, Discarded: *t.Discarded}, nil
}

func (s source) find(ctx context.Context, query *regexp.Regexp) ([]match, error) {
	r, err := s.call(ctx, "bx-tab-list", "")
	if err != nil {
		return nil, err
	}
	if r.Tabs == nil {
		return nil, badResponse
	}
	seen := make(map[string]bool)
	var matches []match
	for _, t := range r.Tabs {
		if seen[t.ID] {
			return nil, errors.New("ambiguous live tab ID; refresh the browser registration")
		}
		seen[t.ID] = true
		m, err := s.metadata(t)
		if err != nil {
			return nil, err
		}
		if query.MatchString(m.Title) || query.MatchString(m.URL) {
			matches = append(matches, m)
		}
	}
	return matches, nil
}

func (s source) read(ctx context.Context, ref reference) (page, error) {
	if ref.browser != s.browser || ref.identity != s.identity {
		return page{}, badRef
	}
	args, err := json.Marshal(ref.selector)
	if err != nil {
		return page{}, err
	}
	r, err := s.call(ctx, "bx-tab-read", string(args))
	if err != nil {
		return page{}, err
	}
	if r.Tab == nil || r.Tab.selector != ref.selector || r.Text == nil {
		return page{}, badResponse
	}
	m, err := s.metadata(*r.Tab)
	if err != nil {
		return page{}, err
	}
	if m.Discarded || strings.TrimSpace(*r.Text) == "" {
		return page{}, errors.New("no rendered text available; the page has not been loaded or is empty")
	}
	return page{m, *r.Text}, nil
}
