//go:build linux

package tabwire

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/egovelox/mozeidon/profiles"
)

const (
	maxRegistrationBytes = 16 << 10
	flatpakBridge        = "/tmp/mozeidon_config/mozeidon_profiles"
	dirFlags             = syscall.O_RDONLY | syscall.O_DIRECTORY | syscall.O_NOFOLLOW | syscall.O_CLOEXEC
)

var (
	errConfig      = errors.New("cannot read Mozeidon registrations; check the user configuration directory")
	errUntrusted   = errors.New("untrusted Mozeidon registration or socket; check its ownership and file type")
	errInvalid     = errors.New("malformed Mozeidon registration; restart or reinstall the browser integration")
	errDuplicate   = errors.New("ambiguous Mozeidon profile registrations; close duplicate browser instances and retry")
	errStale       = errors.New("Mozeidon registration has no live native host; start the browser and reconnect the Mozeidon add-on")
	errChanged     = errors.New("selected Mozeidon registration or socket changed; discover profiles again")
	errSocketTable = errors.New("cannot verify live Mozeidon Unix listeners; check access to /proc/net/unix")
	uuidPattern    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// fileIdentity records ownership/type, identity and last modification without
// treating atime updates from our own reads as a replacement.
type fileIdentity struct {
	Dev, Ino, Size, Mode, UID uint64
	Mtime, Ctime              syscall.Timespec
}

type endpoint struct {
	Registration, Socket fileIdentity
}

type registration struct {
	profile profiles.Profile
	id      endpoint
}

func identity(s *syscall.Stat_t) fileIdentity {
	return fileIdentity{uint64(s.Dev), uint64(s.Ino), uint64(s.Size), uint64(s.Mode), uint64(s.Uid), s.Mtim, s.Ctim}
}

// Discover finds existing, unambiguous, live native host registrations without
// creating or modifying any registration, probing the server, or searching /tmp.
func Discover() ([]profiles.Profile, error) {
	live, err := registrations(nil)
	if err != nil {
		return nil, err
	}
	out := make([]profiles.Profile, 0, len(live))
	for _, r := range live {
		out = append(out, r.profile)
	}
	return out, nil
}

func resolve(p profiles.Profile) (endpoint, error) {
	if !validProfile(p, p.FileName) {
		return endpoint{}, errInvalid
	}
	live, err := registrations(&p)
	if err != nil {
		return endpoint{}, err
	}
	for _, r := range live {
		if r.profile == p {
			return r.id, nil
		}
	}
	return endpoint{}, errChanged
}

func registrations(wanted *profiles.Profile) ([]registration, error) {
	dir, err := profiles.GetProfileDirectory()
	if err != nil || !filepath.IsAbs(dir) {
		return nil, errConfig
	}
	f, err := openRegistrationDirectory(dir, flatpakBridge)
	if err != nil || f == nil {
		return nil, err
	}
	defer f.Close()
	fd := int(f.Fd())
	entries, err := f.ReadDir(2049)
	if err != nil && !errors.Is(err, io.EOF) || len(entries) > 2048 {
		return nil, errConfig
	}
	var candidates []registration
	byPath := make(map[string]bool)
	matched, anyRegistration := false, false
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		if !e.Type().IsRegular() {
			return nil, errUntrusted
		}
		anyRegistration = true
		r, err := readRegistration(fd, e.Name())
		if err != nil {
			return nil, err
		}
		if wanted != nil && r.profile == *wanted {
			matched = true
		}
		socket, present, err := socketIdentity(r.profile)
		if err != nil {
			return nil, err
		}
		if present {
			r.id.Socket = socket
			candidates = append(candidates, r)
			byPath[socketPath(r.profile)] = false
		}
	}
	if wanted != nil && !matched {
		return nil, errChanged
	}
	if len(byPath) > 0 {
		if err := markListeners(byPath); err != nil {
			return nil, err
		}
	}
	var live []registration
	seen := make(map[string]bool)
	foundWanted := false
	for _, r := range candidates {
		p := r.profile
		if !byPath[socketPath(p)] {
			continue
		}
		// The native host socket is authoritative, not the PID as seen from
		// this namespace. A Flatpak registration can carry an internal PID.
		current, present, err := socketIdentity(p)
		if err != nil {
			return nil, err
		}
		if !present || current != r.id.Socket {
			return nil, errChanged
		}
		// IDs and aliases share a selector namespace. Reject duplicates rather
		// than using rank, registration time, or directory traversal order.
		keys := []string{"selector:" + p.ProfileId, "instance:" + p.InstanceId, "socket:" + p.IpcName}
		if p.ProfileAlias != "" && p.ProfileAlias != p.ProfileId {
			keys = append(keys, "selector:"+p.ProfileAlias)
		}
		for _, key := range keys {
			if seen[key] {
				return nil, errDuplicate
			}
			seen[key] = true
		}
		live = append(live, r)
		foundWanted = foundWanted || (wanted != nil && p == *wanted)
	}
	if (wanted != nil && !foundWanted) || (wanted == nil && len(live) == 0 && anyRegistration) {
		return nil, errStale
	}
	return live, nil
}

// The native host's Flatpak bridge is the only permitted alternate location.
// The argument is fixed by production; tests inject a private synthetic bridge.
func openRegistrationDirectory(dir, bridge string) (*os.File, error) {
	parent, err := openTrustedDirectory(-1, filepath.Dir(dir))
	if errors.Is(err, syscall.ENOENT) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	name := filepath.Base(dir)
	f, err := openTrustedDirectory(int(parent.Fd()), name)
	if errors.Is(err, syscall.ENOENT) {
		return nil, nil
	}
	if !errors.Is(err, errUntrusted) {
		return f, err
	}
	// Anchor readlink and lstat to the opened, trusted config parent rather
	// than looking up the user-supplied absolute path a second time.
	link := filepath.Join("/proc/self/fd", strconv.Itoa(int(parent.Fd())), name)
	before, err := os.Lstat(link)
	if err != nil || before.Mode()&os.ModeSymlink == 0 || !trusted(before, false) {
		return nil, errUntrusted
	}
	target, err := os.Readlink(link)
	if err != nil || target != bridge {
		return nil, errUntrusted
	}
	bridgeParent, err := openTrustedDirectory(-1, filepath.Dir(bridge))
	if err != nil {
		return nil, errUntrusted
	}
	defer bridgeParent.Close()
	f, err = openTrustedDirectory(int(bridgeParent.Fd()), filepath.Base(bridge))
	if err != nil {
		return nil, errUntrusted
	}
	after, err := os.Lstat(link)
	if err != nil || identity(before.Sys().(*syscall.Stat_t)) != identity(after.Sys().(*syscall.Stat_t)) {
		f.Close()
		return nil, errChanged
	}
	return f, nil
}

func openTrustedDirectory(parent int, path string) (*os.File, error) {
	fd, err := syscall.Openat(parent, path, dirFlags, 0)
	if errors.Is(err, syscall.ENOENT) {
		return nil, err
	}
	if errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.ENOTDIR) || errors.Is(err, syscall.EACCES) {
		return nil, errUntrusted
	}
	if err != nil {
		return nil, errConfig
	}
	f := os.NewFile(uintptr(fd), "Mozeidon directory")
	info, err := f.Stat()
	if err != nil || !trusted(info, true) {
		f.Close()
		return nil, errUntrusted
	}
	return f, nil
}

func readRegistration(dirfd int, name string) (registration, error) {
	fd, err := syscall.Openat(dirfd, name, syscall.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if errors.Is(err, syscall.ENOENT) {
		return registration{}, errChanged
	}
	if errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.ENXIO) || errors.Is(err, syscall.EACCES) {
		return registration{}, errUntrusted
	}
	if err != nil {
		return registration{}, errConfig
	}
	f := os.NewFile(uintptr(fd), "Mozeidon registration")
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return registration{}, errConfig
	}
	if !info.Mode().IsRegular() || !trusted(info, true) || info.Sys().(*syscall.Stat_t).Nlink != 1 {
		return registration{}, errUntrusted
	}
	if info.Size() > maxRegistrationBytes {
		return registration{}, errInvalid
	}
	b, err := io.ReadAll(io.LimitReader(f, maxRegistrationBytes+1))
	if err != nil {
		return registration{}, errConfig
	}
	if len(b) > maxRegistrationBytes {
		return registration{}, errInvalid
	}
	before := identity(info.Sys().(*syscall.Stat_t))
	info, err = f.Stat()
	if err != nil || before != identity(info.Sys().(*syscall.Stat_t)) {
		return registration{}, errChanged
	}
	var p profiles.Profile
	if _, err := jsonObject(b); err != nil || json.Unmarshal(b, &p) != nil || !validProfile(p, name) {
		return registration{}, errInvalid
	}
	return registration{profile: p, id: endpoint{Registration: before}}, nil
}

func validProfile(p profiles.Profile, name string) bool {
	if p.Pid <= 0 || p.Pid > 1<<31-1 || !uuidPattern.MatchString(p.ProfileId) || !uuidPattern.MatchString(p.InstanceId) ||
		(strings.ToLower(p.BrowserEngine) != "gecko" && strings.ToLower(p.BrowserEngine) != "chromium") ||
		strings.TrimSpace(p.BrowserName) == "" || strings.EqualFold(p.BrowserName, "unknown") {
		return false
	}
	pid := strconv.Itoa(p.Pid)
	if p.IpcName != "mozeidon_native_app_"+pid+"_"+p.ProfileId[:8] || p.FileName != name ||
		filepath.Base(name) != name || !strings.HasPrefix(name, pid+"_") || !strings.HasSuffix(name, "_"+p.ProfileId[:8]+".json") {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, p.RegisteredAt)
	return err == nil
}

func trusted(info os.FileInfo, filePermissions bool) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Geteuid() && (!filePermissions || info.Mode().Perm()&0022 == 0)
}

func socketPath(p profiles.Profile) string { return "/tmp/" + p.IpcName + ".sock" }

func socketIdentity(p profiles.Profile) (fileIdentity, bool, error) {
	info, err := os.Lstat(socketPath(p))
	if os.IsNotExist(err) {
		return fileIdentity{}, false, nil
	}
	if err != nil || info.Mode()&os.ModeSocket == 0 || !trusted(info, false) {
		return fileIdentity{}, false, errUntrusted
	}
	return identity(info.Sys().(*syscall.Stat_t)), true, nil
}

// Check only socket paths already selected by trusted registrations. Linux
// leaves pathname sockets behind after an unclean close; lstat alone would
// report them as alive. A probe connection would interfere with the library's
// single-client handshake, so use kernel listener metadata without connecting.
func markListeners(paths map[string]bool) error {
	f, err := os.Open("/proc/net/unix")
	if err != nil {
		return errSocketTable
	}
	defer f.Close()
	remaining := len(paths)
	s := bufio.NewScanner(f)
	for s.Scan() {
		fields := strings.Fields(s.Text())
		if len(fields) != 8 || fields[3] != "00010000" || fields[4] != "0001" || fields[5] != "01" {
			continue
		}
		if found, tracked := paths[fields[7]]; tracked && !found {
			paths[fields[7]] = true
			remaining--
			if remaining == 0 {
				return nil
			}
		}
	}
	if s.Err() != nil {
		return errSocketTable
	}
	return nil
}
