package core

import "testing"

func TestParseTabReference(t *testing.T) {
	windowID, tabID, err := parseTabReference("12:34")
	if err != nil {
		t.Fatal(err)
	}
	if windowID != 12 || tabID != 34 {
		t.Fatalf("got %d:%d, want 12:34", windowID, tabID)
	}
	for _, reference := range []string{"12", "12:34:56", "x:34", "12:-1"} {
		if _, _, err := parseTabReference(reference); err == nil {
			t.Errorf("expected invalid reference %q to fail", reference)
		}
	}
}

func TestDecodeTabContent(t *testing.T) {
	content, err := decodeTabContent([]byte(`{"data":{"title":"Chapter","url":"https://example.test/chapter","text":"Rendered chapter"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if content.Title != "Chapter" || content.URL != "https://example.test/chapter" || content.Text != "Rendered chapter" {
		t.Fatalf("unexpected decoded content: %#v", content)
	}
}

func TestDecodeRestrictedPageError(t *testing.T) {
	_, err := decodeTabContent([]byte(`{"data":"[Error] cannot read content from restricted page: about:preferences"}`))
	if err == nil || err.Error() != "[Error] cannot read content from restricted page: about:preferences" {
		t.Fatalf("got error %v, want restricted-page error", err)
	}
}
