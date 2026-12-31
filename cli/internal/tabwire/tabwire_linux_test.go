//go:build linux

package tabwire

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/egovelox/mozeidon/browser/core/models"
	"github.com/egovelox/mozeidon/profiles"
	"github.com/james-barrow/golang-ipc"
)

const serverVerb = "__bx_tabwire_test_server"
const testReply = `{"v":1, "value":"synthetic <ok>"}`

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == helperVerb {
		if RunHelper() != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	if len(os.Args) == 4 && os.Args[1] == serverVerb {
		if err := serveFixture(os.Args[2], os.Args[3]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func serveFixture(ipcName, behavior string) error {
	s, err := ipc.StartServer(ipcName, &ipc.ServerConfig{Encryption: true})
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stdout, "ready")
	for {
		msg, err := s.Read()
		if err != nil {
			return err
		}
		if msg.MsgType <= 0 {
			if msg.Status == "Disconnected" {
				fmt.Fprintln(os.Stdout, "disconnected")
			}
			continue
		}
		var cmd models.Command
		if err := json.Unmarshal(msg.Data, &cmd); err != nil {
			return err
		}
		want := models.Command{Command: "bx-tab-info"}
		if behavior == "read" {
			want = models.Command{Command: "bx-tab-read", Args: testReadArgs()}
		}
		if msg.MsgType != 1 || cmd != want {
			return errors.New("unexpected fixture command")
		}
		if behavior == "silent" {
			fmt.Fprintln(os.Stdout, "received")
			continue
		}
		var replies []string
		switch behavior {
		case "ok", "read":
			replies = []string{`{"data":` + testReply + `}`, `{"data":"end"}`}
		case "old":
			replies = []string{`{"data":"end"}`}
		case "bad":
			replies = []string{`{"error":"never echo this"}`, `{"data":"end"}`}
		case "duplicate":
			replies = []string{`{"data":{"v":1}}`, `{"data":{"v":1}}`, `{"data":"end"}`}
		case "changed":
			dir, err := profiles.GetProfileDirectory()
			if err != nil {
				return err
			}
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) != 1 {
				return errors.New("fixture registration missing")
			}
			path := filepath.Join(dir, entries[0].Name())
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			if err := os.WriteFile(path, append(data, '\n'), 0600); err != nil {
				return err
			}
			replies = []string{`{"data":` + testReply + `}`, `{"data":"end"}`}
		default:
			return errors.New("unknown fixture behavior")
		}
		for _, reply := range replies {
			if err := s.Write(1, []byte(reply)); err != nil {
				return err
			}
		}
	}
}

func testReadArgs() string {
	return `{"windowId":0,"id":"0","key":"` + strings.Repeat("a", 64) + `"}`
}

func sandbox(t *testing.T) string {
	t.Helper()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	dir, err := profiles.GetProfileDirectory()
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func fixtureProfile(t *testing.T, browser, engine string, pid int) profiles.Profile {
	t.Helper()
	id := fixtureUUID(t)
	return profiles.Profile{
		IpcName:       fmt.Sprintf("mozeidon_native_app_%d_%s", pid, id[:8]),
		FileName:      fmt.Sprintf("%d_%s_%s.json", pid, browser, id[:8]),
		ProfileId:     id,
		InstanceId:    fixtureUUID(t),
		BrowserName:   browser,
		BrowserEngine: engine,
		Pid:           pid,
		RegisteredAt:  "2026-12-30T00:00:00.000Z",
	}
}

func fixtureUUID(t *testing.T) string {
	t.Helper()
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func writeRegistration(t *testing.T, dir string, p profiles.Profile) string {
	t.Helper()
	data, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, p.FileName)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func listen(t *testing.T, p profiles.Profile) *net.UnixListener {
	t.Helper()
	path := socketPath(p)
	s, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = s.Close()
		_ = os.Remove(path)
	})
	return s
}

func TestDiscoverMissingDoesNotCreate(t *testing.T) {
	dir := sandbox(t)
	got, err := Discover()
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty discovery = %v, %v", got, err)
	}
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		t.Fatalf("discovery changed missing directory: %v", err)
	}
}

func TestDeclaredFlatpakBridge(t *testing.T) {
	for _, mode := range []string{"declared", "other target", "target symlink", "parent symlink", "writable parent"} {
		t.Run(mode, func(t *testing.T) {
			dir := sandbox(t)
			root := t.TempDir()
			bridge := filepath.Join(root, "mozeidon_config", "mozeidon_profiles")
			p := fixtureProfile(t, "Google Chrome", "chromium", 2000000000)
			writeRegistration(t, bridge, p)
			target := bridge
			switch mode {
			case "other target":
				target = bridge + "-other"
				writeRegistration(t, target, p)
			case "target symlink", "parent symlink":
				base := bridge
				if mode == "parent symlink" {
					base = filepath.Dir(base)
				}
				if err := os.Rename(base, base+"-actual"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(base+"-actual", base); err != nil {
					t.Fatal(err)
				}
			case "writable parent":
				if err := os.Chmod(filepath.Dir(bridge), 0777); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(target, dir); err != nil {
				t.Fatal(err)
			}
			f, err := openRegistrationDirectory(dir, bridge)
			if f != nil {
				defer f.Close()
			}
			if mode != "declared" {
				if f != nil || !errors.Is(err, errUntrusted) {
					t.Fatalf("untrusted bridge accepted: %v, %v", f, err)
				}
				return
			}
			if err != nil || f == nil {
				t.Fatalf("declared bridge unavailable: %v", err)
			}
			r, err := readRegistration(int(f.Fd()), p.FileName)
			if err != nil || r.profile != p {
				t.Fatalf("bridge did not return the registered profile: %+v, %v", r.profile, err)
			}
		})
	}
}

func TestDiscoverFindsRegisteredFirefoxAndFlatpakChrome(t *testing.T) {
	dir := sandbox(t)
	p := fixtureProfile(t, "firefox", "gecko", os.Getpid())
	// Kernel cannot resolve this as a host PID; the socket remains live.
	chrome := fixtureProfile(t, "Google Chrome", "chromium", 2000000000)
	for _, q := range []profiles.Profile{p, chrome} {
		writeRegistration(t, dir, q)
		listen(t, q)
	}
	// A listening socket without a registration is never discovered.
	listen(t, fixtureProfile(t, "firefox", "gecko", os.Getpid()))
	got, err := Discover()
	if err != nil || len(got) != 2 {
		t.Fatalf("discover registered browsers: %v, %v", got, err)
	}
	want := map[profiles.Profile]bool{p: true, chrome: true}
	for _, q := range got {
		if !want[q] {
			t.Fatalf("unexpected registration: %+v", q)
		}
	}
}

func TestDiscoverRefusesMalformedUntrustedAndStale(t *testing.T) {
	for _, tt := range []struct {
		name string
		want error
	}{
		{"malformed", errInvalid},
		{"duplicate JSON key", errInvalid},
		{"oversized", errInvalid},
		{"symlink record", errUntrusted},
		{"writable record", errUntrusted},
		{"symlink socket", errUntrusted},
		{"regular socket", errUntrusted},
		{"stale socket", errStale},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := sandbox(t)
			p := fixtureProfile(t, "firefox", "gecko", os.Getpid())
			path := writeRegistration(t, dir, p)
			switch tt.name {
			case "malformed":
				if err := os.WriteFile(path, []byte(`{"ipcName":"../../untrusted"}`), 0600); err != nil {
					t.Fatal(err)
				}
			case "duplicate JSON key":
				if err := os.WriteFile(path, []byte(`{"profileId":"one","ProfileId":"two"}`), 0600); err != nil {
					t.Fatal(err)
				}
			case "oversized":
				if err := os.WriteFile(path, make([]byte, maxRegistrationBytes+1), 0600); err != nil {
					t.Fatal(err)
				}
			case "symlink record":
				if err := os.Rename(path, path+".actual"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(path+".actual", path); err != nil {
					t.Fatal(err)
				}
			case "writable record":
				if err := os.Chmod(path, 0620); err != nil {
					t.Fatal(err)
				}
			case "symlink socket":
				other := fixtureProfile(t, "firefox", "gecko", os.Getpid())
				listen(t, other)
				if err := os.Symlink(socketPath(other), socketPath(p)); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.Remove(socketPath(p)) })
			case "regular socket":
				f, err := os.OpenFile(socketPath(p), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				f.Close()
				t.Cleanup(func() { _ = os.Remove(socketPath(p)) })
			case "stale socket":
				s := listen(t, p)
				s.SetUnlinkOnClose(false)
				if err := s.Close(); err != nil {
					t.Fatal(err)
				}
			}
			got, err := Discover()
			if got != nil || !errors.Is(err, tt.want) {
				t.Fatalf("Discover = %v, %v; want %v", got, err, tt.want)
			}
			if _, err := os.Lstat(path); err != nil {
				t.Fatalf("registration changed on refusal: %v", err)
			}
		})
	}
}

func TestDiscoverRefusesDuplicateProfileIdentity(t *testing.T) {
	dir := sandbox(t)
	p := fixtureProfile(t, "firefox", "gecko", os.Getpid())
	q := fixtureProfile(t, "chrome", "chromium", os.Getpid()+1)
	q.ProfileId = p.ProfileId
	q.IpcName = fmt.Sprintf("mozeidon_native_app_%d_%s", q.Pid, q.ProfileId[:8])
	q.FileName = fmt.Sprintf("%d_chrome_%s.json", q.Pid, q.ProfileId[:8])
	for _, r := range []profiles.Profile{p, q} {
		writeRegistration(t, dir, r)
		listen(t, r)
	}
	if got, err := Discover(); got != nil || !errors.Is(err, errDuplicate) {
		t.Fatalf("Discover = %v, %v; want duplicate refusal", got, err)
	}
}

func runServer(t *testing.T, p profiles.Profile, behavior string) *bufio.Reader {
	t.Helper()
	// The stock IPC server removes its named path on startup. Only permit a
	// fresh random fixture path in /tmp; never start it with a live name.
	if _, err := os.Lstat(socketPath(p)); !os.IsNotExist(err) {
		t.Fatalf("fixture socket path already exists or is inaccessible: %v", err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	cmd := exec.CommandContext(ctx, exe, serverVerb, p.IpcName, behavior)
	r, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		_ = cmd.Wait()
		_ = os.Remove(socketPath(p))
	})
	b := bufio.NewReader(r)
	if msg, err := b.ReadString('\n'); err != nil || msg != "ready\n" {
		t.Fatalf("encrypted IPC fixture did not start: %q, %v", msg, err)
	}
	return b
}

func TestRequestEncryptedIPC(t *testing.T) {
	for _, tt := range []struct {
		behavior string
		want     error
	}{
		{"ok", nil},
		{"read", nil},
		{"old", errUpgrade},
		{"bad", errResponse},
		{"duplicate", errResponse},
		{"changed", errChanged},
	} {
		t.Run(tt.behavior, func(t *testing.T) {
			dir := sandbox(t)
			p := fixtureProfile(t, "firefox", "gecko", os.Getpid())
			path := writeRegistration(t, dir, p)
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			runServer(t, p, tt.behavior)
			command, args := "bx-tab-info", ""
			if tt.behavior == "read" {
				command, args = "bx-tab-read", testReadArgs()
			}
			got, err := Request(context.Background(), p, command, args)
			if !errors.Is(err, tt.want) {
				t.Fatalf("Request error = %v; want %v", err, tt.want)
			}
			if tt.want == nil && string(got) != testReply || tt.want != nil && got != nil {
				t.Fatalf("Request data = %q; error = %v", got, err)
			}
			after, err := os.ReadFile(path)
			if err != nil || tt.behavior != "changed" && !reflect.DeepEqual(before, after) {
				t.Fatalf("Request modified the registration: %v", err)
			}
		})
	}
}

func TestRequestSilentHostObeysDeadline(t *testing.T) {
	dir := sandbox(t)
	p := fixtureProfile(t, "chrome", "chromium", 2000000000)
	writeRegistration(t, dir, p)
	r := runServer(t, p, "silent")
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	start := time.Now()
	got, err := Request(ctx, p, "bx-tab-info", "")
	if got != nil || !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 2*time.Second {
		t.Fatalf("Request with silent host = %q, %v, elapsed %v", got, err, time.Since(start))
	}
	if msg, err := r.ReadString('\n'); err != nil || msg != "received\n" {
		t.Fatalf("host never got the request: %q, %v", msg, err)
	}
	if msg, err := r.ReadString('\n'); err != nil || msg != "disconnected\n" {
		t.Fatalf("client socket was not closed on deadline: %q, %v", msg, err)
	}
}

func TestHelperOutputCapAppliesToIOCopy(t *testing.T) {
	var output cappedBuffer
	const cap = maxReplyBytes + 1024
	input := struct{ io.Reader }{strings.NewReader(strings.Repeat("x", cap+1))}
	n, err := io.Copy(&output, input)
	if !errors.Is(err, errResponse) || !output.overflow || n > cap || output.buf.Len() > cap {
		t.Fatalf("uncapped helper output: copied %d bytes, buffered %d, error %v", n, output.buf.Len(), err)
	}
}

func TestRequestRefusesOtherCommandsAndMalformedArgs(t *testing.T) {
	for _, test := range []struct {
		command, args string
		want          error
	}{
		{"close-tabs", "", errCommand},
		{"bx-tab-list", "{}", errArgs},
		{"bx-tab-info", "null", errArgs},
		{"bx-tab-read", `{"windowId":1,"id":"10","key":"not-a-key"}`, errArgs},
		{"bx-tab-read", strings.Replace(testReadArgs(), `"0"`, `"00"`, 1), errArgs},
	} {
		got, err := Request(context.Background(), profiles.Profile{}, test.command, test.args)
		if got != nil || !errors.Is(err, test.want) {
			t.Errorf("Request(%s) = %q, %v; want %v", test.command, got, err, test.want)
		}
	}
}
