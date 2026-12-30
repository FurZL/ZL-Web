// Package preselection serves high-concurrency read-only endpoints for the
// ZSTU course preselection center (/api/v1/educlient/preselection/notices and
// /api/v1/educlient/preselection/catalog/{term}) with revision-keyed zero-copy
// JSON + pre-compressed gzip caching.
package preselection

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// RoundWindow mirrors backend/app/services/course_center.py:round_window().
type RoundWindow struct {
	Phase    string  `json:"phase"`
	Round    *int    `json:"round"`
	StartsAt *string `json:"starts_at"`
	EndsAt   *string `json:"ends_at"`
}

var (
	chinaTZ     = time.FixedZone("CST", 8*3600)
	roundNumRe  = regexp.MustCompile(`第([一二三四五六七八九十]|\d{1,2})(?:轮|次|阶段)`)
	dateTokenRe = regexp.MustCompile(`(?:(20\d{2})[年./-])?(\d{1,2})[月./-](\d{1,2})日?(?:[（(](?:星期|周)[一二三四五六日天][)）])?(\d{1,2})[:：](\d{2})(?::\d{2})?`)
	connectorRe = regexp.MustCompile(`^[—–\-~～至到]+$`)
	chineseNums = []rune("一二三四五六七八九十")
)

type parsedWindow struct {
	number int
	start  time.Time
	end    time.Time
}

// ComputeRoundWindow parses explicit school round timestamps from notice lines
// without inferring deadlines from academic weeks. Exact port of
// backend/app/services/course_center.py:round_window().
func ComputeRoundWindow(lines []string, now time.Time) RoundWindow {
	var windows []parsedWindow
	seen := make(map[parsedWindow]struct{})

	for _, raw := range lines {
		compact := stripAllWhitespace(raw)
		labels := roundNumRe.FindAllStringSubmatch(compact, -1)
		dateIdx := dateTokenRe.FindAllStringSubmatchIndex(compact, -1)
		if len(labels) != 1 || len(dateIdx) != 2 {
			continue
		}
		// First date match must carry an explicit 4-digit year (group 1).
		if dateIdx[0][2] < 0 || dateIdx[0][3] <= dateIdx[0][2] {
			continue
		}
		number, ok := parseRoundNumber(labels[0][1])
		if !ok || number == 0 {
			continue
		}
		between := compact[dateIdx[0][1]:dateIdx[1][0]]
		if !connectorRe.MatchString(between) {
			continue
		}

		baseYear := compact[dateIdx[0][2]:dateIdx[0][3]]
		start, ok1 := parseChinaDateTime(compact, dateIdx[0], baseYear)
		end, ok2 := parseChinaDateTime(compact, dateIdx[1], baseYear)
		if !ok1 || !ok2 || !start.Before(end) {
			continue
		}

		w := parsedWindow{number: number, start: start, end: end}
		if _, exists := seen[w]; !exists {
			seen[w] = struct{}{}
			windows = append(windows, w)
		}
	}

	var current []parsedWindow
	var upcoming []parsedWindow
	for _, item := range windows {
		if !now.Before(item.start) && now.Before(item.end) {
			current = append(current, item)
		} else if item.start.After(now) {
			upcoming = append(upcoming, item)
		}
	}
	sort.Slice(upcoming, func(i, j int) bool {
		return upcoming[i].start.Before(upcoming[j].start)
	})

	var chosen parsedWindow
	var state string
	switch {
	case len(current) == 1:
		chosen = current[0]
		state = "open"
	case len(current) == 0 && len(upcoming) > 0 && (len(upcoming) == 1 || !upcoming[0].start.Equal(upcoming[1].start)):
		chosen = upcoming[0]
		state = "upcoming"
	default:
		return RoundWindow{Phase: "unknown"}
	}

	num := chosen.number
	startStr := chosen.start.Format("2006-01-02T15:04:05+08:00")
	endStr := chosen.end.Format("2006-01-02T15:04:05+08:00")
	return RoundWindow{
		Phase:    state,
		Round:    &num,
		StartsAt: &startStr,
		EndsAt:   &endStr,
	}
}

func stripAllWhitespace(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if !unicode.IsSpace(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func parseRoundNumber(label string) (int, bool) {
	if label == "" {
		return 0, false
	}
	isASCII := true
	for i := 0; i < len(label); i++ {
		if label[i] > 127 {
			isASCII = false
			break
		}
	}
	if isASCII {
		n, err := strconv.Atoi(label)
		return n, err == nil
	}
	runes := []rune(label)
	if len(runes) != 1 {
		return 0, false
	}
	for i, ch := range chineseNums {
		if runes[0] == ch {
			return i + 1, true
		}
	}
	return 0, false
}

func parseChinaDateTime(s string, sub []int, fallbackYear string) (time.Time, bool) {
	yearStr := fallbackYear
	if sub[2] >= 0 && sub[3] > sub[2] {
		yearStr = s[sub[2]:sub[3]]
	}
	year, err1 := strconv.Atoi(yearStr)
	month, err2 := strconv.Atoi(s[sub[4]:sub[5]])
	day, err3 := strconv.Atoi(s[sub[6]:sub[7]])
	hour, err4 := strconv.Atoi(s[sub[8]:sub[9]])
	minute, err5 := strconv.Atoi(s[sub[10]:sub[11]])
	if err1 != nil || err2 != nil || err3 != nil || err4 != nil || err5 != nil {
		return time.Time{}, false
	}
	if month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 {
		return time.Time{}, false
	}
	t := time.Date(year, time.Month(month), day, hour, minute, 0, 0, chinaTZ)
	// Reject overflow calendar dates (e.g. Feb 30) that Go's time.Date normalizes.
	if t.Year() != year || int(t.Month()) != month || t.Day() != day || t.Hour() != hour || t.Minute() != minute {
		return time.Time{}, false
	}
	return t, true
}
