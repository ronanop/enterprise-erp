# Let's Encrypt DNS-01 (Cloudflare) on Coolify prod-app

Run on **`172.16.200.157`** (Coolify Traefik host). Issues trusted certs for:

- `erp.iconnectplus.in`
- `api.iconnectplus.in`
- `ess.iconnectplus.in`

Uses **Cloudflare DNS-01 only** (API token). Not Tunnel / orange-cloud proxy / HTTP-01.

## 1) Cloudflare API token

1. Open [API Tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token**.
2. Template **Edit zone DNS**, or custom:
   - **Zone – DNS – Edit**
   - **Zone – Zone – Read**
   - Zone Resources: **Specific zone** → `iconnectplus.in`
3. Copy the token once.

On the Coolify host:

```bash
sudo mkdir -p /etc/coolify-secrets
echo 'CF_DNS_API_TOKEN=paste_token_here' | sudo tee /etc/coolify-secrets/cloudflare-dns.env
sudo chmod 600 /etc/coolify-secrets/cloudflare-dns.env
```

Do **not** commit the token to git.

## 2) Configure Traefik DNS challenge

Copy this folder to the VM (or clone the repo), then:

```bash
cd /path/to/enterprise-erp/scripts/coolify/letsencrypt-dns01
sudo bash configure-traefik-dns01.sh
```

Or set the token inline:

```bash
sudo CF_DNS_API_TOKEN='...' bash configure-traefik-dns01.sh
```

## 3) Coolify domains (UI)

On each compose service **Domains** field (https://):

| Domain | Service |
|--------|---------|
| `https://erp.iconnectplus.in` | web |
| `https://api.iconnectplus.in` | api |
| `https://ess.iconnectplus.in` | employee-app |

Certificate resolver: **letsencrypt** (server default). Redeploy after saving.

## 4) Retire LAN self-signed default for iconnectplus hosts

After ACME succeeds:

```bash
sudo bash retire-lan-default-for-iconnectplus.sh
```

Keeps sslip.io LAN certs usable; stops `iconnectplus-lan` from being Traefik **default** for `*.iconnectplus.in`.

## 5) App env

Paste values from `app-env-https.env.snippet` into Coolify env. Rebuild **web**, redeploy api/web.

## 6) Verify (from a LAN workstation)

```powershell
powershell -File scripts/coolify/letsencrypt-dns01/verify-certs.ps1
```

Expect issuer **Let's Encrypt** for erp / api / ess.
