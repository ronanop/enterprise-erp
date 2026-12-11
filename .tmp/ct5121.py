from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
code='CT5121'
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT id, employee_code,
             TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')) AS name,
             status, company_id, branch_id, date_of_joining
      FROM master.master_employee
      WHERE employee_code = %s OR employee_code ILIKE %s
         OR LOWER(TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,''))) LIKE %s
      LIMIT 10
    """, (code, f'%{code}%', f'%{code.lower()}%'))
    emps=cur.fetchall()
    print('EMPS:', emps)
    if not emps:
      cur.execute("""
        SELECT employee_code, TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,''))
        FROM master.master_employee
        WHERE employee_code ILIKE 'CT51%%' OR employee_code ILIKE '%%5121%%'
        ORDER BY employee_code LIMIT 30
      """)
      print('NEAR:', cur.fetchall())
      raise SystemExit(0)
    emp_id=emps[0][0]
    cur.execute("""
      SELECT es.id, es.document_number, es.status, es.effective_from, es.effective_to,
             es.ctc_amount, es.gross_amount, es.currency_code, es.salary_structure_id,
             es.created_at, es.updated_at, es.is_deleted
      FROM payroll.pay_employee_salary es
      WHERE es.employee_id = %s
      ORDER BY es.effective_from DESC NULLS LAST, es.created_at DESC
    """, (emp_id,))
    sals=cur.fetchall()
    print('SALARY_ROWS:', len(sals))
    for r in sals:
      print(' SAL', r)
    # structures linked + any structure code like CT5121
    cur.execute("""
      SELECT s.id, s.structure_code, s.structure_name, s.status,
             s.gross_ctc, s.basic_percent, s.hra_percent_of_basic, s.telephone_allowance,
             s.employer_contribution, s.basic_amount, s.hra_amount, s.special_allowance,
             s.ctc_amount, s.pf_percent, s.pf_wage_ceiling, s.edli_admin_amount,
             s.effective_from, s.effective_to, s.updated_at, s.is_deleted
      FROM payroll.pay_salary_structure s
      WHERE s.structure_code ILIKE %s
         OR s.structure_name ILIKE %s
         OR s.id IN (SELECT salary_structure_id FROM payroll.pay_employee_salary WHERE employee_id=%s AND salary_structure_id IS NOT NULL)
      ORDER BY s.updated_at DESC NULLS LAST
    """, (f'%{code}%', f'%{code}%', emp_id))
    structs=cur.fetchall()
    cols=['id','structure_code','structure_name','status','gross_ctc','basic_percent','hra_percent_of_basic','telephone_allowance','employer_contribution','basic_amount','hra_amount','special_allowance','ctc_amount','pf_percent','pf_wage_ceiling','edli_admin_amount','effective_from','effective_to','updated_at','is_deleted']
    print('STRUCTURES:', len(structs))
    for r in structs:
      print('---')
      for c,v in zip(cols,r):
        print(f'  {c}: {v}')
