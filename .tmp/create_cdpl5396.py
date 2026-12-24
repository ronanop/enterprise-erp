"""Create CDPL5396 Kanika Arora on prod VM DB 172.16.200.159."""
import os, sys, json
from pathlib import Path
from datetime import datetime, date, timezone
from uuid import uuid4

ROOT = Path(r"D:/erp-main/enterprise-erp")
from dotenv import load_dotenv
load_dotenv(ROOT / ".env")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))

import psycopg
from security.field_crypto import encrypt_str, decrypt_str, pii_lookup

COMPANY_ID = "b8b92e3e-6215-47ef-b9a5-4c4e482122bc"  # Cache Digitech
BRANCH_ID = "41ee1a43-efc9-410e-9a7b-bc82f8c29645"   # Head Office
DEPT_ID = "67893e78-2df0-42f6-8828-137dacdc85f9"     # Technical
MANAGER_ID = "86c18e1d-3f56-4d98-9890-3070b89f50c7"  # CDPL5195 Sourabh Kumar
TENANT_ID = "860b11e8-e664-44ad-8996-52b399cf7d47"
SHIFT_ID = "27b79d95-f98c-49a8-abaf-d25add7ca72b"    # General Shift used by peers

CODE = "CDPL5396"
FIRST = "Kanika"
LAST = "Arora"
EMAIL = "Kanika@cachedigitech.com"
MOBILE = "9311034045"
DESIG = "Compliance Lead"
DOJ = date(2026, 12, 22)

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")
now = datetime.now(timezone.utc)

with psycopg.connect(url, connect_timeout=15) as conn:
    conn.autocommit = False
    with conn.cursor() as cur:
        cur.execute("LOCK TABLE master.master_employee IN SHARE ROW EXCLUSIVE MODE")
        cur.execute("SELECT count(*) FROM master.master_employee WHERE employee_code=%s", (CODE,))
        if cur.fetchone()[0]:
            raise SystemExit("ALREADY_EXISTS")
        cur.execute(
            "SELECT employee_code FROM master.master_employee WHERE email_lookup=%s OR mobile_lookup=%s",
            (pii_lookup(EMAIL), pii_lookup(MOBILE)),
        )
        clash = cur.fetchall()
        if clash:
            raise SystemExit(f"CONTACT_CLASH {clash}")

        cur.execute("""
          SELECT id, employee_code, TRIM(first_name||' '||last_name), company_id, status, is_deleted
          FROM master.master_employee WHERE id=%s
        """, (MANAGER_ID,))
        mgr = cur.fetchone()
        if not mgr or str(mgr[3]) != COMPANY_ID or mgr[5]:
            raise SystemExit(f"MANAGER_MISMATCH {mgr}")

        cur.execute("""
          SELECT id FROM foundation.sec_user
          WHERE id='0d6307de-dbb2-4d24-ad06-d96a53988862' AND COALESCE(is_deleted,false)=false
        """)
        actor_row = cur.fetchone()
        if not actor_row:
            cur.execute("""
              SELECT id FROM foundation.sec_user
              WHERE COALESCE(is_deleted,false)=false AND status='active'
              ORDER BY last_login_at DESC NULLS LAST LIMIT 1
            """)
            actor_row = cur.fetchone()
        actor = actor_row[0]

        cur.execute("""
          SELECT id FROM hr.hr_designation
          WHERE company_id=%s AND lower(designation_name)=lower(%s) AND COALESCE(is_deleted,false)=false
        """, (COMPANY_ID, DESIG))
        desig_row = cur.fetchone()
        if desig_row:
            desig_id = desig_row[0]
            print("DESIG_EXISTS", desig_id)
        else:
            desig_id = uuid4()
            cur.execute("""
              INSERT INTO hr.hr_designation (
                id, branch_id, designation_code, designation_name, job_level, status,
                created_at, created_by, updated_at, updated_by, tenant_id, company_id, is_deleted, version
              ) VALUES (%s,%s,'DES-COMPLIANCE-LEAD',%s,'lead','active',%s,%s,%s,%s,%s,%s,false,1)
            """, (desig_id, BRANCH_ID, DESIG, now, actor, now, actor, TENANT_ID, COMPANY_ID))
            print("DESIG_NEW", desig_id)

        emp_id = uuid4()
        cur.execute("""
          INSERT INTO master.master_employee (
            id, employee_code, first_name, last_name, email, email_lookup,
            mobile, mobile_lookup, designation, date_of_joining, date_of_leaving,
            reporting_manager_id, department_id, branch_id, company_id, tenant_id,
            user_id, status, is_hiring_manager, is_manager, is_recruiter, is_hr,
            is_deleted, version, created_at, created_by, updated_at, updated_by
          ) VALUES (
            %s,%s,%s,%s,%s,%s,
            %s,%s,%s,%s,NULL,
            %s,%s,%s,%s,%s,
            NULL,'active',false,false,false,false,
            false,1,%s,%s,%s,%s
          )
        """, (
            emp_id, CODE, FIRST, LAST, encrypt_str(EMAIL), pii_lookup(EMAIL),
            encrypt_str(MOBILE), pii_lookup(MOBILE), DESIG, DOJ,
            MANAGER_ID, DEPT_ID, BRANCH_ID, COMPANY_ID, TENANT_ID,
            now, actor, now, actor,
        ))

        profile_id = uuid4()
        skills = json.dumps({"tags": ["office_staff"], "deployed_at": "Cache"})
        cur.execute("""
          INSERT INTO hr.hr_employee_profile (
            id, tenant_id, company_id, branch_id, employee_id,
            skills_json, face_auth_enabled, status,
            is_deleted, version, created_at, created_by, updated_at, updated_by
          ) VALUES (%s,%s,%s,%s,%s,%s::jsonb,false,'active',false,1,%s,%s,%s,%s)
        """, (profile_id, TENANT_ID, COMPANY_ID, BRANCH_ID, emp_id, skills, now, actor, now, actor))

        cur.execute("""
          SELECT document_number FROM hr.hr_employment
          WHERE company_id=%s AND document_number LIKE 'EMPL-2026-%%'
          ORDER BY document_number DESC LIMIT 1
        """, (COMPANY_ID,))
        last = cur.fetchone()
        n = int(last[0].split("-")[-1]) + 1 if last else 1
        emp_doc = f"EMPL-2026-{n:06d}"
        cur.execute("""
          INSERT INTO hr.hr_employment (
            id, document_number, employee_id, employment_type, date_of_joining,
            work_location_text, lifecycle_source, payroll_eligible, status,
            tenant_id, company_id, branch_id, is_deleted, version,
            created_at, created_by, updated_at, updated_by, currency_code, ctc_amount, notice_period_days
          ) VALUES (
            %s,%s,%s,'permanent',%s,
            'Delhi','manual_create',true,'active',
            %s,%s,%s,false,1,
            %s,%s,%s,%s,'INR',NULL,NULL
          )
        """, (uuid4(), emp_doc, emp_id, DOJ, TENANT_ID, COMPANY_ID, BRANCH_ID, now, actor, now, actor))

        cur.execute("""
          INSERT INTO hr.hr_designation_assignment (
            id, employee_id, designation_id, effective_from, effective_to, is_primary, status,
            created_at, created_by, updated_at, updated_by, tenant_id, company_id, branch_id, is_deleted, version
          ) VALUES (%s,%s,%s,%s,NULL,true,'active',%s,%s,%s,%s,%s,%s,%s,false,1)
        """, (uuid4(), emp_id, desig_id, DOJ, now, actor, now, actor, TENANT_ID, COMPANY_ID, BRANCH_ID))

        cur.execute("""
          SELECT document_number FROM hr.hr_shift_assignment
          WHERE company_id=%s AND document_number LIKE 'SFA-GEN-%%'
          ORDER BY document_number DESC LIMIT 1
        """, (COMPANY_ID,))
        last_s = cur.fetchone()
        sn = int(last_s[0].split("-")[-1]) + 1 if last_s else 1
        sfa = f"SFA-GEN-{sn:04d}"
        cur.execute("""
          INSERT INTO hr.hr_shift_assignment (
            id, document_number, employee_id, shift_id, effective_from, effective_to, status,
            created_at, created_by, updated_at, updated_by, tenant_id, company_id, branch_id, is_deleted, version
          ) VALUES (%s,%s,%s,%s,%s,NULL,'active',%s,%s,%s,%s,%s,%s,%s,false,1)
        """, (uuid4(), sfa, emp_id, SHIFT_ID, DOJ, now, actor, now, actor, TENANT_ID, COMPANY_ID, BRANCH_ID))

        cur.execute("""
          SELECT id, leave_type_code FROM hr.hr_leave_type
          WHERE company_id=%s AND COALESCE(is_deleted,false)=false AND status='active'
          ORDER BY leave_type_code
        """, (COMPANY_ID,))
        leave_types = cur.fetchall()
        for lt_id, lt_code in leave_types:
            cur.execute("""
              INSERT INTO hr.hr_leave_balance (
                id, employee_id, leave_type_id, balance_year,
                opening_balance, accrued, used, closing_balance, status,
                created_at, created_by, updated_at, updated_by,
                tenant_id, company_id, branch_id, is_deleted, version
              ) VALUES (%s,%s,%s,2026,0,0,0,0,'open',%s,%s,%s,%s,%s,%s,%s,false,1)
            """, (uuid4(), emp_id, lt_id, now, actor, now, actor, TENANT_ID, COMPANY_ID, BRANCH_ID))
        print("LEAVE_TYPES", [c for _, c in leave_types])

        conn.commit()
        print("COMMITTED", emp_id, emp_doc, sfa)

        cur.execute("""
          SELECT e.employee_code, e.first_name, e.last_name, e.status, e.designation, e.date_of_joining,
                 e.email, e.mobile, c.company_name, b.branch_name, d.department_name,
                 rm.employee_code, TRIM(rm.first_name||' '||rm.last_name),
                 p.skills_json, emp.employment_type, emp.work_location_text, emp.payroll_eligible, emp.document_number,
                 dg.designation_name, s.shift_name
          FROM master.master_employee e
          JOIN organization.org_company c ON c.id=e.company_id
          JOIN organization.org_branch b ON b.id=e.branch_id
          JOIN organization.org_department d ON d.id=e.department_id
          JOIN master.master_employee rm ON rm.id=e.reporting_manager_id
          JOIN hr.hr_employee_profile p ON p.employee_id=e.id AND COALESCE(p.is_deleted,false)=false
          JOIN hr.hr_employment emp ON emp.employee_id=e.id AND COALESCE(emp.is_deleted,false)=false
          JOIN hr.hr_designation_assignment da ON da.employee_id=e.id AND COALESCE(da.is_deleted,false)=false
          JOIN hr.hr_designation dg ON dg.id=da.designation_id
          JOIN hr.hr_shift_assignment sa ON sa.employee_id=e.id AND COALESCE(sa.is_deleted,false)=false
          JOIN hr.hr_shift s ON s.id=sa.shift_id
          WHERE e.employee_code=%s
        """, (CODE,))
        r = cur.fetchone()
        print("VERIFY")
        print(" code/name/status", r[0], r[1], r[2], r[3])
        print(" designation/doj", r[4], r[5])
        print(" email", decrypt_str(r[6]))
        print(" mobile", decrypt_str(r[7]))
        print(" company/branch/dept", r[8], r[9], r[10])
        print(" manager", r[11], r[12])
        print(" skills", r[13])
        print(" employment", r[14], r[15], r[16], r[17])
        print(" designation_assignment", r[18])
        print(" shift", r[19])
        cur.execute("SELECT count(*) FROM hr.hr_leave_balance WHERE employee_id=%s", (emp_id,))
        print(" leave_balances", cur.fetchone()[0])
