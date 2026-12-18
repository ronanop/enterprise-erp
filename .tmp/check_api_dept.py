import psycopg, re, os
url = open('apps/api/.env').read() if os.path.exists('apps/api/.env') else open('.env').read()
m = re.search(r'DATABASE_URL\s*=\s*(\S+)', url).group(1)
m = m.replace('+psycopg','').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(m) as c, c.cursor() as cur:
    cur.execute("select column_name from information_schema.columns where table_schema='hr' and table_name='hr_integration_api_key' order by ordinal_position")
    print([r[0] for r in cur.fetchall()])
    cur.execute("select name, fields, endpoints, status, expires_at, last_used_at, is_deleted from hr.hr_integration_api_key order by created_at")
    for r in cur.fetchall(): print(r)
    cur.execute("""select count(*), count(e.department_id), count(em.work_location_text)
      from master.master_employee e left join hr.hr_employment em on em.employee_id=e.id and not em.is_deleted
      where not e.is_deleted""")
    print('total, with dept_id, with work_location_text:', cur.fetchone())
    cur.execute("""select e.employee_code, d.department_name, b.branch_name, em.work_location_text
      from master.master_employee e
      left join organization.org_department d on d.id=e.department_id
      left join organization.org_branch b on b.id=e.branch_id
      left join hr.hr_employment em on em.employee_id=e.id and not em.is_deleted
      where not e.is_deleted and e.employee_code in ('CT5357','CDPL5395','RS5220','CT2661','CT5121','CDPL0335')""")
    for r in cur.fetchall(): print(r)
