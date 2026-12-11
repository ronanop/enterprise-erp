import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))

import psycopg
from cryptography.fernet import Fernet, InvalidToken
import base64, hashlib

CIPHER='enc1:'
def make_f(key='change-me-in-production'):
  raw=key.encode()
  try: return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))
F=make_f()
def dec(v):
  if v is None: return None
  s=str(v)
  if not s: return None
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<decrypt_fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    # profile dob column
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='hr' AND table_name='hr_employee_profile'
        AND column_name ILIKE '%birth%' OR (table_schema='hr' AND table_name='hr_employee_profile' AND column_name ILIKE '%dob%')
    """)
    print('DOB_COLS', cur.fetchall())
    cur.execute("""
      SELECT e.id, e.employee_code,
             e.first_name, e.last_name, e.status, e.designation,
             e.date_of_joining, e.date_of_leaving, e.email, e.mobile,
             c.company_code, c.company_name,
             p.date_of_birth, p.gender,
             emp.employment_type, emp.status AS empment_status
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN hr.hr_employee_profile p ON p.employee_id=e.id AND COALESCE(p.is_deleted,false)=false
      LEFT JOIN LATERAL (
        SELECT employment_type, status FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          LOWER(COALESCE(e.first_name,'')) LIKE '%piyush%'
          OR LOWER(COALESCE(e.last_name,'')) LIKE '%piyush%'
          OR e.employee_code IN ('CT5357','INT002','CDPL5178')
        )
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print('NAME_MATCHES', len(rows))
    for r in rows:
      (eid,code,fn,ln,status,desig,doj,dol,em,mob,cc,cn,dob,gender,etype,estatus)=r
      email=dec(em); mobile=dec(mob); dob_plain=dec(dob) if dob else None
      # if dob is date type not encrypted
      if dob is not None and not (isinstance(dob,str) and str(dob).startswith(CIPHER)):
        dob_plain=str(dob)
      print('---')
      print('code:', code)
      print('name:', fn, ln)
      print('status:', status, 'employment:', etype, estatus)
      print('company:', cc, cn)
      print('designation:', desig)
      print('doj:', doj, 'dol:', dol)
      print('email:', email)
      print('mobile:', mobile)
      print('dob:', dob_plain, 'gender:', dec(gender) if isinstance(gender,str) and str(gender).startswith(CIPHER) else gender)

    # also search by decrypted email containing piyush@cachedigitech
    cur.execute("""
      SELECT e.employee_code, e.first_name, e.last_name, e.email, e.status
      FROM master.master_employee e
      WHERE COALESCE(e.is_deleted,false)=false
    """)
    hits=[]
    for code,fn,ln,em,status in cur.fetchall():
      plain=dec(em) or ''
      low=plain.lower()
      if 'piyush' in low and ('cachedigitech' in low or 'cache' in low):
        hits.append((code,fn,ln,plain,status))
      elif low in ('piyush@cachedigitech.com','piyush@cacheidigtech.com','piyush@cachedigitech.in'):
        hits.append((code,fn,ln,plain,status))
    print('EMAIL_HITS_piyush@cache*', hits)
