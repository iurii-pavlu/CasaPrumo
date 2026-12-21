package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func startAgent(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "agent.sock")
	listener, err := listen(path)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { serve(listener); close(done) }()
	t.Cleanup(func() { listener.Close(); <-done })
	return path
}

func frame(kind byte, payload []byte) []byte {
	header := make([]byte, 5)
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:], uint32(len(payload)))
	return append(header, payload...)
}

type result struct {
	stdout, stderr string
	status         exitStatus
}

// run sends argv and input, then reads until the end frame.
func run(t *testing.T, path string, argv []string, input string) result {
	t.Helper()
	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	req, _ := json.Marshal(request{Argv: argv})
	conn.Write(frame('R', req))
	// Input and output flow at the same time, as in the worker: the agent applies backpressure.
	go func() {
		for i := 0; i < len(input); i += chunk {
			conn.Write(frame('I', []byte(input[i:min(i+chunk, len(input))])))
		}
		conn.Write(frame('E', nil))
	}()
	return collect(t, conn)
}

func collect(t *testing.T, conn net.Conn) result {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(20 * time.Second))
	var out, errOut bytes.Buffer
	for {
		kind, payload, err := readFrame(conn)
		if err != nil {
			t.Fatalf("no end frame: %v", err)
		}
		switch kind {
		case 'O':
			out.Write(payload)
		case 'e':
			errOut.Write(payload)
		case 'X':
			var status exitStatus
			if err := json.Unmarshal(payload, &status); err != nil {
				t.Fatal(err)
			}
			if _, _, err := readFrame(conn); err != io.EOF {
				t.Fatalf("connection not closed cleanly after the end: %v", err)
			}
			return result{out.String(), errOut.String(), status}
		}
	}
}

func TestOutputAndExitCode(t *testing.T) {
	path := startAgent(t)
	r := run(t, path, []string{"sh", "-c", `echo out "$1"; echo err >&2; exit 3`, "sh", "a b"}, "")
	if r.stdout != "out a b\n" || r.stderr != "err\n" || r.status.Code == nil || *r.status.Code != 3 {
		t.Fatalf("got %+v", r)
	}
}

func TestStdinRoundTrip(t *testing.T) {
	path := startAgent(t)
	big := strings.Repeat("0123456789abcdef", 200000) // 3.2 MB: several frames each way
	r := run(t, path, []string{"cat"}, big)
	if r.stdout != big || r.status.Code == nil || *r.status.Code != 0 {
		t.Fatalf("cat returned %d bytes, status %+v", len(r.stdout), r.status)
	}
}

func TestUnknownCommand(t *testing.T) {
	path := startAgent(t)
	r := run(t, path, []string{"no-such-command-here"}, "")
	if r.status.Error == "" {
		t.Fatalf("got %+v", r)
	}
}

func TestFirstFrameMustBeTheCommand(t *testing.T) {
	path := startAgent(t)
	conn, _ := net.Dial("unix", path)
	defer conn.Close()
	conn.Write(frame('I', []byte("x")))
	if r := collect(t, conn); r.status.Error == "" {
		t.Fatalf("got %+v", r)
	}
	r := run(t, path, []string{}, "")
	if r.status.Error != "no command" {
		t.Fatalf("got %+v", r)
	}
}

func TestStopFrameReachesChildren(t *testing.T) {
	path := startAgent(t)
	conn, _ := net.Dial("unix", path)
	defer conn.Close()
	req, _ := json.Marshal(request{Argv: []string{"sh", "-c", "trap 'echo cleaned; exit 7' TERM; sleep 60 & wait"}})
	conn.Write(frame('R', req))
	time.Sleep(300 * time.Millisecond)
	conn.Write(frame('K', nil))
	r := collect(t, conn)
	if !strings.Contains(r.stdout, "cleaned") {
		t.Fatalf("got %+v", r)
	}
}

func TestLostWorkerStopsTheCommand(t *testing.T) {
	path := startAgent(t)
	marker := filepath.Join(t.TempDir(), "stopped")
	conn, _ := net.Dial("unix", path)
	req, _ := json.Marshal(request{Argv: []string{"sh", "-c", `trap 'touch "$1"; exit 1' TERM; sleep 60 & wait`, "sh", marker}})
	conn.Write(frame('R', req))
	time.Sleep(300 * time.Millisecond)
	conn.Close()
	for i := 0; i < 50; i++ {
		if r := run(t, path, []string{"test", "-e", marker}, ""); *r.status.Code == 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("the command kept running after the worker went away")
}
