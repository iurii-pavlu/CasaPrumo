# PostgreSQL 17 with WAL-G for nightly base backups and continuous WAL archiving (B-36a,
# docs/BACKEND.md §9, docs/adr/0009-backups-local.md), and age to encrypt every backup file before
# it leaves the machine for the offsite copy (B-36b, docs/adr/0013-backups-offsite.md).
#
# WAL-G is built from its source, so the image works on Intel/AMD and ARM PCs alike and on the
# Alpine (musl) base of the official image. The source comes from the Go module proxy, pinned to
# the commit of release v3.0.11 and checked against the Go checksum database (the `h1:` sum below),
# so a changed download stops the build. age is built the same way from its release v1.3.2. The
# build needs internet once; later starts reuse Docker's cache. The backup agent (agent/, B-38a-2)
# is our own small program with no dependencies: on the server it runs the worker's backup
# commands in a container of this image, because the worker there has no Docker socket.

ARG PG_IMAGE=postgres:17-alpine
ARG GO_IMAGE=golang:1.27-alpine

FROM ${GO_IMAGE} AS walg
# Release v3.0.11 = commit 7e15f50dcb87. WAL-G's tags are not Go module versions, so the module
# proxy names that commit with this pseudo-version.
ARG WALG_RELEASE=v3.0.11
ARG WALG_MODULE=github.com/wal-g/wal-g@v1.1.3-rc-with-build.0.20261202120056-7e15f50dcb87
ARG WALG_SUM=h1:TXcVznIGBcjHv2RbMw5qaCj87ZfgfSRs0DnItEsKAfM=
WORKDIR /tmp
RUN go mod download -json "${WALG_MODULE}" > /tmp/walg.json \
 && grep -q "\"Sum\": \"${WALG_SUM}\"" /tmp/walg.json \
 || { cat /tmp/walg.json >&2; echo "wal-g source does not match ${WALG_SUM}: refusing to build" >&2; exit 1; }
# Local disk ("fs") for B-36a, S3 for the offsite copy of B-36b; no cgo, so one static binary.
RUN cd "$(sed -n 's/^\t"Dir": "\(.*\)",$/\1/p' /tmp/walg.json)" \
 && CGO_ENABLED=0 go build -trimpath -modcacherw \
      -tags "disable_grpc_modules grpcnotrace storage_fs storage_s3" \
      -ldflags "-s -w -X github.com/wal-g/wal-g/cmd/pg.walgVersion=${WALG_RELEASE}" \
      -o /out/wal-g ./main/pg \
 && /out/wal-g --version

# age (https://age-encryption.org): `age` encrypts each backup file to the owner's public key before
# the offsite upload; `age-keygen -y` checks the owner's key file on a restore. Release v1.3.2 is a
# real Go module version, so the module proxy serves it under its tag; its dependencies are checked
# against age's own go.sum.
ARG AGE_MODULE=filippo.io/age@v1.3.2
ARG AGE_SUM=h1:r6RSZLFSMm6rzKepZ7ZAYkKCu14f3/Me8c7uKYh7C8c=
RUN go mod download -json "${AGE_MODULE}" > /tmp/age.json \
 && grep -q "\"Sum\": \"${AGE_SUM}\"" /tmp/age.json \
 || { cat /tmp/age.json >&2; echo "age source does not match ${AGE_SUM}: refusing to build" >&2; exit 1; }
RUN cd "$(sed -n 's/^\t"Dir": "\(.*\)",$/\1/p' /tmp/age.json)" \
 && CGO_ENABLED=0 go build -trimpath -modcacherw -ldflags "-s -w -X main.Version=v1.3.2" \
      -o /out/ ./cmd/age ./cmd/age-keygen \
 && /out/age --version

# The backup agent (docs/adr/0014-server-backups.md): standard library only, tested while it builds.
FROM ${GO_IMAGE} AS agent
WORKDIR /src
COPY agent/ ./
RUN go vet ./... && CGO_ENABLED=0 go test -count=1 ./... \
 && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/cp-backup-agent .

FROM ${PG_IMAGE}
COPY --from=walg /out/wal-g /out/age /out/age-keygen /usr/local/bin/
COPY --from=agent /out/cp-backup-agent /usr/local/bin/
# The pieces of a restore that replaces the database (B-37b, B-38a-2; docs/RUNBOOK_RESTORE.md):
# the same scripts on the PC (`npm run backup -- restore`) and on the server (deploy/restore.sh).
COPY --chmod=755 scripts/restore-fetch.sh /usr/local/bin/cp-restore-fetch
COPY --chmod=755 scripts/restore-settle.sh /usr/local/bin/cp-restore-settle
COPY --chmod=755 scripts/restore-timelines.sh /usr/local/bin/cp-restore-timelines
COPY --chmod=755 scripts/restore-wal.sh /usr/local/bin/cp-restore-wal
# The agent's socket (a volume on the server, shared only with the worker; empty on the PC).
RUN mkdir -p /run/cp-backup && chown postgres:postgres /run/cp-backup && chmod 755 /run/cp-backup
# Backups land here (a Docker volume in docker-compose.yml). A new named volume takes this
# folder's owner, so only the postgres user can read and write it.
RUN mkdir -p /backups/pg && chown -R postgres:postgres /backups && chmod -R 700 /backups
