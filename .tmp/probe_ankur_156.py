import json
import psycopg

url = [
    l.split('=', 1)[1].strip().strip('"').strip("'")
    for l in open('.env', encoding='utf-8')
    if l.startswith('DATABASE_URL=') and 'FALLBACK' not in l
][0].replace('postgresql+psycopg://', 'postgresql://')
EMP = 'a804d5ad-c893-4a90-bbc6-71fd7e937e01'
CO = 'b8b92e3e-6215-47ef-b9a5-4c4e482122bc'
with psycopg.connect(url) as c, c.cursor() as cur:
    cur.execute("select employee_code, first_name, last_name, date_of_joining, status, company_id, branch_id from master.master_employee where id=%s", (EMP,))
    print('emp', cur.fetchall())
    cur.execute("select to_char(attendance_date,'YYYY-MM'), status, count(*) from hr.hr_attendance where employee_id=%s and coalesce(is_deleted,false)=false group by 1,2 order by 1,2", (EMP,))
    print('att', cur.fetchall())
    cur.execute("select id, salary_structure_id, effective_from, ctc_amount, gross_amount, status from payroll.pay_employee_salary where employee_id=%s and is_deleted=false", (EMP,))
    print('salary', cur.fetchall())
    cur.execute("select id, period_code, period_name, start_date, end_date, status, payroll_year, payroll_month from payroll.pay_payroll_period where company_id=%s and is_deleted=false order by start_date", (CO,))
    for r in cur.fetchall():
        print('period', r)
    cur.execute("select id, document_number, payroll_period_id, status from payroll.pay_payroll_run where company_id=%s and is_deleted=false order by created_at", (CO,))
    for r in cur.fetchall():
        print('run', r)
    cur.execute("select document_number, status, gross_salary, total_deductions, net_salary, payroll_run_id, payslip_json->'period' from payroll.pay_payslip where employee_id=%s and is_deleted=false order by created_at", (EMP,))
    for r in cur.fetchall():
        print('slip', r)

