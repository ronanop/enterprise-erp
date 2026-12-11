"""INT002 Piyush Pal -> CT5357 permanent (code+name). Prod 159 only."""
from pathlib import Path
from datetime import datetime, timezone
import psycopg

ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u = url.replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')

OLD='INT002'
NEW='CT5357'
with psycopg.connect(u, connect_timeout=10) as conn:
  conn.autocommit = False
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr(), current_database()')
    print('CONNECTED', cur.fetchone())

    cur.execute("""
      SELECT id, employee_code, first_name, last_name, status, company_id
      FROM master.master_employee
      WHERE employee_code=%s AND COALESCE(is_deleted,false)=false
      FOR UPDATE
    """, (OLD,))
    row = cur.fetchone()
    if not row:
      conn.rollback()
      raise SystemExit(f'{OLD} not found')
    eid, code, fn, ln, status, company_id = row
    print('BEFORE', row)

    cur.execute("""
      SELECT id, employee_code FROM master.master_employee
      WHERE employee_code=%s AND COALESCE(is_deleted,false)=false
    """, (NEW,))
    clash = cur.fetchone()
    if clash:
      conn.rollback()
      raise SystemExit(f'Target {NEW} already exists: {clash}')

    # clean last name: "Pal ( CT5357)" -> "Pal"
    new_last = (ln or '').strip()
    if 'CT5357' in new_last or '(' in new_last:
      new_last = 'Pal'
    if not new_last:
      new_last = 'Pal'

    now = datetime.now(timezone.utc)
    cur.execute("""
      UPDATE master.master_employee
      SET employee_code = %s,
          last_name = %s,
          updated_at = %s,
          version = COALESCE(version,0) + 1
      WHERE id = %s AND employee_code = %s
    """, (NEW, new_last, now, eid, OLD))
    print('EMP_UPDATE', cur.rowcount)

    # ensure employment_type permanent
    cur.execute("""
      UPDATE hr.hr_employment
      SET employment_type = 'permanent',
          updated_at = %s,
          version = COALESCE(version,0) + 1
      WHERE employee_id = %s
        AND COALESCE(is_deleted,false)=false
        AND COALESCE(employment_type,'') <> 'permanent'
    """, (now, eid))
    print('EMPLOYMENT_TYPE_FIX', cur.rowcount)

    # verify
    cur.execute("""
      SELECT e.employee_code, e.first_name, e.last_name, e.status, c.company_code, c.company_name,
             emp.employment_type, emp.status
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN LATERAL (
        SELECT employment_type, status FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE e.id=%s
    """, (eid,))
    print('AFTER', cur.fetchone())

    cur.execute("SELECT COUNT(*) FROM master.master_employee WHERE employee_code=%s", (OLD,))
    print('OLD_CODE_LEFT', cur.fetchone()[0])
    cur.execute("""
      SELECT employee_code FROM master.master_employee
      WHERE employee_code ILIKE 'INT%%' AND COALESCE(is_deleted,false)=false
      ORDER BY 1
    """)
    print('REMAINING_INT', [r[0] for r in cur.fetchall()])

    conn.commit()
    print('COMMITTED')
