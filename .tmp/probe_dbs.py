import re
from pathlib import Path
import psycopg

env = Path('.env').read_text(encoding='utf-8')
envvm = Path('.env.vm').read_text(encoding='utf-8') if Path('.env.vm').exists() else ''


def urls():
    out = {}
    for name, txt in (('.env DATABASE_URL', env), ('.env FALLBACK', env), ('.env.vm DATABASE_URL', envvm)):
        key = 'DATABASE_URL_FALLBACK' if 'FALLBACK' in name else 'DATABASE_URL'
        m = re.search(rf'^{key}=(.+)$', txt, re.M)
        if m:
            out[name] = m.group(1).strip().replace('postgresql+psycopg://', 'postgresql://')
    return out


def host_of(u):
    return re.sub(r':[^:@/]+@', ':***@', u)


for name, u in urls().items():
    print('==', name, host_of(u))
    try:
        c = psycopg.connect(u, connect_timeout=6)
        cu = c.cursor()
        cu.execute("select count(*) from payroll.pay_payslip")
        print('  payslips', cu.fetchone())
        cu.execute("select count(*), max(created_at) from payroll.pay_payroll_run")
        print('  runs', cu.fetchone())
        cu.execute("select document_number, status, gross_salary, total_deductions, net_salary, payslip_json->'period'->>'code', created_at from payroll.pay_payslip where payslip_json::text ilike '%VPL5381%' or payslip_json::text ilike '%Navin%' order by created_at")
        for r in cu.fetchall():
            print('   ', r)
        c.close()
    except Exception as e:
        print('  ERR', str(e)[:150])
