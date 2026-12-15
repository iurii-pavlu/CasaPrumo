# ADR 0004 — SeaweedFS for file storage instead of MinIO

Status: accepted · 15/12/2026 · task B-01

## Context

The app stores photos from jobs, receipts and quote PDFs in S3-compatible storage (PLANNER_DEV §7, BACKEND.md §2 `files`). The plan named MinIO, in Docker Compose for local work (B-01) and on the VPS (B-38).

MinIO Community Edition has ended (checked 15/12/2026):

- last community release October 2025, last Docker Hub image September 2025;
- the server repository was archived (read-only) in April 2026, the `mc` client in July 2026;
- the `minio/minio` and `minio/mc` images were deleted from Docker Hub in September 2026; copies on quay.io get no security fixes (a 2025 CVE fix never reached a public image).

Sources: [StableBuild](https://www.stablebuild.com/blog/minio-images-disappeared-from-docker-hub), [timeline from the repository](https://ttlab.hopto.org/blog/2026-07-17-minio-archived-garage-seaweedfs-ceph-rgw?lang=en), [bex.co](https://bex.co/blog/2026/09/25/minio-docker-hub-removal-quay-repoint).

## Options

| Option | Licence | For us |
|---|---|---|
| MinIO from quay.io, pinned | AGPL-3.0 | Works today, but unmaintained: no fixes for a store that holds client photos |
| **SeaweedFS** | Apache-2.0 | Active (releases about weekly), `weed mini` runs everything in one container, S3 API with access keys, bucket created from an environment variable |
| Garage | AGPL-3.0 | Light, but a new node needs layout and key setup through its CLI before the first upload |
| RustFS | Apache-2.0 | MinIO look-alike, still pre-1.0 |
| Paid S3 (Backblaze B2, Cloudflare R2) only | — | Keeps client photos at a third party and needs an account and card; B2 stays the offsite backup target (B-36b) |

## Decision

- Local development and the server use **SeaweedFS** (`chrislusf/seaweedfs`, version pinned in `docker-compose.yml`), single container `weed mini`, data in a Docker volume, port 8333 on 127.0.0.1 only.
- One S3 user from `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`; anonymous reads are refused. The bucket `S3_BUCKET` is created on the first start.
- The app talks to storage only through the S3 API (`@aws-sdk/client-s3`, already on the approved list) with `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`. Nothing in the code is SeaweedFS-specific, so the store can be replaced by changing environment variables.
- Where tasks and docs say "MinIO", read "the S3 file storage" (B-16 quote PDFs, B-21 photos, B-36 backups' local target).

## Consequences

- No new npm dependency and nothing to pay. The image is about the same size as MinIO's.
- The production setup (B-38a) runs the same image behind the reverse proxy, with its own keys, and its data volume is included in the nightly backup (B-36).
- SeaweedFS has more internal parts than MinIO (master, volume, filer, S3 in one process here). If it causes trouble, Garage or a paid S3 store are the fallbacks; switching means copying the bucket, not changing code.
