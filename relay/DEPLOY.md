# Running the relay

The relay stores and forwards **encrypted** changes. It cannot read your data. It does see which owner id is
syncing, when, roughly how much, and from which IP address.

## What you need to know first

- **ALLOWED_OWNER_IDS is required.** The relay refuses to start without it, so a forgotten setting can never
  turn it into free storage for strangers. Put in the owner id the app shows in Settings > Sync. Several ids
  can be listed, separated by commas.
- **The guest list is not a password.** An owner id is not secret. It keeps *unlisted* owners from storing
  anything on your relay. For an id that *is* listed, anyone who knows it can download that owner's
  encrypted changes (not read them) and, before the owner's first sync, claim its write key, which locks
  the real devices out until the relay's copy of that owner is deleted. So: keep the owner id private, sync
  one change right after you add the id, and if the app reports a write-key error, delete that owner's data
  on the relay (stop the relay, delete the volume, start again; the devices refill it).
- **Removing an id does not remove its data.** Data already stored stays readable by anyone holding that id.
  Delete the volume (or the owner) when you take an id off the list.
- **Several owners on one relay can download each other's encrypted data.** Fine for one person; keep it to
  your own ids.
- **Keep the log level at `log` or below.** `debug` prints owner ids. Limit connections per IP in the proxy.
- **The address must be a bare host.** The relay ignores any path, so `wss://host/secret-token/` protects
  nothing unless a proxy in front checks it.
- **Use `wss://`.** The app is served over HTTPS, so browsers only allow an encrypted WebSocket. The host
  must provide TLS (Fly.io, Railway and Render do; on a VPS use Caddy).
- **Proxy idle timeout above 30 seconds.** The relay sends a heartbeat every 30 seconds.
- **One machine, one volume.** The database is one SQLite file under `/app/data`. Do not scale to two
  machines. Take your own backups: the app's backup function writes a file that does not depend on any server.
- **Data on the relay is not your only copy.** Each device keeps a full copy, and the 24-word recovery phrase restores
  it. A relay that is lost is replaced by starting a new one: the devices upload their data again.

## Free: a relay with no disk

The relay is replaceable: every device keeps a full copy, and a relay that starts empty is refilled by the
devices (tested in WebKit: wipe the relay mid-use, then a new device still receives everything). So a free host
with no persistent disk works.

**Render free web service** (`render.yaml` at the repo root; $0, 750 instance hours a month covers one always-on
service; checked 2026-12-26 on render.com/docs/free):
- Spins down after 15 minutes with no inbound traffic and wakes on the next request or WebSocket connection,
  which takes about a minute. The first sync after an idle period is that much slower; the app works offline
  meanwhile.
- The filesystem is ephemeral (lost on spin-down, restart or redeploy), so the relay starts empty after every
  wake and the devices refill it. The write-key claim window above reopens each time, so the owner id matters
  more; keep it private.
- Render may restart it at any time. Whether an open but silent WebSocket keeps it awake is not documented;
  assume it does not.
- Not verified: the relay has not been run on Render (their account, a GitHub copy of the repo and the Node 24
  setting are needed). Do a first deploy and check `/health` and a real sync before relying on it.

Other free options exist but need a card on file: Google Cloud e2-micro (always-free, US regions, 30 GB disk,
1 GB outbound a month, a billing account is required), Oracle Cloud Always Free (persistent, 10 TB outbound,
idle machines can be reclaimed; the card requirement could not be verified), Koyeb free (512 MB, 2 GB SSD, card
required with a $29 hold, cancelled). Those give a persistent disk; the disk-less Render relay does not.

## Paid options (prices checked 2026-12-26 from the vendors' pricing pages; they change)

| Option | About | Notes |
| --- | --- | --- |
| Fly.io | $2.5–3 / month | Shared 256 MB machine + 1 GB volume, managed TLS, free snapshots. Keep one machine running (`auto_stop_machines = off`). |
| Small VPS + Caddy | $4–6 / month | DigitalOcean $4 droplet or Hetzner ~€5.5. Always on. You patch the OS and enable provider backups. |
| Railway | $5–7 / month | One volume, brief downtime on redeploy. |
| Render | ~$7 / month | Paid instance plus disk. |

Not suitable: Cloudflare Containers (disk is ephemeral) and Google Cloud Run (no persistent disk).

## Settings

| Variable | Meaning |
| --- | --- |
| `ALLOWED_OWNER_IDS` | Required. Owner ids, comma separated. |
| `PORT` | Default 4000. |
| `EVOLU_RELAY_MAX_OWNER_BYTES` | Optional cap per owner, e.g. `200MiB` (a size with a unit). |
| `EVOLU_RELAY_LOG_LEVEL` | `trace`…`silent`, default `log`. |

## Status of these files

`server.ts` and `policy.ts` are tested (unit tests, and a WebKit test against a running relay that admits one
owner and turns a stranger away). The clean-install-and-start sequence used by the Dockerfile was checked
without Docker. The Dockerfile itself has **not been built**: Docker is not installed on the machine this was
written on. Build and run it once locally before relying on it.
