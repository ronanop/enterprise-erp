import httpx
from pathlib import Path
# ESS integration health (ERP side) using local ESS key — tests ERP connection from HRMS perspective
base=None; key=None; tenant=None
with Path('.env').open(encoding='utf-8') as f:
  for line in f:
    line=line.strip()
    if line.startswith('ESS_INTEGRATION_BASE_URL='): base=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_API_KEY='): key=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_TENANT_ID='): tenant=line.split('=',1)[1].strip()
print('ESS base', base)
headers={'X-HRMS-Api-Key': key, 'Accept':'application/json'}
if tenant: headers['X-Tenant-Id']=tenant
# try common health paths under ESS integration
paths=['/health','','/employees?page_size=1']
# base already ends with /ess/integration
for p in ['/health', '/on-duty-requests?page_size=1&updated_since=2026-12-09T00:00:00Z']:
  url = base.rstrip('/') + p
  try:
    with httpx.Client(timeout=20.0, verify=True) as c:
      r=c.get(url, headers=headers)
      print(p, r.status_code, (r.text or '')[:220].replace('\n',' '))
  except Exception as e:
    print(p, 'ERR', e)
