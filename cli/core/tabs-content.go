package core

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/egovelox/mozeidon/browser/core/models"
)

type TabContent struct {
	Title string `json:"title"`
	URL   string `json:"url"`
	Text  string `json:"text"`
}

func parseTabReference(reference string) (int64, int64, error) {
	parts := strings.Split(reference, ":")
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("tab reference must have the form <windowId>:<tabId>")
	}
	windowID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || windowID < 0 {
		return 0, 0, fmt.Errorf("invalid window id %q", parts[0])
	}
	tabID, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || tabID < 0 {
		return 0, 0, fmt.Errorf("invalid tab id %q", parts[1])
	}
	return windowID, tabID, nil
}

func decodeTabContent(data []byte) (TabContent, error) {
	var response struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return TabContent{}, err
	}
	if len(response.Data) == 0 {
		return TabContent{}, fmt.Errorf("browser returned no tab content")
	}
	var runtimeError string
	if err := json.Unmarshal(response.Data, &runtimeError); err == nil && strings.HasPrefix(runtimeError, "[Error]") {
		return TabContent{}, fmt.Errorf("%s", runtimeError)
	}
	var content TabContent
	if err := json.Unmarshal(response.Data, &content); err != nil {
		return TabContent{}, err
	}
	return content, nil
}

func (a *App) TabsContent(reference, format string) {
	windowID, tabID, err := parseTabReference(reference)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	if format != "text" && format != "html" {
		PrintError("format must be text or html")
		os.Exit(1)
	}

	args := fmt.Sprintf("%d:%d:%s", windowID, tabID, format)
	var response TabContent
	found := false
	for result := range a.browser.Send(models.Command{Command: "get-tab-content", Args: args}) {
		content, err := decodeTabContent(result.Data)
		if err != nil {
			PrintError(err.Error())
			os.Exit(1)
		}
		response = content
		found = true
	}
	if !found {
		PrintError("browser returned no tab content")
		os.Exit(1)
	}
	output, err := json.Marshal(response)
	if err != nil {
		PrintError(err.Error())
		os.Exit(1)
	}
	fmt.Println(string(output))
}
