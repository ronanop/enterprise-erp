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
      SELECT employment_type, COUNT(*) FILTER (WHERE COALESCE(is_deleted,false)=false) AS active_n,
             COUNT(*) AS total
      FROM hr.hr_employment
      GROUP BY 1 ORDER BY active_n DESC
    """)
    print('EMPLOYMENT_TYPE:')
    for r in cur.fetchall(): print(r)

    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status AS emp_status,
             e.designation,
             e.email,
             e.mobile,
             e.date_of_joining,
             e.date_of_leaving,
             emp.employment_type,
             emp.status AS empment_status,
             emp.effective_from,
             emp.effective_to
      FROM master.master_employee e
      LEFT JOIN LATERAL (
        SELECT * FROM hr.hr_employment h
        WHERE h.employee_id = e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.effective_from DESC NULLS LAST
        LIMIT 1
      ) emp ON true
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          LOWER(COALESCE(emp.employment_type,'')) LIKE '%intern%'
          OR LOWER(COALESCE(e.designation,'')) LIKE '%intern%'
          OR LOWER(COALESCE(e.designation,'')) LIKE '%trainee%'
          OR LOWER(TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,''))) LIKE '%intern%'
        )
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    cols=[d[0] for d in cur.description]
    print(f'INTERNS_MATCH: {len(rows)}')
    for r in rows:
      d=dict(zip(cols,r))
      print(f"{d['employee_code']}|{d['name']}|status={d['emp_status']}|desig={d['designation']}|type={d['employment_type']}|doj={d['date_of_joining']}|dol={d['date_of_leaving']}|email={d['email']}")
