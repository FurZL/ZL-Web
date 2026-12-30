package selection

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	termPattern        = regexp.MustCompile(`^20[0-9]{2}-[123]$`)
	uuidPattern        = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	codePattern        = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	creditsPattern     = regexp.MustCompile(`^(?:[0-9]+(?:\.[0-9]+)?)?$`)
	digitsPattern      = regexp.MustCompile(`^[0-9]*$`)
	groupSuffixPattern = regexp.MustCompile(`^(?:[0-9]{2}[A-Z]?|[0-9]{4})$`)
)

// SelectedClass represents one display-only course row in a school selection snapshot.
type SelectedClass struct {
	Code     string `json:"code"`
	Group    string `json:"group"`
	Course   string `json:"course"`
	Teacher  string `json:"teacher"`
	Time     string `json:"time"`
	Location string `json:"location"`
	Credits  string `json:"credits"`
	Taken    string `json:"taken"`
	Capacity string `json:"capacity"`
	State    string `json:"state"`
}

// Snapshot mirrors backend/app/schemas/selection.py:SelectionSnapshot.
type Snapshot struct {
	Term       string          `json:"term"`
	FirstRound bool            `json:"firstRound"`
	Identity   string          `json:"identity"`
	Complete   bool            `json:"complete"`
	Rows       []SelectedClass `json:"rows"`
}

// RevisionInput is the validated body for DELETE /selection/{term}.
type RevisionInput struct {
	OwnerID      string
	BaseRevision int
}

// WriteInput is the validated body for PUT /selection/{term}.
type WriteInput struct {
	OwnerID      string
	BaseRevision int
	Snapshot     Snapshot
}

type rawSelectedClass struct {
	Code     *string `json:"code"`
	Group    *string `json:"group"`
	Course   *string `json:"course"`
	Teacher  *string `json:"teacher"`
	Time     *string `json:"time"`
	Location *string `json:"location"`
	Credits  *string `json:"credits"`
	Taken    *string `json:"taken"`
	Capacity *string `json:"capacity"`
	State    *string `json:"state"`
}

type rawSnapshot struct {
	Term       *string            `json:"term"`
	FirstRound *bool              `json:"firstRound"`
	Identity   *string            `json:"identity"`
	Complete   *bool              `json:"complete"`
	Rows       []rawSelectedClass `json:"rows"`
}

type rawRevisionBody struct {
	OwnerID      *string `json:"owner_id"`
	BaseRevision *int    `json:"base_revision"`
}

type rawWriteBody struct {
	OwnerID      *string      `json:"owner_id"`
	BaseRevision *int         `json:"base_revision"`
	Confirmed    *bool        `json:"confirmed"`
	Selection    *rawSnapshot `json:"selection"`
}

// ValidTerm checks the ^20[0-9]{2}-[123]$ semester format.
func ValidTerm(term string) bool {
	return termPattern.MatchString(term)
}

// ParseRevisionBody strictly decodes and validates DELETE /selection/{term}.
func ParseRevisionBody(raw []byte) (*RevisionInput, error) {
	var body rawRevisionBody
	if err := decodeStrict(raw, &body); err != nil {
		return nil, err
	}
	if body.OwnerID == nil || !uuidPattern.MatchString(*body.OwnerID) {
		return nil, errors.New("owner_id 格式不正确")
	}
	if body.BaseRevision == nil || *body.BaseRevision < 0 {
		return nil, errors.New("base_revision 必须是非负整数")
	}
	return &RevisionInput{
		OwnerID:      strings.ToLower(*body.OwnerID),
		BaseRevision: *body.BaseRevision,
	}, nil
}

// ParseWriteBody strictly decodes and validates PUT /selection/{term}.
func ParseWriteBody(raw []byte) (*WriteInput, error) {
	var body rawWriteBody
	if err := decodeStrict(raw, &body); err != nil {
		return nil, err
	}
	if body.OwnerID == nil || !uuidPattern.MatchString(*body.OwnerID) {
		return nil, errors.New("owner_id 格式不正确")
	}
	if body.BaseRevision == nil || *body.BaseRevision < 0 {
		return nil, errors.New("base_revision 必须是非负整数")
	}
	if body.Confirmed == nil || !*body.Confirmed {
		return nil, errors.New("请先确认学校账号和同步范围")
	}
	if body.Selection == nil {
		return nil, errors.New("缺少选课记录")
	}
	snap, err := validateSnapshot(body.Selection)
	if err != nil {
		return nil, err
	}
	return &WriteInput{
		OwnerID:      strings.ToLower(*body.OwnerID),
		BaseRevision: *body.BaseRevision,
		Snapshot:     snap,
	}, nil
}

// ParseStoredSnapshot validates a decrypted JSON snapshot from PostgreSQL.
func ParseStoredSnapshot(raw []byte) (*Snapshot, error) {
	var rawSnap rawSnapshot
	if err := decodeStrict(raw, &rawSnap); err != nil {
		return nil, err
	}
	snap, err := validateSnapshot(&rawSnap)
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

func validateSnapshot(raw *rawSnapshot) (Snapshot, error) {
	if raw.Term == nil || !ValidTerm(*raw.Term) {
		return Snapshot{}, errors.New("学期格式不正确")
	}
	if raw.FirstRound == nil || raw.Complete == nil {
		return Snapshot{}, errors.New("缺少完整状态字段")
	}
	if !*raw.Complete {
		return Snapshot{}, errors.New("只允许同步完整的选课记录")
	}
	if raw.Identity == nil || (*raw.Identity != "verified" && *raw.Identity != "missing") {
		return Snapshot{}, errors.New("身份标记不正确")
	}
	if raw.Rows == nil || len(raw.Rows) > 60 {
		return Snapshot{}, errors.New("教学班数量超限或格式不正确")
	}

	termParts := strings.Split(*raw.Term, "-")
	year, _ := strconv.Atoi(termParts[0])
	semester := termParts[1]
	seenGroups := make(map[string]struct{}, len(raw.Rows))
	rows := make([]SelectedClass, 0, len(raw.Rows))

	for _, item := range raw.Rows {
		row, err := validateRow(&item)
		if err != nil {
			return Snapshot{}, err
		}
		prefix := fmt.Sprintf("(%d-%d-%s)-%s-", year, year+1, semester, row.Code)
		if !strings.HasPrefix(row.Group, prefix) || !groupSuffixPattern.MatchString(row.Group[len(prefix):]) {
			return Snapshot{}, errors.New("学期、课号和班号必须一致")
		}
		if _, dup := seenGroups[row.Group]; dup {
			return Snapshot{}, errors.New("教学班重复")
		}
		seenGroups[row.Group] = struct{}{}
		rows = append(rows, row)
	}

	return Snapshot{
		Term:       *raw.Term,
		FirstRound: *raw.FirstRound,
		Identity:   *raw.Identity,
		Complete:   *raw.Complete,
		Rows:       rows,
	}, nil
}

func validateRow(r *rawSelectedClass) (SelectedClass, error) {
	if r.Code == nil || r.Group == nil || r.Course == nil || r.Teacher == nil ||
		r.Time == nil || r.Location == nil || r.Credits == nil || r.Taken == nil ||
		r.Capacity == nil || r.State == nil {
		return SelectedClass{}, errors.New("选课字段不完整")
	}
	fields := []string{
		*r.Code, *r.Group, *r.Course, *r.Teacher, *r.Time,
		*r.Location, *r.Credits, *r.Taken, *r.Capacity, *r.State,
	}
	for _, f := range fields {
		if !validDisplayText(f) {
			return SelectedClass{}, errors.New("选课字段格式不正确")
		}
	}
	if !codePattern.MatchString(*r.Code) || utf8.RuneCountInString(*r.Code) > 100 {
		return SelectedClass{}, errors.New("课号格式不正确")
	}
	if utf8.RuneCountInString(*r.Group) == 0 || utf8.RuneCountInString(*r.Group) > 100 {
		return SelectedClass{}, errors.New("教学班号格式不正确")
	}
	if cLen := utf8.RuneCountInString(*r.Course); cLen < 1 || cLen > 250 {
		return SelectedClass{}, errors.New("课程名称长度不正确")
	}
	if utf8.RuneCountInString(*r.Teacher) > 250 {
		return SelectedClass{}, errors.New("教师名称过长")
	}
	if utf8.RuneCountInString(*r.Time) > 500 || utf8.RuneCountInString(*r.Location) > 500 {
		return SelectedClass{}, errors.New("时间或地点过长")
	}
	if len(*r.Credits) > 16 || !creditsPattern.MatchString(*r.Credits) {
		return SelectedClass{}, errors.New("学分格式不正确")
	}
	if len(*r.Taken) > 10 || !digitsPattern.MatchString(*r.Taken) ||
		len(*r.Capacity) > 10 || !digitsPattern.MatchString(*r.Capacity) {
		return SelectedClass{}, errors.New("人数或容量格式不正确")
	}
	switch *r.State {
	case "已选", "待筛选", "未选上", "待核对":
	default:
		return SelectedClass{}, errors.New("选课状态不正确")
	}
	return SelectedClass{
		Code:     *r.Code,
		Group:    *r.Group,
		Course:   *r.Course,
		Teacher:  *r.Teacher,
		Time:     *r.Time,
		Location: *r.Location,
		Credits:  *r.Credits,
		Taken:    *r.Taken,
		Capacity: *r.Capacity,
		State:    *r.State,
	}, nil
}

func validDisplayText(s string) bool {
	if s != strings.TrimSpace(s) {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch < 0x20 || ch == 0x7f || ch == '<' || ch == '>' {
			return false
		}
	}
	return true
}

func decodeStrict(raw []byte, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	// Reject trailing tokens after the first JSON value.
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return errors.New("unexpected trailing JSON content")
	}
	return nil
}
