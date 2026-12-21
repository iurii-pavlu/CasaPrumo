// cp-backup-agent runs the worker's backup commands next to PostgreSQL on the server (B-38a-2,
// docs/adr/0014-server-backups.md). On the owner's PC the worker reaches WAL-G and age with
// `docker compose exec`; on the server the worker has no Docker socket (that would make it root on
// the host), so this agent runs in a container of the database image instead, as the postgres
// user, with no network, the database folder read-only and the backup volume. It listens on a
// Unix socket in a volume that only the worker mounts.
//
// One connection runs one command. Every message is a frame: one byte of type, four bytes of
// length (big-endian), then that many bytes.
//
//	worker → agent  'R' {"argv": [...]}   the command; the first frame, exactly once
//	                'I' bytes              the command's standard input
//	                'E'                    end of the standard input
//	                'K'                    stop the command
//	agent → worker  'O' bytes              standard output
//	                'e' bytes              standard error
//	                'X' {"code": n} | {"signal": "…"} | {"error": "…"}   the end; the agent then closes
//
// When the worker goes away (its job timed out or it stopped), or sends 'K', the command's whole
// process group gets SIGTERM (scripts clean up in their trap) and SIGKILL 10 seconds later.
// The agent runs no shell of its own: argv goes to execve as it is.
package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

const (
	maxFrame     = 1 << 20 // a frame's payload: 1 MiB at most
	chunk        = 64 << 10
	requestWait  = 10 * time.Second
	killGrace    = 10 * time.Second
	defaultPath  = "/run/cp-backup/agent.sock"
	socketEnvVar = "CP_BACKUP_AGENT_SOCKET"
)

type request struct {
	Argv []string `json:"argv"`
}

type exitStatus struct {
	Code   *int   `json:"code,omitempty"`
	Signal string `json:"signal,omitempty"`
	Error  string `json:"error,omitempty"`
}

func main() {
	path := os.Getenv(socketEnvVar)
	if path == "" {
		path = defaultPath
	}
	if len(os.Args) == 2 && os.Args[1] == "check" {
		// The container's health check: the socket answers a connection.
		conn, err := net.DialTimeout("unix", path, 3*time.Second)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		conn.Close()
		return
	}
	listener, err := listen(path)
	if err != nil {
		log.Fatalf("backup agent: %v", err)
	}
	log.Printf("backup agent: listening on %s", path)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-stop
		listener.Close()
	}()
	serve(listener)
	log.Printf("backup agent: stopped")
}

// listen opens the socket, replacing one left by an earlier run. Anyone who can reach the file may
// connect: the volume that holds it is mounted only by this agent and the worker.
func listen(path string) (net.Listener, error) {
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return nil, fmt.Errorf("%s exists and is not a socket", path)
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o666); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

func serve(listener net.Listener) {
	var running sync.WaitGroup
	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				break
			}
			log.Printf("backup agent: accept: %v", err)
			time.Sleep(100 * time.Millisecond)
			continue
		}
		running.Add(1)
		go func() {
			defer running.Done()
			handle(conn)
		}()
	}
	running.Wait()
}

// frames writes frames to one connection from several goroutines.
type frames struct {
	mu     sync.Mutex
	conn   net.Conn
	failed bool
}

func (f *frames) send(kind byte, payload []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failed {
		return net.ErrClosed
	}
	header := make([]byte, 5)
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:], uint32(len(payload)))
	if _, err := f.conn.Write(append(header, payload...)); err != nil {
		f.failed = true
		return err
	}
	return nil
}

func (f *frames) end(status exitStatus) {
	payload, _ := json.Marshal(status)
	_ = f.send('X', payload)
}

// finish ends the conversation without resetting it: the agent stops writing, then waits a moment
// for the worker to hang up, so frames the worker sent but the agent never read (an end of input
// after a failed start) do not turn into a reset that could cut off the end frame.
func finish(conn net.Conn, readerDone <-chan struct{}) {
	if unix, ok := conn.(*net.UnixConn); ok {
		_ = unix.CloseWrite()
	}
	if readerDone == nil {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, _ = io.Copy(io.Discard, conn)
		return
	}
	select {
	case <-readerDone:
	case <-time.After(5 * time.Second):
	}
}

func readFrame(r io.Reader) (byte, []byte, error) {
	header := make([]byte, 5)
	if _, err := io.ReadFull(r, header); err != nil {
		return 0, nil, err
	}
	size := binary.BigEndian.Uint32(header[1:])
	if size > maxFrame {
		return 0, nil, fmt.Errorf("frame of %d bytes is too large", size)
	}
	payload := make([]byte, size)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	return header[0], payload, nil
}

func handle(conn net.Conn) {
	defer conn.Close()
	out := &frames{conn: conn}
	var readerDone chan struct{}
	defer func() { finish(conn, readerDone) }()
	_ = conn.SetReadDeadline(time.Now().Add(requestWait))
	kind, payload, err := readFrame(conn)
	if err != nil || kind != 'R' {
		out.end(exitStatus{Error: "the first frame must be the command"})
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	var req request
	if err := json.Unmarshal(payload, &req); err != nil || len(req.Argv) == 0 || req.Argv[0] == "" {
		out.end(exitStatus{Error: "no command"})
		return
	}

	cmd := exec.Command(req.Argv[0], req.Argv[1:]...)
	// Its own process group, so a stop reaches everything the command started.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		out.end(exitStatus{Error: err.Error()})
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		out.end(exitStatus{Error: err.Error()})
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		out.end(exitStatus{Error: err.Error()})
		return
	}
	started := time.Now()
	if err := cmd.Start(); err != nil {
		out.end(exitStatus{Error: err.Error()})
		return
	}

	var stopOnce sync.Once
	stop := func(reason string) {
		stopOnce.Do(func() {
			log.Printf("backup agent: stopping %s (%s)", req.Argv[0], reason)
			pid := cmd.Process.Pid
			_ = syscall.Kill(-pid, syscall.SIGTERM)
			time.AfterFunc(killGrace, func() { _ = syscall.Kill(-pid, syscall.SIGKILL) })
		})
	}

	// The worker's frames: standard input, its end, a stop. A lost connection stops the command.
	readerDone = make(chan struct{})
	go func() {
		defer close(readerDone)
		defer stdin.Close()
		for {
			kind, payload, err := readFrame(conn)
			if err != nil {
				stop("the worker went away")
				return
			}
			switch kind {
			case 'I':
				if _, err := stdin.Write(payload); err != nil {
					// The command stopped reading; its exit status will say why. Keep reading frames.
					stdin.Close()
				}
			case 'E':
				stdin.Close()
			case 'K':
				stop("asked by the worker")
			default:
				stop("unknown frame")
				return
			}
		}
	}()

	var copying sync.WaitGroup
	forward := func(kind byte, r io.Reader) {
		defer copying.Done()
		buf := make([]byte, chunk)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				if sendErr := out.send(kind, buf[:n]); sendErr != nil {
					// Nobody reads any more: stop the command rather than let it block on a full pipe.
					stop("the worker went away")
					_, _ = io.Copy(io.Discard, r)
					return
				}
			}
			if err != nil {
				return
			}
		}
	}
	copying.Add(2)
	go forward('O', stdout)
	go forward('e', stderr)
	copying.Wait()

	err = cmd.Wait()
	// The process group is gone: a late stop (the worker hanging up after the end) must not signal
	// a group that reused its number.
	stopOnce.Do(func() {})
	status := exitStatus{}
	var exitErr *exec.ExitError
	switch {
	case err == nil:
		code := 0
		status.Code = &code
	case errors.As(err, &exitErr):
		if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			status.Signal = ws.Signal().String()
		} else {
			code := exitErr.ExitCode()
			status.Code = &code
		}
	default:
		status.Error = err.Error()
	}
	result := status.Signal
	if status.Code != nil {
		result = fmt.Sprintf("exit %d", *status.Code)
	} else if status.Error != "" {
		result = status.Error
	}
	log.Printf("backup agent: %s: %s in %s", req.Argv[0], result, time.Since(started).Round(time.Millisecond))
	out.end(status)
}
