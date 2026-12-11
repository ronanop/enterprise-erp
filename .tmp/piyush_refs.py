from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u = url.replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
eid='8b7b285b-d0c2-4529-951f-b2329ba6abb4'
with psycopg.connect(u, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    # tables referencing employee_code text
    cur.execute("""
      SELECT table_schema, table_name, column_name
      FROM information_schema.columns
      WHERE column_name ILIKE '%employee_code%'
        AND table_schema NOT IN ('pg_catalog','information_schema')
      ORDER BY 1,2
    """)
    print('EMP_CODE_COLS:')
    for r in cur.fetchall(): print(r)
    # biometric
    for t in ['hr_biometric_user','hr_biometric_device_user','hr_device_employee_map','hr_biometric_punch']:
      cur.execute("""
        SELECT table_schema||'.'||table_name FROM information_schema.tables
        WHERE table_name=%s
      """, (t,))
      print('TBL', t, cur.fetchall())
    cur.execute("""
      SELECT table_schema||'.'||table_name FROM information_schema.tables
      WHERE table_name ILIKE '%bio%' OR table_name ILIKE '%device%map%'
      ORDER BY 1
    """)
    print('BIO_TABLES', cur.fetchall())
    # name fields
    cur.execute("""
      SELECT first_name, last_name, employee_code, company_id, branch_id, designation, date_of_joining
      FROM master.master_employee WHERE id=%s::uuid
    """, (eid,))
    print('NAME', cur.fetchone())
    # company prefix
    cur.execute("""
      SELECT company_code, company_name, employee_code_prefix
      FROM organization.org_company WHERE company_code='CACHETECH'
    """)
    print('TECH', cur.fetchone())
