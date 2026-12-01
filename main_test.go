package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"goffice/internal/server"
)

func TestCleanMacOSArgs(t *testing.T) {
	tests := []struct {
		name string
		in   []string
		want []string
	}{
		{
			name: "nil input",
			in:   nil,
			want: nil,
		},
		{
			name: "empty input",
			in:   []string{},
			want: []string{},
		},
		{
			name: "strip psn flag after argv0",
			in:   []string{"/Applications/GOffice.app/Contents/MacOS/goffice", "-psn_0_12345"},
			want: []string{"/Applications/GOffice.app/Contents/MacOS/goffice"},
		},
		{
			name: "preserve flags serve addr and file paths",
			in:   []string{"goffice", "-psn_0_12345", "--new", "--serve", ":8080", "/tmp/report.xlsx", "-psn_9_888"},
			want: []string{"goffice", "--new", "--serve", ":8080", "/tmp/report.xlsx"},
		},
		{
			name: "preserve argv0 even if unusual",
			in:   []string{"-psn_0_0", "-psn_0_12345", "doc.docx"},
			want: []string{"-psn_0_0", "doc.docx"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := cleanMacOSArgs(tc.in)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("cleanMacOSArgs(%v) = %v, want %v", tc.in, got, tc.want)
			}
		})
	}
}

func TestOpenFileQueueEnqueueAndDrain(t *testing.T) {
	var q openFileQueue

	// Empty path is ignored.
	q.enqueue("")
	if got := q.drain(); len(got) != 0 {
		t.Fatalf("expected empty queue after enqueueing empty path, got %v", got)
	}

	inputs := []string{"relative/book.xlsx", "/tmp/doc.docx", "", "sheet.csv"}
	var want []string
	for _, p := range inputs {
		q.enqueue(p)
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			t.Fatalf("filepath.Abs(%q): %v", p, err)
		}
		want = append(want, abs)
	}

	got := q.drain()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("first drain() = %v, want %v", got, want)
	}

	// Second drain is atomic and returns nil/empty.
	got2 := q.drain()
	if got2 != nil {
		t.Fatalf("second drain() = %v, want nil", got2)
	}
}

func TestResolveInitialDirAndBuildInitialDocForDirectory(t *testing.T) {
	dir := t.TempDir()
	filePath := filepath.Join(dir, "note.md")
	if err := os.WriteFile(filePath, []byte("# Hi\n"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}

	if got := resolveInitialDir(false, false, false, false, dir); got != dir {
		t.Fatalf("resolveInitialDir(dir) = %q, want %q", got, dir)
	}
	if got := resolveInitialDir(true, false, false, false, dir); got != "" {
		t.Fatalf("resolveInitialDir(--new, dir) = %q, want empty", got)
	}
	if got := resolveInitialDir(false, false, false, true, dir); got != "" {
		t.Fatalf("resolveInitialDir(--import, dir) = %q, want empty", got)
	}
	if got := resolveInitialDir(false, false, false, false, filePath); got != "" {
		t.Fatalf("resolveInitialDir(file) = %q, want empty", got)
	}
	if got := resolveInitialDir(false, false, false, false, filepath.Join(dir, "missing")); got != "" {
		t.Fatalf("resolveInitialDir(missing) = %q, want empty", got)
	}

	if doc := buildInitialDoc(false, false, false, false, dir); doc != nil {
		t.Fatalf("buildInitialDoc(dir) = %#v, want nil", doc)
	}
	if doc := buildInitialDoc(false, false, false, true, dir); doc != nil {
		t.Fatalf("buildInitialDoc(--import, dir) = %#v, want nil", doc)
	}
	if doc := buildInitialDoc(false, false, false, false, filePath); doc == nil || doc.Path != filePath {
		t.Fatalf("buildInitialDoc(file) = %#v, want Path=%q", doc, filePath)
	}
}

func TestOneShotPendingOpens(t *testing.T) {
	drain := oneShotPendingOpens("/tmp/some-folder")
	got := drain()
	want := []string{"/tmp/some-folder"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("first drain() = %v, want %v", got, want)
	}
	if got2 := drain(); got2 != nil {
		t.Fatalf("second drain() = %v, want nil", got2)
	}
}

func TestParsePageyProtocolURL(t *testing.T) {
	tests := []struct {
		name   string
		in     string
		want   server.PendingWebOpen
		wantOK bool
	}{
		{
			name:   "pagey open with group and title",
			in:     "pagey://open?url=https%3A%2F%2Fwww.kdocs.cn%2Fl%2Fcreai3avNUfE&group=%E5%B7%A5%E4%BD%9C&title=%E9%A2%84%E7%BA%A6%E5%90%8D%E5%8D%95",
			want:   server.PendingWebOpen{URL: "https://www.kdocs.cn/l/creai3avNUfE", Group: "工作", Title: "预约名单"},
			wantOK: true,
		},
		{
			name:   "pagey open triple slash",
			in:     "pagey:///open?url=alidocs.dingtalk.com/i/nodes/abc",
			want:   server.PendingWebOpen{URL: "https://alidocs.dingtalk.com/i/nodes/abc"},
			wantOK: true,
		},
		{
			name:   "direct https url",
			in:     "https://bytedance.feishu.cn/docx/xyz123",
			want:   server.PendingWebOpen{URL: "https://bytedance.feishu.cn/docx/xyz123"},
			wantOK: true,
		},
		{
			name:   "reject unsupported action",
			in:     "pagey://settings?url=https://www.kdocs.cn/l/abc",
			wantOK: false,
		},
		{
			name:   "reject javascript url inside pagey",
			in:     "pagey://open?url=javascript:alert(1)",
			wantOK: false,
		},
		{
			name:   "reject local file path",
			in:     "/Users/felix/report.xlsx",
			wantOK: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := parsePageyProtocolURL(tc.in)
			if ok != tc.wantOK {
				t.Fatalf("parsePageyProtocolURL(%q) ok = %v, want %v", tc.in, ok, tc.wantOK)
			}
			if ok && !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("parsePageyProtocolURL(%q) = %#v, want %#v", tc.in, got, tc.want)
			}
		})
	}
}

func TestResolveInitialWebURLAndQueue(t *testing.T) {
	if _, ok := resolveInitialWebURL(true, false, false, false, "https://www.kdocs.cn/l/abc"); ok {
		t.Fatal("expected --new to suppress web url")
	}
	item, ok := resolveInitialWebURL(false, false, false, false, "pagey://open?url=https://www.kdocs.cn/l/abc&group=Test")
	if !ok || item.URL != "https://www.kdocs.cn/l/abc" || item.Group != "Test" {
		t.Fatalf("resolveInitialWebURL returned (%#v, %v)", item, ok)
	}

	var q openFileQueue
	q.enqueueURL(server.PendingWebOpen{})
	if got := q.drainURLs(); len(got) != 0 {
		t.Fatalf("expected empty urls queue, got %#v", got)
	}
	q.enqueueURL(item)
	got := q.drainURLs()
	if !reflect.DeepEqual(got, []server.PendingWebOpen{item}) {
		t.Fatalf("first drainURLs = %#v, want %#v", got, []server.PendingWebOpen{item})
	}
	if got2 := q.drainURLs(); got2 != nil {
		t.Fatalf("second drainURLs = %#v, want nil", got2)
	}

	oneShot := oneShotPendingWebOpens(item)
	if got := oneShot(); !reflect.DeepEqual(got, []server.PendingWebOpen{item}) {
		t.Fatalf("oneShot first = %#v", got)
	}
	if got := oneShot(); got != nil {
		t.Fatalf("oneShot second = %#v, want nil", got)
	}
}
