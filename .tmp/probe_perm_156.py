import psycopg

url = [
    l.split('=', 1)[1].strip().strip('"').strip("'")
    for l in open('.env', encoding='utf-8')
    if l.startswith('DATABASE_URL=') and 'FALLBACK' not in l
][0].replace('postgresql+psycopg://', 'postgresql://')
UID = '044627e6-c2ae-4d6f-975e-5a009144e129'
with psycopg.connect(url) as c, c.cursor() as cur:
    cur.execute("select column_name from information_schema.columns where table_schema='foundation' and table_name='sec_user_org_scope'")
    print([r[0] for r in cur.fetchall()])
    cur.execute("select * from foundation.sec_user_org_scope where user_id=%s", (UID,))
    for r in cur.fetchall():
        print(r)
    cur.execute("select id, company_name from organization.org_company where id in ('b8b92e3e-6215-47ef-b9a5-4c4e482122bc','4a594594-fdce-4050-9d4b-11e3e5e147ac')")
    print(cur.fetchall())
    cur.execute("select id, branch_name, company_id from organization.org_branch where id in ('41ee1a43-efc9-410e-9a7b-bc82f8c29645','f0b36beb-260f-49e3-9e98-20710742571c')")
    print(cur.fetchall())
    cur.execute("select id, structure_name, company_id from payroll.pay_salary_structure where is_deleted=false and structure_name ilike '%%Navin%%'")
    print(cur.fetchall())
