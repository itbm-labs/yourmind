package vault

import (
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
)

func (s *Service) seedWelcomeMapsLocked(vaultID string) error {
	now := time.Now().UTC().Format(time.RFC3339)

	welcome := &model.MindMap{
		Version:   model.CurrentSchemaVersion,
		ID:        "map_" + shortID(),
		Title:     "Welcome to YourMind",
		CreatedAt: now,
		UpdatedAt: now,
		Settings:  model.DefaultMapSettings(),
		Root: &model.Node{
			ID:   "root",
			Text: "YourMind",
			Children: []*model.Node{
				{
					ID:   "n_keys",
					Text: "Keyboard First",
					Side: "right",
					Children: []*model.Node{
						{ID: "n_tab", Text: "Tab adds a child"},
						{ID: "n_ret", Text: "Return adds a sibling"},
						{ID: "n_arr", Text: "Arrows navigate the tree"},
						{ID: "n_space", Text: "Space collapses branches"},
					},
				},
				{
					ID:   "n_vault",
					Text: "Local Vaults",
					Side: "left",
					Children: []*model.Node{
						{ID: "n_plain", Text: "Plain .ymind.json files"},
						{ID: "n_folders", Text: "Organise in nested folders"},
						{ID: "n_private", Text: "No AI, no cloud, no sync"},
					},
				},
				{
					ID:   "n_layouts",
					Text: "Six Layouts",
					Side: "right",
					Children: []*model.Node{
						{ID: "n_l1", Text: "Mind map (both sides)"},
						{ID: "n_l2", Text: "Right & Left trees"},
						{ID: "n_l3", Text: "Org chart (down & up)"},
						{ID: "n_l4", Text: "Radial web"},
					},
				},
				{
					ID:   "n_views",
					Text: "Power Views",
					Side: "left",
					Children: []*model.Node{
						{ID: "n_v1", Text: "Live Outline panel"},
						{ID: "n_v2", Text: "Focus branch (Ctrl+.)"},
						{ID: "n_v3", Text: "Command palette (Ctrl+K)"},
						{
							ID:   "n_v4",
							Text: "Node details (Ctrl+Enter)",
							Note: "### Rich node details\n\nAttach **Markdown notes**, reference links, and local files to any node without cluttering your mind map.\n\n- [x] Full Markdown formatting & checklists\n- [x] Clickable web links\n- [ ] Drag & drop local attachments into your vault",
							Links: []model.NodeLink{
								{
									ID:    "lnk_welcome",
									Title: "Markdown Guide",
									URL:   "https://www.markdownguide.org/basic-syntax/",
								},
							},
						},
					},
				},
			},
		},
	}

	welcomeCreated, err := s.createMapLocked(vaultID, "Getting Started", "Welcome to YourMind", welcome)
	if err != nil {
		return err
	}

	roadmap := &model.MindMap{
		Version:   model.CurrentSchemaVersion,
		ID:        "map_" + shortID(),
		Title:     "Project Plan",
		CreatedAt: now,
		UpdatedAt: now,
		Settings: model.MapSettings{
			Layout:     "right-tree",
			LineStyle:  "elbow",
			Theme:      "ocean",
			Font:       "inter",
			Background: "dots",
		},
		Root: &model.Node{
			ID:   "root",
			Text: "Project Plan",
			Children: []*model.Node{
				{
					ID:   "p_goal",
					Text: "Goals",
					Children: []*model.Node{
						{ID: "p_g1", Text: "Define clear scope"},
						{ID: "p_g2", Text: "Keep files portable"},
					},
				},
				{
					ID:   "p_mile",
					Text: "Milestones",
					Children: []*model.Node{
						{ID: "p_m1", Text: "Architecture & prototype"},
						{ID: "p_m2", Text: "User review"},
						{ID: "p_m3", Text: "Release v1.0"},
					},
				},
				{
					ID:   "p_risks",
					Text: "Risks",
					Children: []*model.Node{
						{ID: "p_r1", Text: "Scope creep"},
						{ID: "p_r2", Text: "Missing edge cases"},
					},
				},
			},
		},
	}
	_, _ = s.createMapLocked(vaultID, "Projects", "Project Plan", roadmap)
	// Point last opened map back to the actual Welcome map path.
	s.rememberLastMap(vaultID, welcomeCreated.Path)
	return nil
}
