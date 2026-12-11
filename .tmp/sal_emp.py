from pathlib import Path
import psycopg, json
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    # any jsonb with 3250
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             es.ctc_amount, es.gross_amount, es.status, es.effective_from,
             s.structure_code, s.employer_contribution, s.special_allowance, s.gross_ctc
      FROM payroll.pay_employee_salary es
      JOIN master.master_employee e ON e.id=es.employee_id
      LEFT JOIN payroll.pay_salary_structure s ON s.id=es.salary_structure_id
      WHERE COALESCE(es.is_deleted,false)=false
      ORDER BY es.updated_at DESC NULLS LAST
      LIMIT 30
    """)
    print('EMP_SALARIES:')
    for r in cur.fetchall():
      print(r)

    # components amounts around 3250/3000
    cur.execute("""
      SELECT c.component_code, c.component_name, esc.amount, e.employee_code, s.structure_code
      FROM payroll.pay_employee_salary_component esc
      JOIN payroll.pay_salary_component c ON c.id=esc.salary_component_id
      JOIN payroll.pay_employee_salary es ON es.id=esc.employee_salary_id
      JOIN master.master_employee e ON e.id=es.employee_id
      LEFT JOIN payroll.pay_salary_structure s ON s.id=es.salary_structure_id
      WHERE COALESCE(esc.is_deleted,false)=false
        AND esc.amount::numeric IN (3250, 3000, 250, 2750, 18200, 17950)
      ORDER BY esc.amount DESC, e.employee_code
      LIMIT 50
    """)
    print('COMP_MATCH:')
    for r in cur.fetchall(): print(r)

    cur.execute("""
      SELECT component_code, component_name, component_class
      FROM payroll.pay_salary_component
      WHERE COALESCE(is_deleted,false)=false
      ORDER BY component_code
    """)
    print('COMPONENTS:')
    for r in cur.fetchall(): print(r)
