import httpx, os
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
  # paginate profiles looking for piyush / INT002 / CT5357
  page=1
  hits=[]
  while page<=20:
    r=c.get(ess_base+'/profiles', headers=headers, params={'page':page,'page_size':200})
    if r.status_code!=200:
      print('profiles fail', r.status_code); break
    data=r.json().get('data') or {}
    items=data.get('items') or []
    if not items: break
    for it in items:
      code=str(it.get('employee_code') or '').upper()
      name=str(it.get('name') or it.get('full_name') or f"{it.get('first_name','')} {it.get('last_name','')}").lower()
      email=str(it.get('email') or '').lower()
      if code in ('INT002','CT5357') or 'piyush' in name or 'ppal' in email or 'int002' in code:
        hits.append(it)
    total=data.get('total') or data.get('count')
    print(f'page {page} items={len(items)} total={total} hits_so_far={len(hits)}')
    if len(items)<200: break
    page+=1
  print('PROFILE_HITS', len(hits))
  for h in hits:
    keys=list(h.keys())
    slim={k:h.get(k) for k in keys if k in ('id','employee_code','first_name','last_name','name','full_name','email','status','updated_at','created_at','external_id','remote_id') or 'code' in k or 'name' in k or 'email' in k}
    print(slim)

# HRMS public integration hosts to try
hrms_hosts=[
  'https://hrms-prod.172.16.200.157.sslip.io/api/v1/hrms/integration',
  'https://api.iconnectplus.in/api/v1/hrms/integration',
]
# get api key from prod DB if stored hashed only - plaintext not available
import psycopg
u=env['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(u, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT table_schema||'.'||table_name FROM information_schema.tables
      WHERE table_name ILIKE '%integration%key%' OR table_name ILIKE '%api_key%'
      ORDER BY 1
    """)
    print('KEY_TABLES', cur.fetchall())
