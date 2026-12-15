# Asset → HRMS pull integration API

Independent HRMS systems pull **assigned IT assets** from iConnect Asset Management using a shared API key.

## Preferred setup (env — no UI)

Sidebar HRMS Integration UI is hidden. Configure the key on the **ERP API** host:

```bash
# apps/api .env (or process env)
ASSET_INTEGRATION_API_KEY=ast_your_shared_secret_here
ASSET_INTEGRATION_TENANT_ID=<tenant-uuid>
# optional override (default below)
# ASSET_INTEGRATION_BASE_PATH=/api/v1/assets/integration
```

| Env (ERP API) | Required | Notes |
|---------------|----------|-------|
| `ASSET_INTEGRATION_API_KEY` | Yes | Shared secret; HRMS sends the same value |
| `ASSET_INTEGRATION_TENANT_ID` | Yes when key set | Tenant UUID the key maps to |
| `ASSET_INTEGRATION_BASE_PATH` | No | Default `/api/v1/assets/integration` |

Env keys have **no TTL**. Rotate by changing the env value and restarting the API. DB-rotated keys (`asset.integration.api_key`) still work as a fallback when the request key does not match env.

## Auth

| Header | Required | Notes |
|--------|----------|-------|
| `X-Asset-Integration-Key` | Yes | Same as `ASSET_INTEGRATION_API_KEY` |
| `X-Tenant-Id` | Optional | Speeds lookup; must match tenant when using env key |

No JWT on pull routes. Soft-deleted assets/employees are never returned. Match employees on `employee_code`.

## Base URL

```text
{API_ORIGIN}/api/v1/assets/integration
```

Local example: `http://127.0.0.1:8000/api/v1/assets/integration`

## Endpoints

| Method | Path | Auth | Filters |
|--------|------|------|---------|
| GET | `/settings` | JWT (Assets admin) | — |
| POST | `/rotate-key` | JWT (Assets admin) | body: `{ "ttl_days": 90 }` (DB key only) |
| POST | `/test` | JWT (Assets admin) | — |
| GET | `/health` | Integration key | — |
| GET | `/assigned-it-assets` | Integration key | `page`, `page_size`, `updated_since`, `employee_code` |

### Assigned IT assets item

```json
{
  "asset_name": "Laptop - DELL 7410",
  "serial_number": "B7RC793",
  "employee_code": "CT5249",
  "configuration": "i5 10th GEN 16/512GB"
}
```

Only **active/approved** assignments for `asset_domain=IT`.

## HRMS side — what to add

On the **HRMS** application (consumer), store the ERP pull connection in env (names can match your HRMS conventions):

```bash
# HRMS .env
ERP_ASSET_API_BASE_URL=http://127.0.0.1:8000/api/v1/assets/integration
ERP_ASSET_INTEGRATION_API_KEY=ast_your_shared_secret_here
ERP_ASSET_TENANT_ID=<tenant-uuid>
```

### Health check

```bash
curl -sS \
  -H "X-Asset-Integration-Key: $ERP_ASSET_INTEGRATION_API_KEY" \
  -H "X-Tenant-Id: $ERP_ASSET_TENANT_ID" \
  "$ERP_ASSET_API_BASE_URL/health"
```

### Pull assigned IT assets

```bash
curl -sS \
  -H "X-Asset-Integration-Key: $ERP_ASSET_INTEGRATION_API_KEY" \
  -H "X-Tenant-Id: $ERP_ASSET_TENANT_ID" \
  "$ERP_ASSET_API_BASE_URL/assigned-it-assets?page=1&page_size=100"
```

Optional filters:

```bash
# one employee
".../assigned-it-assets?employee_code=CT5249"

# incremental
".../assigned-it-assets?updated_since=2026-01-01T00:00:00Z&page=1&page_size=100"
```

### Response shape (`data`)

```json
{
  "items": [
    {
      "asset_name": "Laptop - DELL 7410",
      "serial_number": "B7RC793",
      "employee_code": "CT5249",
      "configuration": "i5 10th GEN 16/512GB"
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 100
}
```

### Minimal HRMS client (Node / TypeScript)

```ts
const base = process.env.ERP_ASSET_API_BASE_URL!;
const key = process.env.ERP_ASSET_INTEGRATION_API_KEY!;
const tenantId = process.env.ERP_ASSET_TENANT_ID!;

async function pullAssignedItAssets(page = 1, pageSize = 100) {
  const url = new URL(`${base}/assigned-it-assets`);
  url.searchParams.set("page", String(page));
  url.searchParams.set("page_size", String(pageSize));

  const res = await fetch(url, {
    headers: {
      "X-Asset-Integration-Key": key,
      "X-Tenant-Id": tenantId,
      Accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`Asset pull failed: ${res.status}`);
  const body = await res.json();
  return body.data as {
    items: Array<{
      asset_name: string | null;
      serial_number: string | null;
      employee_code: string | null;
      configuration: string | null;
    }>;
    total: number;
    page: number;
    page_size: number;
  };
}
```

Map each item into HRMS by `employee_code` (asset name, serial, configuration).

## Example (ERP local)

```bash
curl -sS -H "X-Asset-Integration-Key: $ASSET_INTEGRATION_API_KEY" \
  -H "X-Tenant-Id: $ASSET_INTEGRATION_TENANT_ID" \
  "http://127.0.0.1:8000/api/v1/assets/integration/health"
```
