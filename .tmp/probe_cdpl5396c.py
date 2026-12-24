import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(r"D:/erp-main/enterprise-erp")
load_dotenv(ROOT / ".env")
import psycopg

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")
COMPANY = "b8b92e3e-6215-47ef-b9a5-4c4e482122bc"

with psycopg.connect(url, connect_timeout=15) as conn:
    cur = conn.cursor()
    cur.execute("""
      SELECT n.nspname, c.relname, a.attname
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(con.conkey)
      JOIN pg_class rc ON rc.oid = con.confrelid
      JOIN pg_namespace rn ON rn.oid = rc.relnamespace
      WHERE con.contype='f' AND rn.nspname='master' AND rc.relname='master_employee'
        AND a.attname='employee_id'
      ORDER BY 1,2
    """)
    tables = cur.fetchall()

    cur.execute("""
      SELECT e.id, e.employee_code
      FROM master.master_employee e
      WHERE e.employee_code IN ('CDPL5370','CDPL5285','CDPL5271','CDPL5395','CDPL5394','CDPL5195')
    """)
    peers = cur.fetchall()
    print("PEERS", peers)

    for schema, table, col in tables:
        counts = []
        for eid, code in peers:
            cur.execute(f'SELECT count(*) FROM {schema}.{table} WHERE {col}=%s', (eid,))
            counts.append(f"{code}:{cur.fetchone()[0]}")
        print(f"{schema}.{table}", " ".join(counts))

    cur.execute("""
      SELECT table_schema, table_name
      FROM information_schema.tables
      WHERE table_name ILIKE '%designation%' OR table_name ILIKE '%location%' OR table_name ILIKE '%sequence%' OR table_name ILIKE '%number%'
      ORDER BY 1,2
    """)
    print("MASTERISH", cur.fetchall())

    cur.execute("""
      SELECT id, designation_name, company_id, is_deleted
      FROM hr.hr_designation
      WHERE designation_name ILIKE '%compliance%'
    """)
    print("DESIG", cur.fetchall())
