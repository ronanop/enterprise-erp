from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u = url.replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(u, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.designation, e.date_of_joining, e.date_of_leaving,
             emp.employment_type, emp.payroll_eligible, emp.status AS empment_status,
             d.department_name
      FROM master.master_employee e
      LEFT JOIN organization.org_department d ON d.id = e.department_id
      LEFT JOIN LATERAL (
        SELECT employment_type, payroll_eligible, status FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          e.employee_code ILIKE 'INT%'
          OR e.designation ILIKE '%intern%'
          OR e.designation ILIKE '%trainee%'
          OR e.designation ILIKE '%apprentice%'
        )
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print(f'COUNT={len(rows)}')
    print('code|name|status|designation|doj|dol|emp_type|payroll_eligible|dept')
    for r in rows:
      print('|'.join('' if v is None else str(v) for v in r))
    # any inactive/deleted INT codes too?
    cur.execute("""
      SELECT employee_code, status, is_deleted, designation,
             TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,''))
      FROM master.master_employee
      WHERE employee_code ILIKE 'INT%'
      ORDER BY employee_code
    """)
    print('ALL_INT_CODES:')
    for r in cur.fetchall(): print(r)
