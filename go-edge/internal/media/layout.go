package media

import (
	"encoding/json"
	"regexp"
)

var (
	blockIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
	allowedSpans   = map[string]map[int]bool{
		"bio":            {4: true, 6: true, 8: true, 12: true},
		"quote":          {4: true, 6: true, 12: true},
		"featured_photo": {12: true},
		"photo_wall":     {6: true, 8: true, 12: true},
		"gallery_link":   {3: true, 4: true, 6: true, 12: true},
		"links":          {3: true, 4: true, 6: true},
		"stats":          {3: true, 4: true, 6: true, 12: true},
		"html_block":     {12: true},
	}
)

// CollectPublishedMediaKeys validates published_blocks structure and collects
// all authorized object keys referenced by featured_photo, photo_wall, and
// theme.background_key, mirroring backend/app/services/profile_layout.py.
func CollectPublishedMediaKeys(publishedBlocksJSON, themeJSON []byte, maxBlocks int) (map[string]struct{}, bool) {
	if len(publishedBlocksJSON) == 0 {
		return nil, false
	}
	var rawBlocks []map[string]any
	if err := json.Unmarshal(publishedBlocksJSON, &rawBlocks); err != nil {
		return nil, false
	}
	if maxBlocks > 0 && len(rawBlocks) > maxBlocks {
		return nil, false
	}

	keys := make(map[string]struct{})
	seenIDs := make(map[string]struct{}, len(rawBlocks))

	for _, item := range rawBlocks {
		if item == nil {
			return nil, false
		}
		blockID, ok := item["id"].(string)
		if !ok || !blockIDPattern.MatchString(blockID) {
			return nil, false
		}
		if _, dup := seenIDs[blockID]; dup {
			return nil, false
		}
		seenIDs[blockID] = struct{}{}

		blockType, ok := item["type"].(string)
		if !ok {
			return nil, false
		}
		spans, allowed := allowedSpans[blockType]
		if !allowed {
			return nil, false
		}
		spanVal, ok := asStrictInt(item["span"])
		if !ok || !spans[spanVal] {
			return nil, false
		}

		props, ok := item["props"].(map[string]any)
		if !ok || props == nil {
			return nil, false
		}

		switch blockType {
		case "featured_photo":
			if k, ok := props["object_key"].(string); ok && k != "" {
				keys[k] = struct{}{}
			} else {
				return nil, false
			}
		case "photo_wall":
			rawList, ok := props["object_keys"].([]any)
			if !ok || len(rawList) == 0 || len(rawList) > 12 {
				return nil, false
			}
			for _, elem := range rawList {
				k, ok := elem.(string)
				if !ok || k == "" {
					return nil, false
				}
				keys[k] = struct{}{}
			}
		}
	}

	if len(themeJSON) > 0 {
		var theme map[string]any
		if err := json.Unmarshal(themeJSON, &theme); err == nil && theme != nil {
			if bgKey, ok := theme["background_key"].(string); ok && bgKey != "" {
				keys[bgKey] = struct{}{}
			}
		}
	}

	return keys, true
}

func asStrictInt(v any) (int, bool) {
	f, ok := v.(float64)
	if !ok {
		return 0, false
	}
	i := int(f)
	if float64(i) != f {
		return 0, false
	}
	return i, true
}
