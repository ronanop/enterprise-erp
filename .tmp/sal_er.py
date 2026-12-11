from pathlib import Path
import psycopg
from decimal import Decimal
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
      SELECT structure_code, structure_name, status,
             gross_ctc, basic_percent, hra_percent_of_basic, telephone_allowance,
             employer_contribution, basic_amount, hra_amount, special_allowance, ctc_amount,
             edli_admin_amount, pf_percent, pf_wage_ceiling, updated_at
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
      ORDER BY updated_at DESC NULLS LAST
      LIMIT 40
    """)
    cols=[d[0] for d in cur.description]
    rows=cur.fetchall()
    print('STRUCTURES', len(rows))
    for r in rows:
      d=dict(zip(cols,r))
      er=d['employer_contribution']
      # highlight 3000/3250
      flag=''
      if er is not None:
        try:
          v=float(er)
          if abs(v-3250)<0.5: flag=' <<<3250'
          elif abs(v-3000)<0.5: flag=' <<<3000'
        except: pass
      print(f"{d['structure_code']}|er={er}|sp={d['special_allowance']}|ctc={d['ctc_amount']}|gross={d['gross_ctc']}|basic={d['basic_amount']}|hra={d['hra_amount']}|edli={d['edli_admin_amount']}|pf%={d['pf_percent']}{flag}")

    cur.execute("""
      SELECT employer_contribution::text, COUNT(*)
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
      GROUP BY 1 ORDER BY COUNT(*) DESC
    """)
    print('ER_DIST:')
    for r in cur.fetchall(): print(r)

    # employee salaries with 3250 employer on run lines / components
    cur.execute("""
      SELECT COUNT(*) FILTER (WHERE employer_contribution::numeric BETWEEN 3249 AND 3251) AS c3250,
             COUNT(*) FILTER (WHERE employer_contribution::numeric BETWEEN 2999 AND 3001) AS c3000,
             COUNT(*) AS total
      FROM payroll.pay_payroll_run_line
      WHERE COALESCE(is_deleted,false)=false
    """)
    print('RUN_LINE_ER', cur.fetchone())
