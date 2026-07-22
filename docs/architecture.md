# Architecture

## Responsibility split

```mermaid
flowchart LR
  Browser["Browser UI"] -->|"same-origin API"| App["Node.js backend"]
  App -->|"resumable original upload"| Drive["Google Drive folder"]
  App -->|"tags, links, jobs"| SQLite["SQLite on persistent volume"]
  App -->|"upload + API workflow"| Comfy["Private ComfyUI"]
  Comfy -->|"history output"| App
  App -->|"suggestions for confirmation"| Browser
```

- Google Drive stores original image files only.
- SQLite stores the application's tag catalog, photo-to-tag relations,
  suggestions and job history. Google Drive Labels are never used.
- A ComfyUI result is saved as a suggestion. It becomes an ordinary app tag
  only after the user accepts it.
- The browser never receives Google credentials, a Drive file ID, the ComfyUI
  endpoint or its optional API key. Image content and Drive thumbnails are
  streamed through authenticated same-origin endpoints.

## Upload transaction

1. The server checks the byte signature and creates an `uploading` SQLite row.
2. It starts a chunked resumable Drive upload with `appProperties.ptAssetId` as
   an idempotency key. After a connection loss it queries the session offset and
   sends only the remaining bytes.
3. The row becomes `ready` only after Drive returns a file ID.
4. If the final upload response is lost, the adapter searches by `ptAssetId`
   before reporting failure.

The local storage adapter follows the same interface and exists for tests and
development only.

Deletion first reserves the SQLite row as `deleting`, then moves the file to
the storage trash and removes the row. The trash operation is idempotent; after
a lost response the row is not restored to `ready`. Unfinished rows are retried
periodically and finalized safely after a process restart.

## Deployment constraints

- Run one application replica per SQLite volume. Horizontal scaling requires a
  shared relational database adapter.
- The `/data` volume is mandatory in production; it contains the tag database.
- Uploads are buffered for signature validation, so the server enforces both a
  size limit and a small global concurrency limit. The browser starts with one
  worker, follows the server-reported limit after the status check and retries
  temporary saturation from another browser without discarding the selected file.
- `/healthz` is process liveness; `/readyz` also checks the configured storage
  and is used by the container healthcheck.
- A service account can upload only to a Google Workspace Shared Drive where it
  is a member. A folder shared from a personal My Drive is not sufficient.
- For personal Google Drive, use OAuth with a refresh token. The current folder
  model needs the full `drive` scope; use a dedicated Google account.
- A cloud container cannot reach ComfyUI at `127.0.0.1` on a user's workstation.
  Put both services on the same private host/network, or connect them through a
  private VPN/tunnel. Never publish the unprotected ComfyUI port directly.
