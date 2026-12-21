package vault

import (
	"errors"
	"fmt"
	"math"
	"path"
	"regexp"
	"strings"

	"github.com/itbm-labs/yourmind/internal/model"
)

var hexColorRe = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

func normaliseMindMap(doc model.MindMap, fallbackTitle string, rejectNilRoot bool) (model.MindMap, error) {
	if doc.Version <= 0 {
		doc.Version = model.CurrentSchemaVersion
	}
	normaliseSettings(&doc.Settings)

	if doc.Root == nil {
		if rejectNilRoot {
			return model.MindMap{}, errors.New("map root node is required")
		}
		rootText := strings.TrimSpace(doc.Title)
		if rootText == "" {
			rootText = strings.TrimSpace(fallbackTitle)
		}
		if rootText == "" {
			rootText = "Untitled map"
		}
		doc.Root = &model.Node{
			ID:       "root",
			Text:     rootText,
			Children: []*model.Node{},
		}
	}

	nodeCount := 0
	seenIDs := make(map[string]struct{})
	cleanRoot, err := cloneAndValidateNode(doc.Root, 0, &nodeCount, seenIDs)
	if err != nil {
		return model.MindMap{}, err
	}
	sanitiseNodeLinks(cleanRoot)
	doc.Root = cleanRoot
	doc.Relationships = sanitiseRelationships(doc.Relationships, cleanRoot)
	return doc, nil
}

// sanitiseRelationships validates cross-node relationships against the sanitised node tree:
//   - strips relationships referencing missing nodes or self-loops
//   - assigns unique IDs, trims/caps labels, validates direction and hex colour, clamps curveOffset
func sanitiseRelationships(raw []model.NodeRelationship, root *model.Node) []model.NodeRelationship {
	if len(raw) == 0 || root == nil {
		return nil
	}
	validIDs := make(map[string]struct{})
	var collect func(n *model.Node)
	collect = func(n *model.Node) {
		if n == nil {
			return
		}
		validIDs[n.ID] = struct{}{}
		for _, child := range n.Children {
			collect(child)
		}
	}
	collect(root)

	out := make([]model.NodeRelationship, 0, min(len(raw), maxRelationships))
	seen := make(map[string]struct{}, len(raw))
	for _, rel := range raw {
		if len(out) >= maxRelationships {
			break
		}
		fromID := strings.TrimSpace(rel.FromID)
		toID := strings.TrimSpace(rel.ToID)
		if fromID == "" || toID == "" || fromID == toID {
			continue
		}
		if _, ok := validIDs[fromID]; !ok {
			continue
		}
		if _, ok := validIDs[toID]; !ok {
			continue
		}

		id := strings.TrimSpace(stripControlChars(rel.ID))
		if id == "" {
			id = "rel_" + shortID()
		}
		for _, dup := seen[id]; dup; _, dup = seen[id] {
			id = "rel_" + shortID()
		}
		seen[id] = struct{}{}

		label := strings.TrimSpace(stripControlChars(rel.Label))
		if len(label) > maxRelationshipLabelBytes {
			label = truncateUTF8Bytes(label, maxRelationshipLabelBytes)
		}

		direction := rel.Direction
		switch direction {
		case "", "forward", "backward", "both", "none":
		default:
			direction = "forward"
		}
		if direction == "" {
			direction = "forward"
		}

		color := strings.TrimSpace(rel.Color)
		if color != "" && !hexColorRe.MatchString(color) {
			color = ""
		}

		curveOffset := rel.CurveOffset
		if math.IsNaN(curveOffset) || math.IsInf(curveOffset, 0) {
			curveOffset = 0
		} else if curveOffset > maxRelationshipCurveOffset {
			curveOffset = maxRelationshipCurveOffset
		} else if curveOffset < -maxRelationshipCurveOffset {
			curveOffset = -maxRelationshipCurveOffset
		}
		curveOffset = math.Round(curveOffset*10) / 10

		out = append(out, model.NodeRelationship{
			ID:          id,
			FromID:      fromID,
			ToID:        toID,
			Label:       label,
			Direction:   direction,
			Color:       color,
			CurveOffset: curveOffset,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// sanitiseNodeLinks validates all LinkTo symlink references in root:
//   - resolves transitive chains (a -> b -> c becomes a -> c)
//   - strips links targeting non-existent nodes, the root node, self, or any ancestor
//   - rejects links that would introduce a cycle across parent-child + link edges
//   - clears stored Children on valid link nodes (children mirror the canonical target)
//     and refreshes the cached Text label from the canonical target
func sanitiseNodeLinks(root *model.Node) {
	if root == nil {
		return
	}
	byID := make(map[string]*model.Node)
	order := make([]*model.Node, 0)
	var index func(n *model.Node)
	index = func(n *model.Node) {
		if n == nil {
			return
		}
		byID[n.ID] = n
		order = append(order, n)
		for _, child := range n.Children {
			index(child)
		}
	}
	index(root)

	// Root cannot itself be a linked alias.
	root.LinkTo = ""

	// Snapshot original LinkTo values before clearing so chain resolution sees every link regardless of traversal order.
	origLinks := make(map[string]string)
	for _, n := range order {
		if n.ID != root.ID && n.LinkTo != "" {
			origLinks[n.ID] = n.LinkTo
		}
		n.LinkTo = ""
	}
	if len(origLinks) == 0 {
		return
	}

	// Collect candidate canonical targets, flattening link chains safely.
	rawTargets := make(map[string]string, len(origLinks))
	for _, n := range order {
		start, hasLink := origLinks[n.ID]
		if !hasLink {
			continue
		}
		cur := start
		seen := map[string]struct{}{n.ID: {}}
		for {
			if _, loop := seen[cur]; loop {
				cur = ""
				break
			}
			seen[cur] = struct{}{}
			target, ok := byID[cur]
			if !ok || target.ID == root.ID {
				cur = ""
				break
			}
			next, isLink := origLinks[target.ID]
			if !isLink {
				break
			}
			cur = next
		}
		rawTargets[n.ID] = cur
	}

	// Accept links greedily only when target cannot reach node via children or accepted links.
	var canReach func(fromID, goalID string, visited map[string]struct{}) bool
	canReach = func(fromID, goalID string, visited map[string]struct{}) bool {
		if fromID == goalID {
			return true
		}
		if _, seen := visited[fromID]; seen {
			return false
		}
		visited[fromID] = struct{}{}
		node, ok := byID[fromID]
		if !ok {
			return false
		}
		if node.LinkTo != "" {
			return canReach(node.LinkTo, goalID, visited)
		}
		for _, child := range node.Children {
			if canReach(child.ID, goalID, visited) {
				return true
			}
		}
		return false
	}

	for _, n := range order {
		targetID := rawTargets[n.ID]
		if targetID == "" {
			continue
		}
		target, ok := byID[targetID]
		if !ok || target.ID == n.ID || target.LinkTo != "" {
			continue
		}
		if canReach(target.ID, n.ID, make(map[string]struct{})) {
			continue
		}
		n.LinkTo = target.ID
		n.Text = target.Text
		n.Note = ""
		n.Links = nil
		n.Attachments = nil
		n.Children = nil
	}
}

func normaliseSettings(s *model.MapSettings) {
	defaults := model.DefaultMapSettings()
	switch s.Layout {
	case "mindmap", "right-tree", "left-tree", "org-down", "org-up", "radial":
	default:
		s.Layout = defaults.Layout
	}
	switch s.LineStyle {
	case "curved", "elbow", "straight":
	default:
		s.LineStyle = defaults.LineStyle
	}
	switch s.RelationshipStyle {
	case "ghost", "spotlight", "corridor", "chips":
	default:
		s.RelationshipStyle = defaults.RelationshipStyle
	}
	switch s.Theme {
	case "mint", "ocean", "sunset", "forest", "grape", "mono", "custom":
	default:
		s.Theme = defaults.Theme
	}
	switch s.Font {
	case "inter", "serif", "mono":
	default:
		s.Font = defaults.Font
	}
	switch s.Background {
	case "dots", "grid", "plain":
	default:
		s.Background = defaults.Background
	}

	if len(s.CustomPalette) > 0 {
		filtered := make([]string, 0, min(len(s.CustomPalette), maxCustomPalette))
		for _, c := range s.CustomPalette {
			if hexColorRe.MatchString(c) {
				filtered = append(filtered, c)
				if len(filtered) >= maxCustomPalette {
					break
				}
			}
		}
		if len(filtered) == 0 {
			s.CustomPalette = nil
		} else {
			s.CustomPalette = filtered
		}
	} else {
		s.CustomPalette = nil
	}
}

func cloneAndValidateNode(node *model.Node, depth int, count *int, seenIDs map[string]struct{}) (*model.Node, error) {
	if depth > maxTreeDepth {
		return nil, fmt.Errorf("map exceeds maximum nesting depth of %d", maxTreeDepth)
	}
	*count++
	if *count > maxNodeCount {
		return nil, fmt.Errorf("map exceeds maximum node count of %d", maxNodeCount)
	}

	id := strings.TrimSpace(node.ID)
	if id == "" || strings.Contains(id, "::") {
		if depth == 0 {
			if _, used := seenIDs["root"]; !used {
				id = "root"
			}
		}
		if id == "" || strings.Contains(id, "::") {
			id = nextUniqueNodeID(seenIDs)
		}
	} else if _, dup := seenIDs[id]; dup {
		id = nextUniqueNodeID(seenIDs)
	}
	seenIDs[id] = struct{}{}

	color := node.Color
	if color != "" && !hexColorRe.MatchString(color) {
		color = ""
	}

	side := node.Side
	switch side {
	case "", "left", "right":
	default:
		side = ""
	}

	shape := node.Shape
	switch shape {
	case "", "auto", "pill", "round", "box", "text":
	default:
		shape = ""
	}

	linkTo := strings.TrimSpace(node.LinkTo)
	if depth == 0 || strings.Contains(linkTo, "::") {
		linkTo = ""
	}

	note := sanitiseNodeNote(node.Note)
	links := sanitiseNodeLinksList(node.Links)
	attachments := sanitiseNodeAttachmentsList(node.Attachments)

	var cleanChildren []*model.Node
	if len(node.Children) > 0 {
		cleanChildren = make([]*model.Node, 0, len(node.Children))
		for _, child := range node.Children {
			if child == nil {
				continue
			}
			cleanChild, err := cloneAndValidateNode(child, depth+1, count, seenIDs)
			if err != nil {
				return nil, err
			}
			cleanChildren = append(cleanChildren, cleanChild)
		}
	}
	if depth == 0 && cleanChildren == nil {
		cleanChildren = []*model.Node{}
	}

	return &model.Node{
		ID:          id,
		Text:        node.Text,
		Note:        note,
		Links:       links,
		Attachments: attachments,
		Side:        side,
		Color:       color,
		Shape:       shape,
		Collapsed:   node.Collapsed,
		LinkTo:      linkTo,
		Children:    cleanChildren,
	}, nil
}

func sanitiseNodeNote(raw string) string {
	if raw == "" {
		return ""
	}
	cleaned := strings.ReplaceAll(raw, "\x00", "")
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	if strings.TrimSpace(cleaned) == "" {
		return ""
	}
	if len(cleaned) > maxNodeNoteBytes {
		cleaned = truncateUTF8Bytes(cleaned, maxNodeNoteBytes)
	}
	return cleaned
}

func sanitiseNodeLinksList(raw []model.NodeLink) []model.NodeLink {
	if len(raw) == 0 {
		return nil
	}
	out := make([]model.NodeLink, 0, min(len(raw), maxNodeLinks))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		if len(out) >= maxNodeLinks {
			break
		}
		validURL, err := ValidateExternalURL(item.URL)
		if err != nil {
			continue
		}
		id := strings.TrimSpace(stripControlChars(item.ID))
		if id == "" {
			id = "lnk_" + shortID()
		}
		for _, dup := seen[id]; dup; _, dup = seen[id] {
			id = "lnk_" + shortID()
		}
		seen[id] = struct{}{}

		title := strings.TrimSpace(stripControlChars(item.Title))
		if len(title) > maxLinkTitleBytes {
			title = truncateUTF8Bytes(title, maxLinkTitleBytes)
		}
		out = append(out, model.NodeLink{
			ID:    id,
			URL:   validURL,
			Title: title,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func sanitiseNodeAttachmentsList(raw []model.NodeAttachment) []model.NodeAttachment {
	if len(raw) == 0 {
		return nil
	}
	out := make([]model.NodeAttachment, 0, min(len(raw), maxNodeAttachments))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		if len(out) >= maxNodeAttachments {
			break
		}
		normPath, err := NormaliseAttachmentPath(item.Path)
		if err != nil {
			continue
		}
		id := strings.TrimSpace(stripControlChars(item.ID))
		if id == "" {
			id = "att_" + shortID()
		}
		for _, dup := seen[id]; dup; _, dup = seen[id] {
			id = "att_" + shortID()
		}
		seen[id] = struct{}{}

		name := strings.TrimSpace(stripControlChars(item.Name))
		if name == "" {
			name = path.Base(normPath)
		}
		if len(name) > maxSegmentBytes {
			name = truncateUTF8Bytes(name, maxSegmentBytes)
		}

		mimeType := strings.TrimSpace(stripControlChars(item.MimeType))
		if len(mimeType) > 128 {
			mimeType = truncateUTF8Bytes(mimeType, 128)
		}

		size := item.Size
		if size < 0 {
			size = 0
		}

		addedAt := strings.TrimSpace(stripControlChars(item.AddedAt))
		if len(addedAt) > 64 {
			addedAt = truncateUTF8Bytes(addedAt, 64)
		}

		out = append(out, model.NodeAttachment{
			ID:       id,
			Name:     name,
			Path:     normPath,
			MimeType: mimeType,
			Size:     size,
			AddedAt:  addedAt,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func nextUniqueNodeID(seenIDs map[string]struct{}) string {
	for {
		candidate := "n_" + shortID()
		if _, exists := seenIDs[candidate]; !exists {
			return candidate
		}
	}
}
