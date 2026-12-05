package core

import (
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"
)

func TestAssembleImageChunks(t *testing.T) {
	got, err := assembleImageChunks(map[int][]byte{0: []byte("ab"), 1: []byte("cd")}, 2)
	if err != nil || string(got) != "abcd" {
		t.Fatalf("got %q, %v; want abcd", got, err)
	}
	if _, err := assembleImageChunks(map[int][]byte{0: []byte("ab")}, 2); err == nil {
		t.Fatal("expected missing chunk error")
	}
}

func TestImageFilenameIsSafeAndUnique(t *testing.T) {
	digest := sha256.Sum256([]byte("image bytes"))
	name := imageFilename(0, "https://example.test/a bad.png?x=1", "image/png", digest)
	if strings.Contains(name, "/") || !strings.HasSuffix(name, ".png") {
		t.Fatalf("unexpected image filename %q", name)
	}
}

func TestImageManifestUsesPathUsedAndImageHashes(t *testing.T) {
	image := tabImageEntry{
		URL: "https://example.test/picture.png", SourceURL: "https://example.test/picture.png",
		Alt: "sample", PathUsed: "canvas-reencoded", Refetched: false, Size: 12,
		SHA256: strings.Repeat("a", 64), File: "001-picture.png",
	}
	data, err := json.Marshal(image)
	if err != nil {
		t.Fatal(err)
	}
	var manifest map[string]any
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest["path_used"] != "canvas-reencoded" || manifest["sha256"] != image.SHA256 || manifest["file"] != image.File {
		t.Fatalf("manifest fields missing or incorrect: %s", data)
	}
	if _, exists := manifest["pathUsed"]; exists {
		t.Fatalf("manifest must use path_used: %s", data)
	}
}
