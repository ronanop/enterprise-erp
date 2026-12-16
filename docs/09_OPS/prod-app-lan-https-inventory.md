# Prod-app (`172.16.200.157`) — LAN HTTPS inventory (2026-12-03)

Read-only discovery. Goal: trusted HTTPS for **`erp.iconnectplus.in`** on LAN without exposing the VM.

## Mind map

```mermaid
flowchart TB
  subgraph users [LAN_Users]
    Browser[Browser]
  end

  subgraph dns [Cloudflare_DNS]
    ERPA["A erp → 172.16.200.157 grey"]
    ESSC["CNAME ess → cfargotunnel orange"]
    ESSAPI["CNAME ess-api → cfargotunnel orange"]
    APIMISS["api.iconnectplus.in MISSING"]
  end

  subgraph vm [prod_app_172_16_200_157]
    Traefik[coolify-proxy Traefik v3.8]
    LANCert[iconnectplus-lan self-signed DEFAULT]
    ACMEempty[acme.json EMPTY http-01]
    Routes[iconnectplus-lan-routes.yaml]
    Apply[/opt/apply-https.sh refreshes route IPs]

    subgraph erpStack [ERP_Coolify_ol4d]
      Web[web:3000]
      Api[api:8000]
      EssPwa[employee-app:3001]
      Redis1[redis]
      Rabbit1[rabbitmq]
      Celery1[celery]
    end

    subgraph hrmsStack [HRMS_Coolify_fljai]
      HWeb[hrms web]
      HApi[hrms api]
    end

    Tunnel[cloudflared-ess-api]
  end

  subgraph public [Internet_via_Tunnel]
    EssApiPublic[ess-api.iconnectplus.in]
    EssPublic[ess.iconnectplus.in]
  end

  Browser -->|"https://erp.iconnectplus.in"| ERPA
  ERPA --> Traefik
  Traefik --> LANCert
  Traefik --> Routes
  Routes --> Web
  Routes --> Api
  Routes --> EssPwa
  Apply --> Routes

  EssApiPublic --> Tunnel
  EssPublic --> Tunnel
  Tunnel -->|"Docker network ol4d → api:8000"| Api

  Browser -.->|"sslip.io still works"| Traefik
```

## What is running

| Component | Status | Notes |
|-----------|--------|-------|
| Coolify + proxy + db + redis + sentinel | Up | UI `:8000` |
| ERP stack `ol4dqgpzjehkaalrxewcpmcd` | Up | web, api (healthy), employee-app, redis, rabbitmq, celery (unhealthy beat/worker) |
| HRMS stack `fljaifvk1vcmzxbmizfbgy1y` | Up | separate compose on same VM |
| `cloudflared-ess-api` | Up | public tunnel for `ess` + `ess-api` (ERP net only; auto-healed by `/opt/heal-ess-tunnel.sh`) |
| system `cloudflared` service | inactive | tunnel is Docker, not systemd |

## TLS today

- Traefik ACME: **HTTP-01** (cannot work for private A record).
- `acme.json`: **0 bytes** (no LE certs stored).
- `iconnectplus-lan-tls.yaml`: sets **defaultCertificate** = self-signed LAN cert (SANs include `*.iconnectplus.in`).
- Routes use `tls: {}` **without** `certResolver` → always self-signed for `erp.iconnectplus.in`.

## DNS today

| Name | Record | Proxied |
|------|--------|---------|
| `erp.iconnectplus.in` | A `172.16.200.157` | No (LAN) |
| `api.iconnectplus.in` | **missing** | — |
| `ess.iconnectplus.in` | CNAME → cfargotunnel | Yes |
| `ess-api.iconnectplus.in` | CNAME → cfargotunnel | Yes |

## App env today (ERP)

- `FRONTEND_URL=https://erp-prod.172.16.200.157.sslip.io`
- `NEXT_PUBLIC_API_URL=https://api-prod.172.16.200.157.sslip.io/api/v1`
- `CORS_ORIGINS` already includes `https://erp.iconnectplus.in`

## Safe change boundary

**Touch:** Traefik ACME → DNS-01, ERP `web-https`/`api-https` `certResolver`, LAN default cert, optional `api` DNS A, ERP URL env after verify.

**Do not touch:** `cloudflared-ess-api`, HRMS stack, Coolify DB, Postgres/MinIO VMs, ess Cloudflare CNAMEs (unless explicitly requested).

---

## Applied 2026-12-03 (reversible)

| Change | Result |
|--------|--------|
| Traefik ACME HTTP-01 → Cloudflare DNS-01 | Done |
| `api` A → `172.16.200.157` (grey) | Created |
| Split routes: LE for `erp`/`api`, LAN for sslip | Done |
| Replaced default cert with **sslip-only** SANs | Done (old LAN cert backed up) |
| `coolify-proxy` joined ERP docker network `ol4d…` | Required so Coolify docker routers reach backends |
| `/opt/apply-https.sh` patched to re-join that network | Done |

**Working now**

- `https://erp.iconnectplus.in` → **Let's Encrypt**, HTTP 200
- `https://api.iconnectplus.in` → **Let's Encrypt**, health 200
- `https://erp-prod.172.16.200.157.sslip.io` → still LAN cert, HTTP 200
- Tunnel `ess-api` / CF `ess` → unchanged

**Rollback**

```bash
sudo bash /data/coolify/proxy/backups/le-dns01-20261203053926/ROLLBACK.sh
# and/or restore sslip-only backup under /data/coolify/proxy/backups/sslip-only-*
```

**Still recommended (Coolify UI, low risk)**

- Set `FRONTEND_URL=https://erp.iconnectplus.in`
- Set `NEXT_PUBLIC_API_URL=https://api.iconnectplus.in/api/v1` and **rebuild web**
- Do **not** re-enable old `iconnectplus-lan` cert as `defaultCertificate` if it includes `*.iconnectplus.in` SANs (blocks ACME)
