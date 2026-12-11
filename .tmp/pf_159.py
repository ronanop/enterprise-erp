from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
# swap host to 159, keep same user/pass
u = url.replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
print('HOST:', '172.16.200.159')
with psycopg.connect(u, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr(), current_database()')
    print('CONNECTED:', cur.fetchone())
    cur.execute("""
      WITH latest AS (
        SELECT DISTINCT ON (es.employee_id)
          es.employee_id, es.ctc_amount, es.gross_amount, es.effective_from,
          es.salary_structure_id, es.status
        FROM payroll.pay_employee_salary es
        WHERE COALESCE(es.is_deleted,false)=false
          AND es.status = 'active'
        ORDER BY es.employee_id, es.effective_from DESC NULLS LAST, es.created_at DESC NULLS LAST
      )
      SELECT
        e.employee_code,
        TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS emp_name,
        l.gross_amount,
        s.structure_code,
        s.employer_contribution AS M,
        s.special_allowance,
        s.basic_amount,
        s.hra_amount,
        s.gross_ctc,
        s.edli_admin_amount
      FROM latest l
      JOIN master.master_employee e ON e.id = l.employee_id
      LEFT JOIN payroll.pay_salary_structure s ON s.id = l.salary_structure_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print(f'ACTIVE_ASSIGNMENTS: {len(rows)}')
    dist={}
    for code,name,gross,sc,M,sp,basic,hra,ctc,edli in rows:
      key=str(M)
      dist[key]=dist.get(key,0)+1
      flag=''
      try:
        if M is not None and abs(float(M)-3250)<0.5: flag=' <<<3250'
        elif M is not None and abs(float(M)-3000)<0.5: flag=' <<<3000'
      except: pass
      print(f'{code}|{name}|gross={gross}|M={M}|sp={sp}|basic={basic}|struct={sc}{flag}')
    print('---M_DIST---')
    for k,v in sorted(dist.items(), key=lambda x:-x[1]):
      print(k, v)
    # CT5121 specifically
    cur.execute("""
      SELECT e.employee_code, TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) ,
             es.id, es.status, es.gross_amount, es.ctc_amount, es.effective_from,
             s.structure_code, s.employer_contribution, s.special_allowance
      FROM master.master_employee e
      LEFT JOIN payroll.pay_employee_salary es ON es.employee_id=e.id AND COALESCE(es.is_deleted,false)=false
      LEFT JOIN payroll.pay_salary_structure s ON s.id=es.salary_structure_id
      WHERE e.employee_code='CT5121'
      ORDER BY es.effective_from DESC NULLS LAST
    """)
    print('CT5121:', cur.fetchall())
    # any 3250 anywhere in structures
    cur.execute("""
      SELECT structure_code, employer_contribution, special_allowance, gross_ctc, status
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
        AND (employer_contribution::numeric BETWEEN 3249 AND 3251
             OR employer_contribution::numeric BETWEEN 2999 AND 3001)
      ORDER BY employer_contribution DESC, structure_code
      LIMIT 40
    """)
    print('STRUCT_3000_3250:')
    for r in cur.fetchall(): print(r)
