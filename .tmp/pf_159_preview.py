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
      SELECT COUNT(*) FILTER (WHERE employer_contribution::numeric = 3250) AS n3250,
             COUNT(*) FILTER (WHERE COALESCE(is_deleted,false)=false AND employer_contribution::numeric = 3250) AS n3250_active,
             COUNT(*) AS total
      FROM payroll.pay_salary_structure
    """)
    print('STRUCTURES', cur.fetchone())
    # verify residual math for a few
    cur.execute("""
      SELECT structure_code, gross_ctc, basic_amount, hra_amount, COALESCE(telephone_allowance,0),
             employer_contribution, special_allowance,
             (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - employer_contribution) AS expected_sp
      FROM payroll.pay_salary_structure
      WHERE employer_contribution::numeric = 3250 AND COALESCE(is_deleted,false)=false
      LIMIT 5
    """)
    print('SAMPLE_MATH:')
    for r in cur.fetchall(): print(r)
    cur.execute("""
      SELECT COUNT(*) FROM payroll.pay_employee_salary_component esc
      JOIN payroll.pay_salary_component c ON c.id=esc.salary_component_id
      WHERE esc.amount::numeric=3250 AND COALESCE(esc.is_deleted,false)=false
    """)
    print('EMP_COMP_3250', cur.fetchone())
