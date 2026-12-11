from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
emp_id='64aa5fbe-8f44-4f5e-8b38-c51b6b280aed'
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT employee_code, TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')) AS name, status, date_of_joining
      FROM master.master_employee WHERE id=%s::uuid
    """, (emp_id,))
    print('EMP:', cur.fetchone())
    cur.execute("""
      SELECT es.id, es.document_number, es.status, es.effective_from, es.effective_to,
             es.ctc_amount, es.gross_amount, es.salary_structure_id, es.is_deleted, es.created_at
      FROM payroll.pay_employee_salary es
      WHERE es.employee_id=%s::uuid
      ORDER BY es.effective_from DESC NULLS LAST
    """, (emp_id,))
    sals=cur.fetchall()
    print('SALARY_ROWS:', len(sals))
    for r in sals: print(' ', r)
    # also soft-deleted
    cur.execute("""
      SELECT COUNT(*) FROM payroll.pay_employee_salary WHERE employee_id=%s::uuid
    """, (emp_id,))
    print('SALARY_ALL_COUNT', cur.fetchone()[0])
    cur.execute("""
      SELECT structure_code, structure_name, status, gross_ctc, employer_contribution,
             basic_amount, hra_amount, special_allowance, telephone_allowance,
             pf_percent, edli_admin_amount, is_deleted, updated_at
      FROM payroll.pay_salary_structure
      WHERE structure_code ILIKE '%CT5121%' OR structure_name ILIKE '%5121%' OR structure_name ILIKE '%Anand%Pandey%'
      ORDER BY updated_at DESC
    """)
    print('STRUCT_BY_CODE:')
    for r in cur.fetchall(): print(r)
    # any payroll run lines
    cur.execute("""
      SELECT rl.id, rl.gross_earnings, rl.total_deductions, rl.net_pay, rl.employer_contribution,
             LEFT(COALESCE(rl.component_breakdown_json::text,''), 400), rl.created_at
      FROM payroll.pay_payroll_run_line rl
      WHERE rl.employee_id=%s::uuid
      ORDER BY rl.created_at DESC LIMIT 5
    """, (emp_id,))
    print('RUN_LINES:', cur.fetchall())
