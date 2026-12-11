"""Fix prod 159: employer_contribution 3250 -> 3000, special_allowance += 250. Read-modify in transaction."""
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

with psycopg.connect(u, connect_timeout=10) as conn:
  conn.autocommit = False
  with conn.cursor() as cur:
    cur.execute("SELECT inet_server_addr(), current_database()")
    print('CONNECTED', cur.fetchone())

    cur.execute("""
      SELECT id, structure_code, employer_contribution, special_allowance,
             gross_ctc, basic_amount, hra_amount, COALESCE(telephone_allowance,0) AS tel,
             ctc_amount, version
      FROM payroll.pay_salary_structure
      WHERE employer_contribution::numeric = 3250
        AND COALESCE(is_deleted,false)=false
      FOR UPDATE
    """)
    rows = cur.fetchall()
    print(f'TO_FIX: {len(rows)}')
    if not rows:
      conn.rollback()
      raise SystemExit('nothing to fix')

    now = datetime.now(timezone.utc)
    updated = 0
    for (sid, code, er, sp, gross, basic, hra, tel, ctc, ver) in rows:
      new_er = 3000
      new_sp = float(sp) + 250  # residual shifts by exactly 250
      # verify residual
      expected = float(gross) - float(basic) - float(hra) - float(tel) - new_er
      if abs(expected - new_sp) > 0.51:
        # recompute from formula if stored special was already off
        new_sp = round(expected)
      cur.execute("""
        UPDATE payroll.pay_salary_structure
        SET employer_contribution = %s,
            special_allowance = %s,
            updated_at = %s,
            version = COALESCE(version,0) + 1
        WHERE id = %s
          AND employer_contribution::numeric = 3250
      """, (new_er, new_sp, now, sid))
      updated += cur.rowcount

    # post-check residual
    cur.execute("""
      SELECT structure_code, employer_contribution, special_allowance,
             (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - employer_contribution) AS expected_sp,
             ABS(special_allowance - (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - employer_contribution)) AS delta
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
        AND employer_contribution::numeric = 3000
        AND structure_code IN (
          SELECT structure_code FROM payroll.pay_salary_structure
          WHERE id = ANY(%s)
        )
      LIMIT 5
    """, ([r[0] for r in rows],))
    # simpler verify all previously-3250 now 3000 and balanced
    cur.execute("""
      SELECT COUNT(*) FILTER (WHERE employer_contribution::numeric = 3250) AS still_3250,
             COUNT(*) FILTER (WHERE employer_contribution::numeric = 3000) AS now_3000
      FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
    """)
    print('AFTER_COUNTS', cur.fetchone())

    cur.execute("""
      SELECT COUNT(*) FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false
        AND employer_contribution::numeric = 3000
        AND ABS(special_allowance - (gross_ctc - basic_amount - hra_amount - COALESCE(telephone_allowance,0) - employer_contribution)) > 0.5
    """)
    print('MISMATCH_3000', cur.fetchone()[0])

    cur.execute("""
      SELECT structure_code, employer_contribution, special_allowance, gross_ctc
      FROM payroll.pay_salary_structure
      WHERE structure_code IN ('SS-CT5121','SS-CT2686','SS-CDPL5294')
    """)
    print('SAMPLES:')
    for r in cur.fetchall(): print(r)

    # active assignments still linked — M comes from structure, no separate copy
    cur.execute("""
      SELECT e.employee_code, s.employer_contribution, s.special_allowance
      FROM payroll.pay_employee_salary es
      JOIN master.master_employee e ON e.id=es.employee_id
      JOIN payroll.pay_salary_structure s ON s.id=es.salary_structure_id
      WHERE e.employee_code='CT5121' AND COALESCE(es.is_deleted,false)=false AND es.status='active'
    """)
    print('CT5121_AFTER', cur.fetchone())

    print(f'UPDATED_ROWS={updated}')
    conn.commit()
    print('COMMITTED')
