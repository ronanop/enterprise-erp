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
  rid='63a9754a-2767-4081-a25e-f1149a96d00a'
  r=c.get(f'{base.rstrip("/")}/on-duty-requests/{rid}', headers=headers)
  print('GET_ONE', r.status_code, (r.text or '')[:500])
  # list filter
  r2=c.get(f'{base.rstrip("/")}/on-duty-requests', headers=headers, params={'page_size':50})
  data=r2.json() if r2.status_code==200 else {}
  items=(data.get('data') or {}).get('items') or []
  match=[i for i in items if i.get('id')==rid or i.get('employee_code')=='CT5336']
  print('MATCH_COUNT', len(match))
  for i in match:
    print(json.dumps({k:i.get(k) for k in ['id','employee_code','status','duty_date','updated_at','reason']}, default=str))
