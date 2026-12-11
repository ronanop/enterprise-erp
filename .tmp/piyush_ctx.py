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
    # companies
    cur.execute("""
      SELECT id, company_code, company_name, status
      FROM organization.org_company
      WHERE COALESCE(is_deleted,false)=false
      ORDER BY company_code
    """)
    print('COMPANIES:')
    for r in cur.fetchall(): print(r)
    # INT002 and CT5357
    for code in ('INT002','CT5357'):
      cur.execute("""
        SELECT e.id, e.employee_code, TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
               e.status, e.company_id, e.branch_id, e.department_id, e.designation,
               e.date_of_joining, e.user_id, c.company_code, c.company_name
        FROM master.master_employee e
        LEFT JOIN organization.org_company c ON c.id=e.company_id
        WHERE e.employee_code=%s
      """, (code,))
      print(f'EMP_{code}:', cur.fetchall())
    # related row counts for INT002
    cur.execute("SELECT id FROM master.master_employee WHERE employee_code='INT002'")
    emp=cur.fetchone()
    if emp:
      eid=emp[0]
      for schema,table,col in [
        ('hr','hr_employment','employee_id'),
        ('hr','hr_attendance','employee_id'),
        ('hr','hr_leave_request','employee_id'),
        ('hr','hr_leave_balance','employee_id'),
        ('payroll','pay_employee_salary','employee_id'),
        ('hr','hr_on_duty_request','employee_id'),
        ('hr','hr_wfh_request','employee_id'),
      ]:
        try:
          cur.execute(f"SELECT COUNT(*) FROM {schema}.{table} WHERE {col}=%s AND COALESCE(is_deleted,false)=false", (eid,))
          print(f'  {schema}.{table}:', cur.fetchone()[0])
        except Exception as ex:
          conn.rollback()
          print(f'  {schema}.{table}: ERR {ex}')
