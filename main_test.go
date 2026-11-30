package main

import (
	"path/filepath"
	"reflect"
	"testing"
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
