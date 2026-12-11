import httpx, os
from pathlib import Path
ROOT=Path('.').resolve()
env={}
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1); env[k]=v.strip().strip('"').strip("'")

# 1) ERP ESS side: what does ERP know about INT002 / CT5357 / Piyush
ess_base=env['ESS_INTEGRATION_BASE_URL'].rstrip('/')
ess_key=env['ESS_INTEGRATION_API_KEY']
ess_tenant=env['ESS_INTEGRATION_TENANT_ID']
headers={'X-ESS-Integration-Key': ess_key, 'Accept':'application/json', 'X-Tenant-Id': ess_tenant}
with httpx.Client(timeout=30.0, verify=True) as c:
  # try employees endpoints if any
  for path in ['/employees','/profiles','/health']:
    try:
      r=c.get(ess_base+path, headers=headers, params={'page_size':5})
      print('ERP', path, r.status_code, (r.text or '')[:180].replace('\n',' '))
    except Exception as e:
      print('ERP', path, 'ERR', e)

  # search employees pages for INT002 / CT5357 / piyush
  # if /employees works
  r=c.get(ess_base+'/employees', headers=headers, params={'page_size':500})
  print('ERP_EMPLOYEES_STATUS', r.status_code)
  if r.status_code==200:
    data=r.json().get('data') or {}
    items=data.get('items') or data.get('employees') or (data if isinstance(data,list) else [])
    print('ERP_EMP_COUNT', len(items) if isinstance(items,list) else type(items))
    if isinstance(items,list):
      hits=[]
      for it in items:
        code=str(it.get('employee_code') or it.get('code') or '').upper()
        name=str(it.get('name') or it.get('full_name') or f"{it.get('first_name','')} {it.get('last_name','')}").lower()
        email=str(it.get('email') or '').lower()
        if code in ('INT002','CT5357') or 'piyush' in name or 'ppal082003' in email or 'int002' in code.lower():
          hits.append({k:it.get(k) for k in list(it.keys())[:20]})
      print('ERP_HITS', len(hits))
      for h in hits:
        print(h)
  else:
    print((r.text or '')[:300])

  # attendance/on-duty for codes
  for code in ('INT002','CT5357'):
    r=c.get(ess_base+'/on-duty-requests', headers=headers, params={'employee_code':code,'page_size':5})
    print('ERP_OD', code, r.status_code, (r.text or '')[:220].replace('\n',' '))
