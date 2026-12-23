package main

import (
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/vault"
)

func TestOpenAcknowledgementsNeedsRuntime(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	if err := NewApp(vault.NewService(store)).OpenAcknowledgements(); !errors.Is(err, errRuntimeNotReady) {
		t.Fatalf("OpenAcknowledgements before the runtime starts = %v, want %v", err, errRuntimeNotReady)
	}
}

func TestAcknowledgementsWindowOptions(t *testing.T) {
	light := acknowledgementsWindowOptions("light", false)
	if light.Name != acknowledgementsWindowName || light.Title != acknowledgementsLabel {
		t.Errorf("name %q, title %q", light.Name, light.Title)
	}
	if light.URL != "/acknowledgements.html?mode=light" {
		t.Errorf("URL = %q", light.URL)
	}
	dark := acknowledgementsWindowOptions("system", true)
	if dark.URL != "/acknowledgements.html?mode=system" {
		t.Errorf("URL = %q", dark.URL)
	}
	if dark.BackgroundColour == light.BackgroundColour {
		t.Error("dark and light windows have the same background")
	}
}

// TestCreditsNameTheMenuItem checks the text that the macOS About panel shows. RTF writes ▸ as \u9656?.
func TestCreditsNameTheMenuItem(t *testing.T) {
	data, err := os.ReadFile("build/darwin/Credits.rtf")
	if err != nil {
		t.Fatal(err)
	}
	if want := `YourMind \u9656? ` + acknowledgementsLabel; !strings.Contains(string(data), want) {
		t.Errorf("Credits.rtf does not name the menu item as %q", want)
	}
}
