package core

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/egovelox/mozeidon/browser/core/models"
)

type tabImageEntry struct {
	URL           string `json:"url"`
	SourceURL     string `json:"sourceUrl"`
	Alt           string `json:"alt"`
	NaturalWidth  int    `json:"naturalWidth"`
	NaturalHeight int    `json:"naturalHeight"`
	Order         int    `json:"order"`
	PathUsed      string `json:"pathUsed"`
	Refetched     bool   `json:"refetched"`
	SizeBytes     int64  `json:"sizeBytes"`
	MIMEType      string `json:"mimeType"`
	Error         string `json:"error,omitempty"`
	Filtered      bool   `json:"filtered,omitempty"`
	Chunks        int    `json:"chunks"`

	File   string `json:"file,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
	Size   int64  `json:"size,omitempty"`
}

type tabImagesResult struct {
	Kind     string          `json:"kind"`
	PageURL  string          `json:"pageUrl"`
	Title    string          `json:"title"`
	MinSize  int             `json:"minSize"`
	ListOnly bool            `json:"listOnly"`
	Images   []tabImageEntry `json:"images"`
}

type tabImageChunk struct {
	Kind       string `json:"kind"`
	Index      int    `json:"index"`
	ChunkIndex int    `json:"chunkIndex"`
	Data       string `json:"data"`
}

type tabImageManifest struct {
	PageURL string          `json:"page_url"`
	Title   string          `json:"title"`
	MinSize int             `json:"min_size"`
	Images  []tabImageEntry `json:"images"`
}

func (entry tabImageEntry) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		URL           string `json:"url"`
		SourceURL     string `json:"source_url"`
		Alt           string `json:"alt"`
		NaturalWidth  int    `json:"natural_width"`
		NaturalHeight int    `json:"natural_height"`
		Order         int    `json:"order"`
		Size          int64  `json:"size"`
		SHA256        string `json:"sha256,omitempty"`
		File          string `json:"file,omitempty"`
		PathUsed      string `json:"path_used"`
		Refetched     bool   `json:"refetched"`
		MIMEType      string `json:"mime_type,omitempty"`
		Error         string `json:"error,omitempty"`
		Filtered      bool   `json:"filtered,omitempty"`
	}{
		URL:           entry.URL,
		SourceURL:     entry.SourceURL,
		Alt:           entry.Alt,
		NaturalWidth:  entry.NaturalWidth,
		NaturalHeight: entry.NaturalHeight,
		Order:         entry.Order,
		Size:          entry.Size,
		SHA256:        entry.SHA256,
		File:          entry.File,
		PathUsed:      entry.PathUsed,
		Refetched:     entry.Refetched,
		MIMEType:      entry.MIMEType,
		Error:         entry.Error,
		Filtered:      entry.Filtered,
	})
}

func (a *App) TabsImagesArm(reference string) {
	windowID, tabID, err := parseTabReference(reference)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	found := false
	for response := range a.browser.Send(models.Command{
		Command: "arm-tab-image-capture",
		Args:    fmt.Sprintf("%d:%d", windowID, tabID),
	}) {
		result, err := decodeTabAction(response.Data)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		fmt.Println(string(result))
		found = true
	}
	if !found {
		PrintError("browser returned no image capture status")
		os.Exit(1)
	}
}

func (a *App) TabsImages(reference, outDir string, listOnly bool, minSize int, allowRefetch bool) {
	windowID, tabID, err := parseTabReference(reference)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	if minSize < 0 {
		PrintError("min-size must be non-negative")
		os.Exit(1)
	}
	if !listOnly && strings.TrimSpace(outDir) == "" {
		outDir = "tab-images"
	}
	args := fmt.Sprintf("%d:%d:%t:%d:%t", windowID, tabID, listOnly, minSize, allowRefetch)
	var result tabImagesResult
	chunks := map[int]map[int][]byte{}
	found := false
	for response := range a.browser.Send(models.Command{Command: "get-tab-images", Args: args}) {
		payload, err := decodeTabAction(response.Data)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		var envelope struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(payload, &envelope); err != nil {
			PrintError(fmt.Sprintf("could not read browser image response: %v", err))
			os.Exit(1)
		}
		switch envelope.Kind {
		case "image-results":
			if err := json.Unmarshal(payload, &result); err != nil {
				PrintError(fmt.Sprintf("could not read browser image inventory: %v", err))
				os.Exit(1)
			}
			found = true
		case "image-chunk":
			var chunk tabImageChunk
			if err := json.Unmarshal(payload, &chunk); err != nil {
				PrintError(fmt.Sprintf("could not read image byte chunk: %v", err))
				os.Exit(1)
			}
			decoded, err := base64.StdEncoding.DecodeString(chunk.Data)
			if err != nil {
				PrintError(fmt.Sprintf("browser returned invalid base64 image bytes: %v", err))
				os.Exit(1)
			}
			if chunks[chunk.Index] == nil {
				chunks[chunk.Index] = map[int][]byte{}
			}
			chunks[chunk.Index][chunk.ChunkIndex] = decoded
		default:
			PrintError(fmt.Sprintf("browser returned unknown image response kind %q", envelope.Kind))
			os.Exit(1)
		}
	}
	if !found {
		PrintError("browser returned no image inventory")
		os.Exit(1)
	}
	manifest := tabImageManifest{
		PageURL: result.PageURL,
		Title:   result.Title,
		MinSize: result.MinSize,
		Images:  result.Images,
	}
	if listOnly {
		output, err := json.MarshalIndent(manifest, "", "  ")
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		fmt.Println(string(output))
		return
	}
	if err := os.MkdirAll(outDir, 0755); err != nil {
		PrintError(fmt.Sprintf("could not create output directory: %v", err))
		os.Exit(1)
	}

	failed := 0
	for index := range manifest.Images {
		entry := &manifest.Images[index]
		if entry.Error != "" || entry.Filtered {
			if entry.Error != "" && !entry.Filtered {
				failed++
			}
			continue
		}
		imageBytes, err := assembleImageChunks(chunks[index], entry.Chunks)
		if err != nil {
			entry.Error = err.Error()
			entry.PathUsed = "unavailable"
			failed++
			continue
		}
		digest := sha256.Sum256(imageBytes)
		filename := imageFilename(index, entry.URL, entry.MIMEType, digest)
		fullPath := filepath.Join(outDir, filename)
		if err := os.WriteFile(fullPath, imageBytes, 0644); err != nil {
			entry.Error = fmt.Sprintf("could not write image file: %v", err)
			failed++
			continue
		}
		entry.File = filename
		entry.Size = int64(len(imageBytes))
		entry.SHA256 = hex.EncodeToString(digest[:])
	}
	manifestPath := filepath.Join(outDir, "manifest.json")
	output, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	if err := os.WriteFile(manifestPath, output, 0644); err != nil {
		PrintError(fmt.Sprintf("could not write manifest: %v", err))
		os.Exit(1)
	}
	if failed > 0 {
		fmt.Fprintf(os.Stderr, "Saved image manifest at %s with %d image failure(s).\n", manifestPath, failed)
		PrintError(fmt.Sprintf("%d image(s) could not be saved; see errors in %s", failed, manifestPath))
		os.Exit(1)
	}
	saved := 0
	for _, image := range manifest.Images {
		if image.File != "" {
			saved++
		}
	}
	fmt.Printf("Saved %d image(s) and manifest to %s\n", saved, manifestPath)
}

func assembleImageChunks(chunks map[int][]byte, expected int) ([]byte, error) {
	if expected <= 0 {
		return nil, fmt.Errorf("browser returned no image bytes")
	}
	var output []byte
	for index := 0; index < expected; index++ {
		chunk, ok := chunks[index]
		if !ok {
			return nil, fmt.Errorf("browser omitted image byte chunk %d of %d", index+1, expected)
		}
		output = append(output, chunk...)
	}
	return output, nil
}

var unsafeFilenameChars = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func imageFilename(index int, imageURL, mimeType string, digest [32]byte) string {
	name := "image"
	if parsed, err := urlParse(imageURL); err == nil {
		base := filepath.Base(parsed)
		if base != "." && base != "/" && base != "" {
			name = strings.TrimSuffix(base, filepath.Ext(base))
		}
	}
	name = strings.Trim(unsafeFilenameChars.ReplaceAllString(name, "-"), "-._")
	if name == "" {
		name = "image"
	}
	extension := filepath.Ext(imageURL)
	if strings.Contains(extension, "?") || len(extension) > 8 {
		extension = ""
	}
	if extension == "" {
		switch strings.ToLower(strings.Split(mimeType, ";")[0]) {
		case "image/jpeg":
			extension = ".jpg"
		case "image/png":
			extension = ".png"
		case "image/webp":
			extension = ".webp"
		case "image/gif":
			extension = ".gif"
		case "image/avif":
			extension = ".avif"
		default:
			extension = ".bin"
		}
	}
	return fmt.Sprintf("%03d-%s-%s%s", index+1, name, hex.EncodeToString(digest[:4]), extension)
}

func urlParse(value string) (string, error) {
	parts := strings.SplitN(value, "://", 2)
	if len(parts) != 2 {
		return "", fmt.Errorf("invalid URL")
	}
	pathStart := strings.Index(parts[1], "/")
	if pathStart < 0 {
		return "", nil
	}
	path := strings.SplitN(parts[1][pathStart:], "?", 2)[0]
	return path, nil
}
