from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    # Latest active salary assignment per employee + structure PF fields
    cur.execute("""
      WITH latest AS (
        SELECT DISTINCT ON (es.employee_id)
          es.employee_id, es.id AS emp_salary_id, es.ctc_amount, es.gross_amount,
          es.effective_from, es.effective_to, es.status AS sal_status,
          es.salary_structure_id
        FROM payroll.pay_employee_salary es
        WHERE COALESCE(es.is_deleted,false)=false
          AND es.status = 'active'
        ORDER BY es.employee_id, es.effective_from DESC NULLS LAST, es.created_at DESC NULLS LAST
      )
      SELECT
        e.employee_code,
        TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS emp_name,
        e.status AS emp_status,
        l.gross_amount AS monthly_gross,
        l.ctc_amount AS annual_or_ctc,
        l.effective_from,
        s.structure_code,
        s.employer_contribution,
        s.special_allowance,
        s.basic_amount,
        s.hra_amount,
        s.telephone_allowance,
        s.gross_ctc,
        s.pf_percent,
        s.pf_wage_ceiling,
        s.edli_admin_amount
      FROM latest l
      JOIN master.master_employee e ON e.id = l.employee_id
      LEFT JOIN payroll.pay_salary_structure s ON s.id = l.salary_structure_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall(); cols=[d[0] for d in cur.description]
    print(f'ACTIVE_ASSIGNMENTS: {len(rows)}')
    print('code|name|monthly_gross|er_contrib(M)|special|basic|hra|gross_ctc|pf%|ceiling|edli')
    er_vals={}
    for r in rows:
      d=dict(zip(cols,r))
      er=d['employer_contribution']
      er_vals[str(er)] = er_vals.get(str(er),0)+1
      print(f"{d['employee_code']}|{d['emp_name']}|gross={d['monthly_gross']}|M={er}|sp={d['special_allowance']}|basic={d['basic_amount']}|hra={d['hra_amount']}|ctc={d['gross_ctc']}|pf%={d['pf_percent']}|ceil={d['pf_wage_ceiling']}|edli={d['edli_admin_amount']}")
    print('---M_DIST---')
    for k,v in sorted(er_vals.items(), key=lambda x: -x[1]):
      print(k, v)
