import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg
url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT e.employee_code, e.company_id, e.department_id, d.department_name, d.company_id, d.department_code
      FROM master.master_employee e
      JOIN organization.org_department d ON d.id=e.department_id
      WHERE e.employee_code IN ('CDPL5364','CDPL5308','CDPL5391','CDPL5348')
    """)
    for r in cur.fetchall(): print(r)
    cur.execute("""
      SELECT id, department_code, department_name, company_id, branch_id, status, is_deleted
      FROM organization.org_department
      WHERE department_name ILIKE 'Sales' OR department_code ILIKE '%SALE%'
    """)
    print('SALES_ANY', cur.fetchall())
    # employment sample columns
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='hr' AND table_name='hr_employment' ORDER BY ordinal_position
    """)
    print('EMPLOYMENT_COLS', [r[0] for r in cur.fetchall()])
    # email uniqueness for official
    from cryptography.fernet import Fernet
    import base64, hashlib
    def make_f(key='change-me-in-production'):
      raw=key.encode()
      try: return Fernet(raw)
      except Exception:
        digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
        return Fernet(base64.urlsafe_b64encode(digest))
    F=make_f()
    def enc(s):
      return 'enc1:'+F.encrypt(s.encode()).decode()
    import hmac
    def lookup(s):
      return hmac.new(b'change-me-in-production', s.strip().lower().encode(), hashlib.sha256).hexdigest()
    for mail in ['puneet@cachedigitech.com','Puneet@cachedigitech.com','puneetnicsi92@gmail.com']:
      cur.execute("SELECT employee_code FROM master.master_employee WHERE email_lookup=%s OR LOWER(email)=LOWER(%s)", (lookup(mail), mail))
      print('EMAIL_CLASH', mail, cur.fetchall())
