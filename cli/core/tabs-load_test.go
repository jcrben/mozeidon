package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestDecodeTabAction(t *testing.T) {
	result, err := decodeTabAction([]byte(`{"data":{"id":34,"windowId":12,"discarded":false,"status":"complete","active":false}}`))
	if err != nil {
		t.Fatal(err)
	}
	if string(result) != `{"id":34,"windowId":12,"discarded":false,"status":"complete","active":false}` {
		t.Fatalf("unexpected result: %s", result)
	}
	if _, err := decodeTabAction([]byte(`{"data":"[Error] timed out"}`)); err == nil || err.Error() != "[Error] timed out" {
		t.Fatalf("expected browser error, got %v", err)
	}
}

func screenshotResponse(t *testing.T, imageBytes []byte) []byte {
	t.Helper()
	response, err := json.Marshal(map[string]any{
		"data": map[string]string{
			"mimeType": "image/png",
			"data":     base64.StdEncoding.EncodeToString(imageBytes),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func pngBytes(t *testing.T, blank bool) []byte {
	t.Helper()
	image := image.NewRGBA(image.Rect(0, 0, 3, 2))
	for y := 0; y < 2; y++ {
		for x := 0; x < 3; x++ {
			pixel := color.RGBA{R: 20, G: 30, B: 40, A: 255}
			if !blank && x == 2 && y == 1 {
				pixel = color.RGBA{R: 200, G: 210, B: 220, A: 255}
			}
			image.SetRGBA(x, y, pixel)
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func TestParseScreenshotResultAndPNG(t *testing.T) {
	encodedPNG := pngBytes(t, false)
	mimeType, encoded, err := parseScreenshotResult(screenshotResponse(t, encodedPNG))
	if err != nil {
		t.Fatal(err)
	}
	if mimeType != "image/png" {
		t.Fatalf("got MIME type %q", mimeType)
	}
	decoded := make([]byte, base64.StdEncoding.DecodedLen(len(encoded)))
	count, err := base64.StdEncoding.Decode(decoded, encoded)
	if err != nil {
		t.Fatal(err)
	}
	width, height, err := parsePNGDimensionsAndBlankness(decoded[:count])
	if err != nil {
		t.Fatal(err)
	}
	if width != 3 || height != 2 {
		t.Fatalf("got dimensions %dx%d, want 3x2", width, height)
	}
}

func TestParseScreenshotRejectsBrowserErrorsAndBlankPNGs(t *testing.T) {
	if _, _, err := parseScreenshotResult([]byte(`{"data":"[Error] Firefox could not capture tab"}`)); err == nil {
		t.Fatal("expected screenshot capture error")
	}
	if _, _, err := parsePNGDimensionsAndBlankness(pngBytes(t, true)); err == nil || err.Error() != "captured PNG is blank (all pixels are identical); Firefox may not render inactive tabs" {
		t.Fatalf("expected blank PNG error, got %v", err)
	}
	if _, _, err := parsePNGDimensionsAndBlankness([]byte("not a PNG")); err == nil {
		t.Fatal("expected invalid PNG to fail")
	}
}
