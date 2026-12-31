//go:build !linux

package tabwire

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/egovelox/mozeidon/profiles"
)

var errUnsupported = errors.New("read-only BX tab IPC currently requires Linux Unix-socket verification")

func Discover() ([]profiles.Profile, error) { return nil, errUnsupported }

func Request(context.Context, profiles.Profile, string, string) (json.RawMessage, error) {
	return nil, errUnsupported
}

func RunHelper() error { return errUnsupported }
