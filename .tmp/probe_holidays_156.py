import json
import psycopg

url = [
    l.split('=', 1)[1].strip().strip('"').strip("'")
    for l in open('.env', encoding='utf-8')
    if l.startswith('DATABASE_URL=') and 'FALLBACK' not in l
][0].replace('postgresql+psycopg://', 'postgresql://')
COMPANIES = ('4a594594-fdce-4050-9d4b-11e3e5e147ac', '34698d92-cfb5-4ad2-be9b-0f918bd61e6e')
with psycopg.connect(url) as c, c.cursor() as cur:
    cur.execute(
        "select company_id, calendar_code, calendar_year, status, holidays_json "
        "from hr.hr_holiday_calendar where COALESCE(is_deleted,false)=false and calendar_year=2026"
    )
    for r in cur.fetchall():
        tag = 'NAVIN-CO' if str(r[0]) in COMPANIES else ''
        print(r[0], r[1], r[2], r[3], tag)
        hj = r[4] if isinstance(r[4], list) else json.loads(r[4] or '[]')
        for h in hj:
            ds = str(h.get('date') or h.get('holiday_date') or '')
            if '2026-08-11' <= ds <= '2026-12-16':
                print('   ', h)
