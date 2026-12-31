//go:build linux

package tabwire

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/egovelox/mozeidon/browser/core/models"
	"github.com/egovelox/mozeidon/profiles"
	"github.com/james-barrow/golang-ipc"
)

const (
	helperVerb      = "__bx_tabwire"
	requestTimeout  = 8 * time.Second
	maxHelperInput  = 128 << 10
	maxReplyBytes   = 8 << 20
	maxArgumentSize = 1024
)

var (
	errArgs     = errors.New("invalid arguments for the read-only Mozeidon tab command")
	errCommand  = errors.New("unsupported read-only Mozeidon tab command")
	errConnect  = errors.New("cannot establish encrypted IPC with the Mozeidon native host; reconnect the browser add-on")
	errExchange = errors.New("Mozeidon native host disconnected before completing the tab request; reconnect the browser add-on")
	errUpgrade  = errors.New("Mozeidon returned no tab response; upgrade the browser add-on to a build with BX tab support")
	errResponse = errors.New("invalid or oversized Mozeidon tab response; check that the browser add-on supports BX tab protocol v1")
	errHelper   = errors.New("Mozeidon tab IPC helper failed; check that the installed CLI and native host support BX tabs")
	tabKey      = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type helperInput struct {
	Profile profiles.Profile `json:"profile"`
	Target  endpoint         `json:"target"`
	Command string           `json:"command"`
	Args    string           `json:"args"`
}

type helperOutput struct {
	Code string          `json:"code,omitempty"`
	Data json.RawMessage `json:"data,omitempty"`
}

// The subprocess may return only fixed codes from this table, never a server
// error string, filename, profile label, URL, or other sensitive value.
var helperErrors = map[string]error{
	"config":     errConfig,
	"untrusted":  errUntrusted,
	"invalid":    errInvalid,
	"duplicate":  errDuplicate,
	"stale":      errStale,
	"changed":    errChanged,
	"listeners":  errSocketTable,
	"connect":    errConnect,
	"disconnect": errExchange,
	"upgrade":    errUpgrade,
	"response":   errResponse,
}

// Request sends only supported read-only tab commands to an exact registered
// native host. The pinned library's Read can block indefinitely and its Close
// is not a cancellation API. The helper process owns the client so a deadline
// closes every IPC goroutine and descriptor, even during a stalled handshake.
func Request(ctx context.Context, p profiles.Profile, command string, args string) (json.RawMessage, error) {
	if err := validateCommand(command, args); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	if ctx.Err() != nil {
		return nil, requestContextError(ctx.Err())
	}
	target, err := resolve(p)
	if err != nil {
		return nil, err
	}
	input, err := json.Marshal(helperInput{p, target, command, args})
	if err != nil || len(input) > maxHelperInput {
		return nil, errInvalid
	}
	executable, err := os.Executable()
	if err != nil {
		return nil, errHelper
	}
	cmd := exec.CommandContext(ctx, executable, helperVerb)
	cmd.Stdin = bytes.NewReader(input)
	var stdout cappedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = io.Discard
	cmd.WaitDelay = 250 * time.Millisecond
	runErr := cmd.Run()
	if ctx.Err() != nil {
		return nil, requestContextError(ctx.Err())
	}
	if err := revalidate(p, target); err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, requestContextError(ctx.Err())
	}
	if stdout.overflow {
		return nil, errResponse
	}
	if runErr != nil {
		return nil, errHelper
	}
	var result helperOutput
	if json.Unmarshal(stdout.buf.Bytes(), &result) != nil {
		return nil, errHelper
	}
	if result.Code != "" && len(result.Data) == 0 {
		if safeErr, ok := helperErrors[result.Code]; ok {
			return nil, safeErr
		}
		return nil, errHelper
	}
	if result.Code != "" || !validVersionedObject(result.Data) {
		return nil, errResponse
	}
	return result.Data, nil
}

func requestContextError(err error) error {
	if errors.Is(err, context.Canceled) {
		return fmt.Errorf("Mozeidon tab request canceled: %w", err)
	}
	return fmt.Errorf("Mozeidon did not complete the tab request before its deadline; check the native host and upgrade the add-on if needed: %w", err)
}

type cappedBuffer struct {
	buf      bytes.Buffer
	overflow bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if len(p) > maxReplyBytes+1024-b.buf.Len() {
		b.overflow = true
		return 0, errResponse
	}
	return b.buf.Write(p)
}

// RunHelper serves one internal subprocess invocation. Its caller must exit
// immediately afterward so the stock library's uninterruptible client cannot
// survive the request. Malformed input never results in a socket connection.
func RunHelper() error {
	data, err := io.ReadAll(io.LimitReader(os.Stdin, maxHelperInput+1))
	var in helperInput
	if err != nil || len(data) > maxHelperInput || json.Unmarshal(data, &in) != nil || validateCommand(in.Command, in.Args) != nil {
		return errHelper
	}
	reply, err := exchange(in)
	if err == nil {
		return writeHelperOutput(helperOutput{Data: reply})
	}
	for code, known := range helperErrors {
		if err == known {
			return writeHelperOutput(helperOutput{Code: code})
		}
	}
	return errHelper
}

func writeHelperOutput(result helperOutput) error {
	// The reply has already been validated. Write it as raw JSON without
	// re-encoding, preserving the response object's original bytes.
	if len(result.Data) != 0 {
		if _, err := io.WriteString(os.Stdout, `{"data":`); err != nil {
			return errHelper
		}
		if _, err := os.Stdout.Write(result.Data); err != nil {
			return errHelper
		}
		if _, err := io.WriteString(os.Stdout, "}\n"); err != nil {
			return errHelper
		}
		return nil
	}
	if json.NewEncoder(os.Stdout).Encode(result) != nil {
		return errHelper
	}
	return nil
}

func revalidate(p profiles.Profile, target endpoint) error {
	current, err := resolve(p)
	if err != nil {
		return err
	}
	if current != target {
		return errChanged
	}
	return nil
}

func exchange(in helperInput) (json.RawMessage, error) {
	if err := revalidate(in.Profile, in.Target); err != nil {
		return nil, err
	}
	client, err := ipc.StartClient(in.Profile.IpcName, &ipc.ClientConfig{Encryption: true, Timeout: 2, RetryTimer: 1})
	if err != nil {
		return nil, errConnect
	}
	for _, status := range []string{"Connecting", "Connected"} {
		message, err := client.Read()
		if err != nil || message == nil || message.MsgType != -1 || message.Status != status {
			return nil, errConnect
		}
	}
	if err := revalidate(in.Profile, in.Target); err != nil {
		return nil, err
	}
	cmd, err := json.Marshal(models.Command{Command: in.Command, Args: in.Args})
	if err != nil || client.Write(1, cmd) != nil {
		return nil, errExchange
	}
	var response json.RawMessage
	for {
		message, err := client.Read()
		if err != nil || message == nil || message.MsgType <= 0 {
			return nil, errExchange
		}
		if len(message.Data) > maxReplyBytes {
			return nil, errResponse
		}
		obj, err := jsonObject(message.Data)
		if err != nil || len(obj) != 1 {
			return nil, errResponse
		}
		data := obj["data"]
		if string(data) == `"end"` {
			if err := revalidate(in.Profile, in.Target); err != nil {
				return nil, err
			}
			if response == nil {
				return nil, errUpgrade
			}
			return response, nil
		}
		if response != nil || !validVersionedObject(data) {
			return nil, errResponse
		}
		response = data
	}
}

func validateCommand(command, args string) error {
	switch command {
	case "bx-tab-info", "bx-tab-list":
		if args != "" {
			return errArgs
		}
	case "bx-tab-read":
		if len(args) > maxArgumentSize {
			return errArgs
		}
		obj, err := jsonObject([]byte(args))
		if err != nil || len(obj) != 3 {
			return errArgs
		}
		var id, key string
		if !canonicalDecimal(string(obj["windowId"])) ||
			json.Unmarshal(obj["id"], &id) != nil || !canonicalDecimal(id) ||
			json.Unmarshal(obj["key"], &key) != nil || !tabKey.MatchString(key) {
			return errArgs
		}
	default:
		return errCommand
	}
	return nil
}

func canonicalDecimal(s string) bool {
	// Browser IDs are nonnegative integers represented without alternate
	// encodings (sign, exponents, leading zeros, or unsafe JS integers).
	if len(s) == 0 || strings.ContainsAny(s, "+-") || len(s) > 1 && s[0] == '0' {
		return false
	}
	_, err := strconv.ParseUint(s, 10, 53)
	return err == nil
}

func validVersionedObject(data []byte) bool {
	obj, err := jsonObject(data)
	return err == nil && string(obj["v"]) == "1"
}

// jsonObject accepts exactly one object and rejects duplicate keys instead of
// letting encoding/json silently pick the last value of an identity field.
func jsonObject(data []byte) (map[string]json.RawMessage, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return nil, errResponse
	}
	obj := make(map[string]json.RawMessage)
	folded := make(map[string]bool)
	for d.More() {
		token, err := d.Token()
		key, ok := token.(string)
		normalized := strings.ToLower(key)
		if err != nil || !ok || folded[normalized] {
			return nil, errResponse
		}
		var raw json.RawMessage
		if err := d.Decode(&raw); err != nil {
			return nil, errResponse
		}
		obj[key] = raw
		folded[normalized] = true
	}
	if end, err := d.Token(); err != nil || end != json.Delim('}') {
		return nil, errResponse
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errResponse
	}
	return obj, nil
}
