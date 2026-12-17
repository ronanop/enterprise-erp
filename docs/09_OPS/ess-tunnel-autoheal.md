# ESS Cloudflare tunnel — fail-proof (Coolify-safe)

## Why redeploy used to break it

`cloudflared` lived **outside** Coolify compose. After each Coolify recreate:

1. ERP containers move to a **new Docker network endpoint**
2. The old host-managed tunnel container still pointed at a **dead network id**
3. `docker start` failed → Cloudflare **Error 1033** / HTTP **530**
4. Mobile app showed **API request failed**

Relogin / branch change does not matter — **Coolify recreate of the stack** was the trigger.

## Fail-proof design (two layers)

### Layer 1 — tunnel inside Coolify compose (primary)

In `docker-compose.coolify.yml`, service `cloudflared-ess`:

- Same **default** network as `api` + `employee-app` (never `coolify`)
- Profile: `ess-public-tunnel` (**prod only**)
- Redeploy recreates tunnel **with** the stack → no stale network

**Prod Coolify env (required once):**

```bash
COMPOSE_PROFILES=ess-public-tunnel
CLOUDFLARE_TUNNEL_TOKEN=<Zero Trust tunnel token>
```

Token source on prod-app today: `/etc/cloudflared/ess-tunnel.token` (do not commit).

**Test-app:** do **not** set the profile/token (second connector breaks prod).

After first compose deploy that shows a labeled tunnel running:

```bash
sudo bash scripts/ops/migrate-ess-tunnel-into-compose.sh
```

That removes host-managed `cloudflared-ess-api` so only one connector remains.

### Layer 2 — host auto-heal (backup)

Still installed on prod-app:

| Unit | Role |
|------|------|
| `ess-tunnel-boot.service` | After reboot |
| `heal-ess-tunnel.timer` | Every **15s** |
| `heal-ess-tunnel-watch.service` | Container + **network** Docker events (~3s debounce) |

Heal reconnects / recreates host fallback, or restarts compose-managed tunnel. Public probe watches for CF 1033.

## What you still see during a deploy

While Coolify restarts `api` / `employee-app`, ESS may be briefly unreachable (**same window as the API itself being down**). That is normal. You should **not** get a stuck 1033 for minutes/hours anymore.

## Verify after any redeploy

```bash
curl -sS https://ess-api.iconnectplus.in/api/v1/health
# expect: {"success":true,...}  — not HTTP 530 / error code 1033
```

No need to babysit five deploys/day once Layer 1 is enabled.
