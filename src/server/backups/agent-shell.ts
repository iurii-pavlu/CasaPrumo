/**
 * The worker's side of the backup agent (B-38a-2, docs/adr/0014-server-backups.md). On the server
 * the worker has no Docker socket, so `docker compose exec` is not available; the agent
 * (`docker/postgres/agent`) runs in a container of the database image instead and runs one command
 * per connection on its Unix socket. `AgentShell.spawn` looks like `child_process.spawn` to the
 * driver: standard input, output and error as streams, then `exit`/`close` with the code, or
 * `error`. Frames: one byte of type, four bytes of length (big-endian), the payload.
 */
import { EventEmitter } from "node:events";
import { createConnection, type Socket } from "node:net";
import { PassThrough, type Readable, Writable } from "node:stream";

/** What the driver needs of a running command: `child_process.spawn`'s shape, narrowed. */
export interface ShellProcess extends EventEmitter {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(): boolean;
}

/** Runs an argument list somewhere the database's tools are (the agent's container). */
export interface CommandShell {
  spawn(argv: readonly string[], signal?: AbortSignal): ShellProcess;
}

const MAX_FRAME = 1 << 20;
/** Standard input goes in frames of at most this size. */
const CHUNK = 64 * 1024;

export class AgentShell implements CommandShell {
  readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  spawn(argv: readonly string[], signal?: AbortSignal): ShellProcess {
    return new AgentProcess(this.socketPath, argv, signal);
  }
}

function frame(kind: string, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5);
  header.write(kind, 0, "latin1");
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

class AgentProcess extends EventEmitter implements ShellProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private readonly socket: Socket;
  private readonly socketPath: string;
  private readonly argv: readonly string[];
  private pending: Buffer = Buffer.alloc(0);
  /** The end frame arrived, or the connection failed: no more events. */
  private ended = false;

  constructor(socketPath: string, argv: readonly string[], signal?: AbortSignal) {
    super();
    this.socketPath = socketPath;
    this.argv = argv;
    this.socket = createConnection(socketPath);
    this.socket.write(frame("R", Buffer.from(JSON.stringify({ argv }))));
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => this.writeInput(chunk, done),
      final: (done) => {
        if (!this.ended && !this.socket.destroyed) this.socket.write(frame("E"));
        done();
      },
    });
    this.socket.on("data", (data: Buffer) => this.onData(data));
    this.socket.on("error", (error: NodeJS.ErrnoException) => this.fail(this.describe(error)));
    this.socket.on("close", () =>
      this.fail(new Error(`The backup agent hung up before ${this.argv[0]} ended`)),
    );
    if (signal) {
      const abort = () => {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        // The agent stops the command (its whole process group) when the connection goes.
        this.fail(error);
      };
      if (signal.aborted) queueMicrotask(abort);
      else signal.addEventListener("abort", abort, { once: true });
    }
  }

  kill(): boolean {
    if (this.ended || this.socket.destroyed) return false;
    this.socket.write(frame("K"));
    return true;
  }

  private writeInput(chunk: Buffer, done: (error?: Error | null) => void): void {
    if (this.ended || this.socket.destroyed) {
      const error = new Error("write EPIPE") as NodeJS.ErrnoException;
      error.code = "EPIPE";
      done(error);
      return;
    }
    let ok = true;
    for (let offset = 0; offset < chunk.length; offset += CHUNK)
      ok = this.socket.write(frame("I", chunk.subarray(offset, offset + CHUNK)));
    if (ok) done();
    else this.socket.once("drain", () => done());
  }

  private onData(data: Buffer): void {
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data]);
    while (this.pending.length >= 5 && !this.ended) {
      const size = this.pending.readUInt32BE(1);
      if (size > MAX_FRAME) return this.fail(new Error("The backup agent sent a frame that is too large"));
      if (this.pending.length < 5 + size) return;
      const kind = String.fromCharCode(this.pending[0]);
      const payload = this.pending.subarray(5, 5 + size);
      this.pending = this.pending.subarray(5 + size);
      if (kind === "O") this.forward(this.stdout, payload);
      else if (kind === "e") this.forward(this.stderr, payload);
      else if (kind === "X") this.onExit(payload);
      else return this.fail(new Error(`The backup agent sent an unknown frame (${kind})`));
    }
  }

  /** Output the reader is not taking yet holds the agent back (and through it, the command). */
  private forward(stream: PassThrough, payload: Buffer): void {
    if (!stream.write(Buffer.from(payload)) && !this.socket.isPaused()) {
      this.socket.pause();
      stream.once("drain", () => this.socket.resume());
    }
  }

  private onExit(payload: Buffer): void {
    let status: { code?: number; signal?: string; error?: string };
    try {
      status = JSON.parse(payload.toString("utf8"));
    } catch {
      return this.fail(new Error("The backup agent sent an unreadable end"));
    }
    if (status.error !== undefined)
      return this.fail(new Error(`The backup agent could not run ${this.argv[0]}: ${status.error}`));
    this.ended = true;
    this.exitCode = typeof status.code === "number" ? status.code : null;
    this.signalCode = (status.signal ?? null) as NodeJS.Signals | null;
    this.socket.end();
    this.emit("exit", this.exitCode, this.signalCode);
    this.closeAfterOutput();
  }

  /** `close` comes after both outputs were read to the end, as with a child process. */
  private closeAfterOutput(): void {
    let open = 2;
    const done = () => {
      open -= 1;
      if (open === 0) this.emit("close", this.exitCode, this.signalCode);
    };
    for (const stream of [this.stdout, this.stderr]) {
      if (stream.readableEnded) done();
      else stream.once("end", done);
      stream.end();
    }
  }

  private fail(error: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.socket.destroy();
    this.stdout.end();
    this.stderr.end();
    this.emit("error", error);
    this.emit("close", null, null);
  }

  private describe(error: NodeJS.ErrnoException): Error {
    if (error.code === "ENOENT" || error.code === "ECONNREFUSED")
      return new Error(
        `The backup agent does not answer at ${this.socketPath}: is the backup-agent service running? (${error.code})`,
      );
    return new Error(`The backup agent connection failed: ${error.message}`);
  }
}
