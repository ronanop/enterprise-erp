# Check if prod HRMS process likely emits webhooks: look at attendance.updated webhook by seeing if ERP attendance for CT5336 today matches on_duty
import httpx, json
from pathlib import Path
base=key=tenant=None
with Path('.env').open(encoding='utf-8') as f:
  for line in f:
    line=line.strip()
    if line.startswith('ESS_INTEGRATION_BASE_URL='): base=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_API_KEY='): key=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_TENANT_ID='): tenant=line.split('=',1)[1].strip()
headers={'X-ESS-Integration-Key': key, 'Accept':'application/json', 'X-Tenant-Id': tenant}
with httpx.Client(timeout=20.0, verify=True) as c:
  r=c.get(base.rstrip('/')+'/attendance', headers=headers, params={'employee_code':'CT5336','date_from':'2026-12-09','date_to':'2026-12-09','page_size':10})
  print('ATT', r.status_code, (r.text or '')[:600])
