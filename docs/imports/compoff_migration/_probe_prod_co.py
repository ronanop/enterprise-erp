from pathlib import Path
from urllib.parse import quote_plus, urlparse
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
env_url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        env_url = line.split("=", 1)[1].strip()
        break
u = urlparse(env_url)
url = f"postgresql+psycopg://{quote_plus(u.username or '')}:{quote_plus(u.password or '')}@172.16.200.159:{u.port or 5432}/hrms"
e = create_engine(url, connect_args={"connect_timeout": 12})
with e.connect() as c:
    print("db", c.execute(text("select current_database(), inet_server_addr()")).fetchone())
    print(
        "CO balances open",
        c.execute(
            text(
                """
                select count(*), coalesce(sum(b.closing_balance),0), coalesce(sum(b.used),0)
                from hr.hr_leave_balance b
                join hr.hr_leave_type lt on lt.id=b.leave_type_id
                where b.is_deleted=false and b.status='open' and upper(lt.leave_type_code)='CO'
                """
            )
        ).fetchone(),
    )
    print(
        "history rows",
        c.execute(
            text(
                """
                select count(*) from hr.hr_leave_adjustment
                where is_deleted=false and reason like '[history:%'
                """
            )
        ).scalar(),
    )
    print(
        "CO leave types",
        c.execute(
            text(
                """
                select c.company_code, lt.id::text
                from hr.hr_leave_type lt
                join organization.org_company c on c.id=lt.company_id
                where lt.is_deleted=false and upper(lt.leave_type_code)='CO'
                """
            )
        ).fetchall(),
    )
