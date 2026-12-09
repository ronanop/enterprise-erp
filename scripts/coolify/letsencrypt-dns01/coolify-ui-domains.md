# Coolify UI — attach domains (step 3)

On prod-app Coolify (`http://172.16.200.157:8000`):

1. Open the **Docker Compose** resource that runs `docker-compose.coolify.yml`.
2. For each service domain mapping:

| Coolify domain | Container / port |
|----------------|------------------|
| `https://erp.iconnectplus.in` | `web` → `3000` |
| `https://api.iconnectplus.in` | `api` → `8000` |
| `https://ess.iconnectplus.in` | `employee-app` → `3001` |

3. Server / resource **Certificate resolver** = `letsencrypt` (not None / custom only).
4. Save → **Redeploy**.
5. Proxy logs: look for `Certificate obtained successfully` / Cloudflare DNS challenge (not HTTP-01 bind errors).

Keep existing `*.sslip.io` domains if you still use them for LAN fallback.
