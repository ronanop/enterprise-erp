from pathlib import Path
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break

engine = create_engine(url, connect_args={"connect_timeout": 15})
with engine.connect() as c:
    print("db", c.execute(text("select current_database(), inet_server_addr()")).fetchone())
    for table in ("hr_leave_type", "hr_leave_balance"):
        cols = c.execute(
            text(
                """
                select column_name, data_type, is_nullable
                from information_schema.columns
                where table_schema='hr' and table_name=:t
                order by ordinal_position
                """
            ),
            {"t": table},
        ).fetchall()
        print(f"\n{table}:")
        for col in cols:
            print(" ", col)
    print("\nemployee tenant?")
    cols = c.execute(
        text(
            """
            select column_name from information_schema.columns
            where table_schema='master' and table_name='master_employee'
              and column_name in ('tenant_id','company_id','branch_id')
            """
        )
    ).fetchall()
    print(cols)
