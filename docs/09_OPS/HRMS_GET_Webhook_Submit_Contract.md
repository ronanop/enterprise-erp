# HRMS ↔ ERP realtime — ERP consumer notes

**Canonical contract (FREEZE v1.1):** [`HRMS_ERP_Integration_API_Contract.md`](./HRMS_ERP_Integration_API_Contract.md)

Code mirror: `apps/api/src/modules/foundation/hrms_contract.py`

## ERP surfaces

| Direction | Endpoint / job |
|-----------|----------------|
| Inbound webhook | `POST /api/v1/hrms/webhooks/events` (HMAC `X-HRMS-Signature`, optional `X-HRMS-Timestamp` ±300s) |
| Outbound submit | `HrmsOutboundClient` → `/api/v1/hrms/integration/{leave\|on-duty\|wfh\|attendance-corrections}-requests` |
| Cancel | `POST …/{hrms_id}/cancel` with `{ "reason" }` |
| Attendance reconcile | Celery `foundation.hrms_attendance_sync` every **30s** |
| Request status reconcile | Celery `foundation.hrms_request_status_reconcile` hourly via `GET …/requests?updated_since=` |
| Full employee sync | Celery `foundation.hrms_integration_sync` hourly |

## Cutover checklist (ops)

1. ERP tenant HRMS settings: base `https://api.iconnectplus.in`, paths `/api/v1/hrms/integration/*`, API key, webhook secret, webhook + outbound enabled.
2. HRMS env: `HRMS_ERP_WEBHOOK_ENABLED=true`, `HRMS_ERP_WEBHOOK_URL=https://<erp-host>/api/v1/hrms/webhooks/events`, `HRMS_ERP_WEBHOOK_SECRET=<same>`.
3. Staging key `erp-ess-staging` with GET + write scopes, `attendance_limit≥500`, leave balance fields.
4. E2E: punch → GET/webhook; leave create → approve → status webhook; cancel while submitted.
