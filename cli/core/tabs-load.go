package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/egovelox/mozeidon/browser/core/models"
)

func decodeTabAction(data []byte) (json.RawMessage, error) {
	var response struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return nil, err
	}
	if len(response.Data) == 0 {
		return nil, fmt.Errorf("browser returned no tab result")
	}
	var runtimeError string
	if err := json.Unmarshal(response.Data, &runtimeError); err == nil && strings.HasPrefix(runtimeError, "[Error]") {
		return nil, fmt.Errorf("%s", runtimeError)
	}
	return response.Data, nil
}

func (a *App) TabsLoad(reference string, wait bool, timeout time.Duration, reload bool) {
	windowID, tabID, err := parseTabReference(reference)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	if wait && timeout <= 0 {
		PrintError("timeout must be greater than zero")
		os.Exit(1)
	}
	args := fmt.Sprintf("%d:%d:%t:%d:%t", windowID, tabID, wait, timeout.Milliseconds(), reload)
	var result json.RawMessage
	found := false
	for response := range a.browser.Send(models.Command{Command: "load-tab", Args: args}) {
		result, err = decodeTabAction(response.Data)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		found = true
	}
	if !found {
		PrintError("browser returned no tab result")
		os.Exit(1)
	}
	fmt.Println(string(result))
}

func parseScreenshotResult(data []byte) (string, []byte, error) {
	var response struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return "", nil, err
	}
	if len(response.Data) == 0 {
		return "", nil, fmt.Errorf("browser returned no screenshot")
	}
	var runtimeError string
	if err := json.Unmarshal(response.Data, &runtimeError); err == nil && strings.HasPrefix(runtimeError, "[Error]") {
		return "", nil, fmt.Errorf("%s", runtimeError)
	}
	var screenshot struct {
		MIMEType string `json:"mimeType"`
		Data     string `json:"data"`
	}
	if err := json.Unmarshal(response.Data, &screenshot); err != nil {
		return "", nil, err
	}
	if screenshot.MIMEType != "image/png" {
		return "", nil, fmt.Errorf("browser returned unsupported screenshot type %q", screenshot.MIMEType)
	}
	return screenshot.MIMEType, []byte(screenshot.Data), nil
}

func parsePNGDimensionsAndBlankness(data []byte) (int, int, error) {
	decodedImage, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return 0, 0, fmt.Errorf("browser returned an invalid PNG: %w", err)
	}
	bounds := decodedImage.Bounds()
	if bounds.Empty() {
		return 0, 0, fmt.Errorf("browser returned an empty PNG")
	}
	firstR, firstG, firstB, firstA := decodedImage.At(bounds.Min.X, bounds.Min.Y).RGBA()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := decodedImage.At(x, y).RGBA()
			if r != firstR || g != firstG || b != firstB || a != firstA {
				return bounds.Dx(), bounds.Dy(), nil
			}
		}
	}
	return 0, 0, fmt.Errorf("captured PNG is blank (all pixels are identical); Firefox may not render inactive tabs")
}

func (a *App) TabsScreenshot(reference, out string) {
	windowID, tabID, err := parseTabReference(reference)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	if strings.TrimSpace(out) == "" {
		PrintError("output path is required")
		os.Exit(1)
	}
	args := strconv.FormatInt(windowID, 10) + ":" + strconv.FormatInt(tabID, 10)
	found := false
	for response := range a.browser.Send(models.Command{Command: "screenshot-tab", Args: args}) {
		var warmupResponse struct {
			Data struct {
				Warmup string `json:"warmup"`
			} `json:"data"`
		}
		_ = json.Unmarshal(response.Data, &warmupResponse)
		mimeType, encoded, err := parseScreenshotResult(response.Data)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		if mimeType != "image/png" {
			PrintError(fmt.Sprintf("browser returned unsupported screenshot type %q", mimeType))
			os.Exit(1)
		}
		decoded := make([]byte, base64.StdEncoding.DecodedLen(len(encoded)))
		written, err := base64.StdEncoding.Decode(decoded, encoded)
		if err != nil {
			PrintError(fmt.Sprintf("browser returned invalid base64 screenshot: %v", err))
			os.Exit(1)
		}
		decoded = decoded[:written]
		width, height, err := parsePNGDimensionsAndBlankness(decoded)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		if err := os.WriteFile(out, decoded, 0644); err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		fmt.Printf("Saved %s (%dx%d; warmup: %s)\n", out, width, height, warmupResponse.Data.Warmup)
		found = true
	}
	if !found {
		PrintError("browser returned no screenshot")
		os.Exit(1)
	}
}
