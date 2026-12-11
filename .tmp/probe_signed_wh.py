import hashlib, hmac, json, time, uuid
import httpx
from pathlib import Path

# load secret from local .env (same shared secret intended for prod)
secret=None
url=None
enabled=None
tenant=None
sslv=None
with Path('.env').open(encoding='utf-8') as f:
  for line in f:
    line=line.strip()
    if line.startswith('HRMS_ERP_WEBHOOK_SECRET='):
      secret=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('HRMS_ERP_WEBHOOK_URL='):
      url=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('HRMS_ERP_WEBHOOK_ENABLED='):
      enabled=line.split('=',1)[1].strip()
    elif line.startswith('HRMS_ERP_WEBHOOK_TENANT_ID='):
      tenant=line.split('=',1)[1].strip()
    elif line.startswith('HRMS_ERP_WEBHOOK_SSL_VERIFY='):
      sslv=line.split('=',1)[1].strip()
print('LOCAL_ENV enabled=', enabled, 'url=', url, 'tenant=', tenant, 'ssl=', sslv, 'secret_len=', len(secret or ''))

body = {
  "event_id": f"evt_probe_{uuid.uuid4().hex[:16]}",
  "event_type": "on_duty.status_changed",
  "occurred_at": "2026-12-09T07:27:01.593621+00:00",
  "employee_code": "CT5336",
  "resource": {
    "id": "63a9754a-2767-4081-a25e-f1149a96d00a",
    "status": "approved",
    "previous_status": "submitted",
    "duty_date": "2026-12-09",
    "portion": "full_day",
  },
}
raw = json.dumps(body, separators=(',', ':')).encode('utf-8')
sig = 'sha256=' + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
headers = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'Idempotency-Key': body['event_id'],
  'X-HRMS-Event-Id': body['event_id'],
  'X-HRMS-Timestamp': str(int(time.time())),
  'X-HRMS-Signature': sig,
  'X-Tenant-Id': tenant,
}
with httpx.Client(timeout=20.0, verify=True, follow_redirects=False) as c:
  r = c.post(url, content=raw, headers=headers)
  print('SIGNED_POST', r.status_code)
  print((r.text or '')[:800])
