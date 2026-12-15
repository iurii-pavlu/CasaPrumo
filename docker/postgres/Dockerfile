# PostgreSQL 17 with WAL-G for nightly base backups and continuous WAL archiving (B-36a,
# docs/BACKEND.md §9, docs/adr/0009-backups-local.md).
#
# WAL-G is built from its source, so the image works on Intel/AMD and ARM PCs alike and on the
# Alpine (musl) base of the official image. The source comes from the Go module proxy, pinned to
# the commit of release v3.0.11 and checked against the Go checksum database (the `h1:` sum below),
# so a changed download stops the build. The build needs internet once; later starts reuse
# Docker's cache.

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

FROM ${PG_IMAGE}
COPY --from=walg /out/wal-g /usr/local/bin/wal-g
# Backups land here (a Docker volume in docker-compose.yml). A new named volume takes this
# folder's owner, so only the postgres user can read and write it.
RUN mkdir -p /backups/pg && chown -R postgres:postgres /backups && chmod -R 700 /backups
