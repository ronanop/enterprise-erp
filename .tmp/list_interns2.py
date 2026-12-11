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
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='hr' AND table_name='hr_employment' ORDER BY ordinal_position
    """)
    print('EMPLOYMENT_COLS', [r[0] for r in cur.fetchall()])
    cur.execute("""
      SELECT designation, COUNT(*) FROM master.master_employee
      WHERE COALESCE(is_deleted,false)=false
        AND (designation ILIKE '%intern%' OR designation ILIKE '%trainee%' OR designation ILIKE '%apprentice%')
      GROUP BY 1
    """)
    print('DESIG_COUNTS', cur.fetchall())
    cur.execute("""
      SELECT designation_code, designation_name FROM hr.hr_designation
      WHERE COALESCE(is_deleted,false)=false
        AND (designation_name ILIKE '%intern%' OR designation_name ILIKE '%trainee%' OR designation_code ILIKE '%intern%')
    """)
    print('HR_DESIG', cur.fetchall())
    # management group
    cur.execute("""
      SELECT employment_type, COUNT(*) FROM hr.hr_management_group
      WHERE COALESCE(is_deleted,false)=false GROUP BY 1
    """)
    print('MGMT', cur.fetchall())
    # text search across employee for intern
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.designation, e.email, e.date_of_joining, e.date_of_leaving,
             emp.employment_type, emp.status AS empment_status
      FROM master.master_employee e
      LEFT JOIN LATERAL (
        SELECT employment_type, status FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          e.designation ILIKE '%intern%' OR e.designation ILIKE '%trainee%' OR e.designation ILIKE '%apprentice%'
          OR emp.employment_type ILIKE '%intern%' OR emp.employment_type ILIKE '%trainee%'
        )
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print('MATCH', len(rows))
    for r in rows: print(r)
    # also check distinct designations sample for clues
    cur.execute("""
      SELECT designation, COUNT(*) FROM master.master_employee
      WHERE COALESCE(is_deleted,false)=false AND status='active'
      GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 40
    """)
    print('TOP_DESIG:')
    for r in cur.fetchall(): print(r)
