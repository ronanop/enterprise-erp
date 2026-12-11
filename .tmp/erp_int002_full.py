import httpx, os, json
from pathlib import Path
ROOT=Path('.').resolve()
env={}
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1); env[k]=v.strip().strip('"').strip("'")
ess_base=env['ESS_INTEGRATION_BASE_URL'].rstrip('/')
headers={'X-ESS-Integration-Key': env['ESS_INTEGRATION_API_KEY'], 'Accept':'application/json', 'X-Tenant-Id': env['ESS_INTEGRATION_TENANT_ID']}
with httpx.Client(timeout=60.0, verify=True) as c:
  page=1
  while page<=20:
    r=c.get(ess_base+'/profiles', headers=headers, params={'page':page,'page_size':200})
    data=r.json().get('data') or {}
    items=data.get('items') or []
    for it in items:
      code=str(it.get('employee_code') or '').upper()
      if code in ('INT002','CT5357') or 'piyush' in str(it).lower():
        print('FULL_HIT:')
        print(json.dumps(it, default=str)[:2000])
    if len(items)<200: break
    page+=1
  # also check if CT5357 exists at all on ERP
  found_ct=False; found_int=False
  page=1
  while page<=20:
    r=c.get(ess_base+'/profiles', headers=headers, params={'page':page,'page_size':200})
    items=(r.json().get('data') or {}).get('items') or []
    for it in items:
      code=str(it.get('employee_code') or '').upper()
      if code=='CT5357': found_ct=True
      if code=='INT002': found_int=True
    if len(items)<200: break
    page+=1
  print('ERP_HAS_CT5357', found_ct, 'ERP_HAS_INT002', found_int)
