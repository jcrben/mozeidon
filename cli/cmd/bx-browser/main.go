// bx-browser is the read-only companion to mozeidon. Keep the legacy CLI and
// its profile-selection and mutation semantics out of this command tree.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"time"

	"github.com/egovelox/mozeidon/internal/tabwire"
	"github.com/spf13/cobra"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "__bx_tabwire" {
		if tabwire.RunHelper() != nil {
			os.Exit(1)
		}
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	root := newCommand(discover)
	err := root.ExecuteContext(ctx)
	stop()
	if err != nil {
		fmt.Fprintln(os.Stderr, "bx browser:", err)
		if errors.Is(err, noMatch) {
			os.Exit(3)
		}
		os.Exit(1)
	}
}

var noMatch = errors.New("no matching web tabs")

type options struct {
	browser, profile string
	json, regex      bool
	timeout          time.Duration
}

type discovery func(context.Context, options) ([]source, error)

func newCommand(findProfiles discovery) *cobra.Command {
	var opts options
	root := &cobra.Command{Use: "bx-browser", Short: "Find and read existing web tabs on this computer (bx browser)",
		Long: `bx browser — find and read already-open web pages on this computer.

Run on the browser host. No navigation, loading, switching, or title-only
substitution. Use profiles to check the installed browser connectors.
Example: bx browser tab find --browser firefox 'article title'
         bx browser tab read REF`,
		SilenceUsage: true, SilenceErrors: true}
	root.CompletionOptions.DisableDefaultCmd = true
	flags := root.PersistentFlags()
	flags.StringVar(&opts.browser, "browser", "all", "browser family: firefox, chrome or all registered profiles")
	flags.StringVar(&opts.profile, "profile", "", "exact profile identifier from profiles (never an alias or rank)")
	flags.BoolVar(&opts.json, "json", false, "output a JSON array for profiles/find or one object for read")
	flags.DurationVar(&opts.timeout, "timeout", 20*time.Second, "overall discovery and read deadline")
	profiles := &cobra.Command{Use: "profiles", Short: "List live registrations and verify reader capabilities", Args: cobra.NoArgs}
	tabs := &cobra.Command{Use: "tab", Short: "Search tab metadata or read a specific page"}
	find := &cobra.Command{Use: "find TEXT", Short: "Search all eligible titles and sanitized URLs (case-insensitive)", Args: cobra.ExactArgs(1)}
	find.Flags().BoolVar(&opts.regex, "regex", false, "treat TEXT as a Go regular expression")
	read := &cobra.Command{Use: "read REF", Short: "Print rendered text for one unchanged result from tab find", Args: cobra.ExactArgs(1)}
	run := func(cmd *cobra.Command, args []string) error {
		if opts.browser != "all" && opts.browser != "firefox" && opts.browser != "chrome" {
			return errors.New("--browser must be firefox, chrome or all")
		}
		if opts.timeout <= 0 || opts.timeout > 2*time.Minute {
			return errors.New("--timeout must be positive and at most 2m")
		}
		if cmd.Flags().Changed("profile") && opts.profile == "" {
			return errors.New("provide a nonempty --profile identifier")
		}
		var query *regexp.Regexp
		var ref reference
		var err error
		switch cmd {
		case find:
			if strings.TrimSpace(args[0]) == "" {
				return errors.New("provide a nonblank title or URL fragment")
			}
			pattern := args[0]
			if !opts.regex {
				pattern = regexp.QuoteMeta(pattern)
			}
			query, err = regexp.Compile("(?i)" + pattern)
			if err != nil {
				return errors.New("invalid --regex expression")
			}
		case read:
			ref, err = parseRef(args[0])
			if err != nil {
				return err
			}
			if opts.browser != "all" && opts.browser != ref.browser {
				return errors.New("reference belongs to another browser")
			}
			opts.browser = ref.browser
		}
		ctx, cancel := context.WithTimeout(cmd.Context(), opts.timeout)
		defer cancel()
		sources, err := findProfiles(ctx, opts)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			return errors.New("no matching registration; check the browser host and install/enable the 4.5 add-on and native host, then run bx browser profiles")
		}
		out := cmd.OutOrStdout()
		switch cmd {
		case profiles:
			rows := make([]capability, 0, len(sources))
			failures := false
			for _, s := range sources {
				row := s.probe(ctx)
				failures = failures || !row.Ready
				rows = append(rows, row)
			}
			if err := render(out, opts.json, rows); err != nil {
				return err
			}
			if failures {
				return errors.New("one or more registrations cannot read tabs; see profiles above")
			}
		case find:
			matches := make([]match, 0)
			for _, s := range sources {
				found, err := s.find(ctx, query)
				if err != nil {
					return fmt.Errorf("%s %s: %w", s.browser, s.profile, err)
				}
				matches = append(matches, found...)
			}
			if err := render(out, opts.json, matches); err != nil {
				return err
			}
			if len(matches) == 0 {
				return noMatch
			}
		case read:
			var target *source
			for i := range sources {
				if sources[i].identity == ref.identity && sources[i].browser == ref.browser {
					if target != nil {
						return errors.New("ambiguous registration; run bx browser profiles")
					}
					target = &sources[i]
				}
			}
			if target == nil {
				return errors.New("stale or mismatched profile; run bx browser tab find again")
			}
			result, err := target.read(ctx, ref)
			if err != nil {
				return err
			}
			return render(out, opts.json, result)
		}
		return nil
	}
	profiles.RunE = run
	find.RunE = run
	read.RunE = run
	tabs.AddCommand(find, read)
	root.AddCommand(profiles, tabs)
	return root
}

func render(out io.Writer, asJSON bool, data any) error {
	if asJSON {
		return json.NewEncoder(out).Encode(data)
	}
	var buf strings.Builder
	switch rows := data.(type) {
	case []capability:
		for _, p := range rows {
			status := "reader " + p.Version + " (find, read)"
			if !p.Ready {
				status = "unavailable: " + p.Problem
			}
			fmt.Fprintf(&buf, "%s\t%s\t%s\n", p.Browser, p.Profile, status)
		}
	case []match:
		for _, m := range rows {
			state := ""
			if m.Discarded {
				state = " [unloaded]"
			}
			fmt.Fprintf(&buf, "%s  %s%s\n  %s\n  %s\n", m.Browser, m.Title, state, m.URL, m.Ref)
		}
	case page:
		buf.WriteString(printable(rows.Text, true))
		if !strings.HasSuffix(rows.Text, "\n") {
			buf.WriteByte('\n')
		}
	default:
		return errors.New("unsupported response type")
	}
	_, err := io.WriteString(out, buf.String())
	return err
}
