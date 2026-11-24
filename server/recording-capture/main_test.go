package main

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCheckpointAndPause(t *testing.T) {
	root := t.TempDir()
	j := journal{root: root, state: "recording", chunks: make(map[string]*chunk)}
	track := trackInfo{SID: "track", SSRC: 123}
	first := time.Unix(100, 0)
	if err := j.append(track, first, []byte("first"), false); err != nil {
		t.Fatal(err)
	}
	if err := j.append(track, first.Add(time.Millisecond), []byte("report"), true); err != nil {
		t.Fatal(err)
	}
	if files, _ := filepath.Glob(root + "/*.rtp"); len(files) != 0 {
		t.Fatal("published an unfinished chunk")
	}
	if err := j.checkpoint("paused"); err != nil {
		t.Fatal(err)
	}
	if err := j.append(track, first.Add(time.Second), []byte("paused"), false); err != nil {
		t.Fatal(err)
	}
	if err := j.checkpoint("recording"); err != nil {
		t.Fatal(err)
	}
	if err := j.append(track, first.Add(3*time.Second), []byte("resumed"), false); err != nil {
		t.Fatal(err)
	}
	if err := j.checkpoint("stopped"); err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob(root + "/*.rtp")
	if err != nil || len(files) != 2 {
		t.Fatalf("expected two committed chunks, got %v: %v", files, err)
	}
	data, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(data, []byte("CLRTP1\n")) {
		t.Fatal("missing format marker")
	}
	contextEnd := 11 + int(binary.BigEndian.Uint32(data[7:11]))
	if got := binary.BigEndian.Uint64(data[contextEnd : contextEnd+8]); got != uint64(first.UnixNano()) {
		t.Fatalf("first timestamp %d", got)
	}
	if got := binary.BigEndian.Uint32(data[contextEnd+25 : contextEnd+29]); got != (1<<31 | 6) {
		t.Fatalf("sender report header %d", got)
	}
	last, err := os.ReadFile(files[1])
	if err != nil || !bytes.HasSuffix(last, []byte("resumed")) || bytes.Contains(last, []byte("paused")) {
		t.Fatalf("expected resumed media only in second chunk: %v", err)
	}
}
