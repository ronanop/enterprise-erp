import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg
url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT document_number, employment_type, status, work_location_text, payroll_eligible, lifecycle_source
      FROM hr.hr_employment
      WHERE company_id='b8b92e3e-6215-47ef-b9a5-4c4e482122bc' AND COALESCE(is_deleted,false)=false
      ORDER BY created_at DESC LIMIT 5
    """)
    print('EMPLOYMENT_SAMPLES', cur.fetchall())
    cur.execute("""
      SELECT column_name, udt_name FROM information_schema.columns
      WHERE table_schema='master' AND table_name='master_employee'
        AND column_name IN ('email','mobile','email_lookup','mobile_lookup','status')
    """)
    print('EMP_COLS', cur.fetchall())
    # how emails stored - raw
    cur.execute("SELECT email, LEFT(email,30), email_lookup FROM master.master_employee WHERE employee_code='CDPL5391'")
    print('RAW_EMAIL_SAMPLE', cur.fetchone())
