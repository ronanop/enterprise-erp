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
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='payroll' AND table_name='pay_payroll_policy' ORDER BY 1
    """)
    print('POLICY_COLS', [r[0] for r in cur.fetchall()])
    cur.execute('SELECT * FROM payroll.pay_payroll_policy WHERE COALESCE(is_deleted,false)=false LIMIT 5')
    cols=[d[0] for d in cur.description]
    for row in cur.fetchall():
      print('---POLICY---')
      for c,v in zip(cols,row):
        if v is not None and ('pf' in c.lower() or 'employer' in c.lower() or 'esi' in c.lower() or 'json' in c.lower() or c in ('policy_code','policy_name','status')):
          s=str(v)
          if len(s)>300: s=s[:300]+'...'
          print(f'{c}: {s}')

    # search any numeric 3250 in payroll schema via text cast of key money cols
    cur.execute("""
      SELECT 'structure' AS src, structure_code, employer_contribution::text, special_allowance::text, edli_admin_amount::text
      FROM payroll.pay_salary_structure
      WHERE employer_contribution::numeric=3250 OR special_allowance::numeric=3250 OR edli_admin_amount::numeric=3250
         OR employer_contribution::numeric=250 OR edli_admin_amount::numeric=250
      LIMIT 20
    """)
    print('STRUCT_HITS', cur.fetchall())

    # run lines component_breakdown containing 3250
    cur.execute("""
      SELECT id, employee_id, employer_contribution, LEFT(component_breakdown_json::text, 500)
      FROM payroll.pay_payroll_run_line
      WHERE component_breakdown_json::text LIKE '%3250%'
         OR employer_contribution::numeric BETWEEN 3249 AND 3251
      LIMIT 10
    """)
    print('RUN_3250', cur.fetchall())

    # audit: any structure where special != ctc - basic - hra - er - telephone
    cur.execute("""
      SELECT structure_code, gross_ctc, basic_amount, hra_amount, telephone_allowance,
             employer_contribution, special_allowance,
             (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - COALESCE(employer_contribution,0)) AS expected_special,
             (special_allowance - (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - COALESCE(employer_contribution,0))) AS delta
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
        AND ABS(special_allowance - (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - COALESCE(employer_contribution,0))) > 0.5
      LIMIT 30
    """)
    print('SPECIAL_MISMATCH:')
    for r in cur.fetchall(): print(r)
