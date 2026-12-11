import httpx
from pathlib import Path
base=key=tenant=None
with Path('.env').open(encoding='utf-8') as f:
  for line in f:
    line=line.strip()
    if line.startswith('ESS_INTEGRATION_BASE_URL='): base=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_API_KEY='): key=line.split('=',1)[1].strip().strip('"').strip("'")
    elif line.startswith('ESS_INTEGRATION_TENANT_ID='): tenant=line.split('=',1)[1].strip()
headers={
  'X-ESS-Integration-Key': key,
  'Accept':'application/json',
  'X-Tenant-Id': tenant,
}
with httpx.Client(timeout=20.0, verify=True) as c:
  for p in ['/health', '/on-duty-requests?page_size=1']:
    r=c.get(base.rstrip('/')+p, headers=headers)
    print(p, r.status_code, (r.text or '')[:300].replace('\n',' '))
