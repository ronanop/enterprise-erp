"""Promote local DEMOCO Zoho CRM data → production Postgres + MinIO.

Safety:
  - Only touches rows with organization.org_company DEMOCO id
  - Does not modify other org companies / tenants
  - Uses session_replication_role=replica during CRM wipe+load (FK deferred)
  - Copies missing Zoho-created master_employee rows first
  - Syncs s3://cache-erp-bucket/crm/* from local MinIO → prod MinIO

Usage (from erp-api container with VPN to LAN):
  PROD_PG_PASSWORD=... \\
  PROD_S3_ENDPOINT_URL=http://172.16.200.158:9000 \\
  PROD_AWS_ACCESS_KEY_ID=erp_minio \\
  PROD_AWS_SECRET_ACCESS_KEY=... \\
  python -m scripts.zoho_crm_promote_local_to_prod
"""

from __future__ import annotations

import io
import os
import sys
import time
from urllib.parse import quote_plus

import boto3
from botocore.client import Config
from sqlalchemy import create_engine, text

DEMOCO_ID = "d8cb39fc-d732-4b48-aa33-929185e63cb0"
TENANT_ID = "2afc4fac-45db-434f-a49a-2cc9eebd2387"

LOCAL_DB = os.environ.get(
    "LOCAL_DATABASE_URL",
    "postgresql+psycopg://erp-postgres:erp-postgres@erp-postgres:5432/erp",
)
PROD_DB = os.environ.get(
    "PROD_DATABASE_URL",
    f"postgresql+psycopg://erp-postgres:{quote_plus(os.environ.get('PROD_PG_PASSWORD', ''))}"
    f"@172.16.200.159:5432/erp",
)

LOCAL_S3 = {
    "endpoint_url": os.environ.get("LOCAL_S3_ENDPOINT_URL", "http://erp-minio:9000"),
    "aws_access_key_id": os.environ.get("LOCAL_AWS_ACCESS_KEY_ID", "erp_minio"),
    "aws_secret_access_key": os.environ.get("LOCAL_AWS_SECRET_ACCESS_KEY", "erp_minio_password"),
    "bucket": os.environ.get("LOCAL_S3_BUCKET", "cache-erp-bucket"),
}
PROD_S3 = {
    "endpoint_url": os.environ.get("PROD_S3_ENDPOINT_URL", "http://172.16.200.158:9000"),
    "aws_access_key_id": os.environ.get("PROD_AWS_ACCESS_KEY_ID", "erp_minio"),
    "aws_secret_access_key": os.environ.get("PROD_AWS_SECRET_ACCESS_KEY", ""),
    "bucket": os.environ.get("PROD_S3_BUCKET", "cache-erp-bucket"),
}

# Parents before children (best-effort; replication role makes order flexible).
CRM_COPY_ORDER = [
    "crm_pipeline",
    "crm_lead_source",
    "crm_product",
    "crm_oem",
    "crm_selling_entity",
    "crm_company",
    "crm_company_gst",
    "crm_contact",
    "crm_campaign",
    "crm_lead",
    "crm_lead_activity",
    "crm_lead_assignment",
    "crm_campaign_member",
    "crm_opportunity",
    "crm_opportunity_stage",
    "crm_interaction",
    "crm_meeting",
    "crm_task",
    "crm_followup",
    "crm_call_log",
    "crm_email_log",
    "crm_visit_log",
    "crm_quote",
    "crm_quote_line",
    "crm_quote_revision_snapshot",
    "crm_ovf",
    "crm_ovf_line",
    "crm_ovf_expense",
    "crm_ovf_payment",
    "crm_customer_expense",
    "crm_kyc_record",
    "crm_attachment",
    "crm_approval_task",
    "crm_customer_feedback",
    "crm_customer_satisfaction",
    "crm_saved_report",
    "crm_state_history",
]


def s3_client(cfg: dict):
    return boto3.client(
        "s3",
        endpoint_url=cfg["endpoint_url"],
        aws_access_key_id=cfg["aws_access_key_id"],
        aws_secret_access_key=cfg["aws_secret_access_key"],
        config=Config(signature_version="s3v4"),
        region_name=os.environ.get("S3_REGION", "ap-south-1"),
    )


def copy_select_to_table(src_raw, dst_raw, select_sql: str, dest_table: str, params: tuple) -> int:
    """COPY (SELECT ...) from src → COPY dest_table FROM STDIN on dst. Returns byte size."""
    buf = io.BytesIO()
    with src_raw.cursor() as cur:
        # select_sql must be a SELECT without COPY wrapper; params bind into it.
        with cur.copy(f"COPY ({select_sql}) TO STDOUT", params) as copy:
            for data in copy:
                buf.write(data)
    size = buf.tell()
    buf.seek(0)
    with dst_raw.cursor() as cur:
        with cur.copy(f"COPY {dest_table} FROM STDIN") as copy:
            while True:
                chunk = buf.read(1024 * 1024)
                if not chunk:
                    break
                copy.write(chunk)
    return size


def assert_same_democo(local_eng, prod_eng) -> None:
    for label, eng in (("local", local_eng), ("prod", prod_eng)):
        with eng.connect() as c:
            row = c.execute(
                text(
                    """
                    SELECT id::text, tenant_id::text FROM organization.org_company
                    WHERE company_code='DEMOCO' AND is_deleted=false LIMIT 1
                    """
                )
            ).first()
            if not row:
                raise SystemExit(f"{label}: DEMOCO missing")
            if row[0] != DEMOCO_ID or row[1] != TENANT_ID:
                raise SystemExit(f"{label}: DEMOCO id mismatch {row}")
    print("DEMOCO id/tenant match on local+prod")


def copy_missing_employees(local_eng, prod_eng) -> int:
    with local_eng.connect() as lc, prod_eng.connect() as pc:
        ids = [
            r[0]
            for r in lc.execute(
                text(
                    """
                    SELECT DISTINCT x FROM (
                      SELECT account_owner_id AS x FROM crm.crm_company
                       WHERE company_id=:o AND account_owner_id IS NOT NULL
                      UNION
                      SELECT owner_employee_id FROM crm.crm_lead
                       WHERE company_id=:o AND owner_employee_id IS NOT NULL
                      UNION
                      SELECT assign_to_id FROM crm.crm_lead
                       WHERE company_id=:o AND assign_to_id IS NOT NULL
                      UNION
                      SELECT owner_employee_id FROM crm.crm_opportunity
                       WHERE company_id=:o AND owner_employee_id IS NOT NULL
                    ) q WHERE x IS NOT NULL
                    """
                ),
                {"o": DEMOCO_ID},
            )
        ]
        missing = []
        for i in ids:
            if not pc.execute(
                text("SELECT 1 FROM master.master_employee WHERE id=:i"), {"i": i}
            ).scalar():
                missing.append(i)
    if not missing:
        print("employees: nothing missing")
        return 0

    print(f"employees: copying {len(missing)} missing Zoho owners…")
    src = local_eng.raw_connection()
    dst = prod_eng.raw_connection()
    try:
        with dst.cursor() as cur:
            cur.execute("SET session_replication_role = replica")
        # Copy full rows for missing ids
        select_sql = "SELECT * FROM master.master_employee WHERE id = ANY(%s)"
        copy_select_to_table(
            src, dst, select_sql, "master.master_employee", (list(missing),)
        )
        dst.commit()
    except Exception:
        dst.rollback()
        raise
    finally:
        with dst.cursor() as cur:
            try:
                cur.execute("SET session_replication_role = DEFAULT")
                dst.commit()
            except Exception:
                pass
        src.close()
        dst.close()
    print(f"employees: copied {len(missing)}")
    return len(missing)


def wipe_and_load_crm(local_eng, prod_eng) -> dict[str, int]:
    # discover tables that actually exist + have company_id
    with local_eng.connect() as c:
        existing = {
            r[0]
            for r in c.execute(
                text(
                    """
                    SELECT table_name FROM information_schema.tables
                    WHERE table_schema='crm' AND table_type='BASE TABLE'
                    """
                )
            )
        }
        with_company = []
        for t in CRM_COPY_ORDER:
            if t not in existing:
                continue
            cols = {
                r[0]
                for r in c.execute(
                    text(
                        """
                        SELECT column_name FROM information_schema.columns
                        WHERE table_schema='crm' AND table_name=:t
                        """
                    ),
                    {"t": t},
                )
            }
            if "company_id" in cols:
                with_company.append(t)

    counts: dict[str, int] = {}
    with local_eng.connect() as c:
        for t in with_company:
            counts[t] = int(
                c.execute(
                    text(f"SELECT count(*) FROM crm.{t} WHERE company_id=:o"),
                    {"o": DEMOCO_ID},
                ).scalar()
                or 0
            )

    print("CRM tables to promote:")
    for t in with_company:
        print(f"  {t}: {counts[t]}")

    src = local_eng.raw_connection()
    dst = prod_eng.raw_connection()
    try:
        with dst.cursor() as cur:
            cur.execute("SET session_replication_role = replica")
            # Wipe DEMOCO-scoped CRM on prod only
            for t in reversed(with_company):
                cur.execute(f"DELETE FROM crm.{t} WHERE company_id = %s", (DEMOCO_ID,))
                print(f"  wiped prod crm.{t}: {cur.rowcount}")
            dst.commit()

        # Load
        for t in with_company:
            n = counts[t]
            if n == 0:
                continue
            t0 = time.time()
            select_sql = f"SELECT * FROM crm.{t} WHERE company_id = %s"
            nbytes = copy_select_to_table(
                src, dst, select_sql, f"crm.{t}", (DEMOCO_ID,)
            )
            dst.commit()
            print(f"  loaded crm.{t}: {n} rows ({nbytes} bytes, {time.time()-t0:.1f}s)")
    except Exception:
        dst.rollback()
        raise
    finally:
        with dst.cursor() as cur:
            try:
                cur.execute("SET session_replication_role = DEFAULT")
                dst.commit()
            except Exception:
                pass
        src.close()
        dst.close()
    return counts


def verify(prod_eng, expected: dict[str, int]) -> None:
    with prod_eng.connect() as c:
        for t, n in expected.items():
            if n == 0:
                continue
            got = int(
                c.execute(
                    text(f"SELECT count(*) FROM crm.{t} WHERE company_id=:o"),
                    {"o": DEMOCO_ID},
                ).scalar()
                or 0
            )
            status = "OK" if got == n else "MISMATCH"
            print(f"verify {t}: prod={got} expected={n} {status}")
            if got != n:
                raise SystemExit(f"count mismatch on {t}")
        # sample
        print(
            "sample companies",
            c.execute(
                text(
                    """
                    SELECT customer_name FROM crm.crm_company
                    WHERE company_id=:o AND is_deleted=false
                      AND customer_name ILIKE '%vodafone%'
                    ORDER BY customer_name LIMIT 5
                    """
                ),
                {"o": DEMOCO_ID},
            ).fetchall(),
        )
        print(
            "leads linked",
            c.execute(
                text(
                    """
                    SELECT count(*) FILTER (WHERE company_account_id IS NOT NULL),
                           count(*)
                    FROM crm.crm_lead WHERE company_id=:o AND is_deleted=false
                    """
                ),
                {"o": DEMOCO_ID},
            ).fetchone(),
        )


def sync_minio() -> None:
    if not PROD_S3["aws_secret_access_key"]:
        raise SystemExit("PROD_AWS_SECRET_ACCESS_KEY required")
    src = s3_client(LOCAL_S3)
    dst = s3_client(PROD_S3)
    bucket_src = LOCAL_S3["bucket"]
    bucket_dst = PROD_S3["bucket"]
    # ensure dest bucket exists
    try:
        dst.head_bucket(Bucket=bucket_dst)
    except Exception:
        dst.create_bucket(Bucket=bucket_dst)
        print(f"created bucket {bucket_dst}")

    prefix = "crm/"
    token = None
    keys: list[dict] = []
    while True:
        kw: dict = {"Bucket": bucket_src, "Prefix": prefix, "MaxKeys": 1000}
        if token:
            kw["ContinuationToken"] = token
        resp = src.list_objects_v2(**kw)
        keys.extend(resp.get("Contents") or [])
        if not resp.get("IsTruncated"):
            break
        token = resp.get("NextContinuationToken")

    print(f"MinIO: syncing {len(keys)} objects {bucket_src}/{prefix} → {bucket_dst}/{prefix}")
    copied = 0
    skipped = 0
    for i, obj in enumerate(keys, 1):
        key = obj["Key"]
        size = int(obj.get("Size") or 0)
        # skip if same size already on dest
        try:
            head = dst.head_object(Bucket=bucket_dst, Key=key)
            if int(head.get("ContentLength") or -1) == size:
                skipped += 1
                continue
        except Exception:
            pass
        body = src.get_object(Bucket=bucket_src, Key=key)["Body"].read()
        dst.put_object(
            Bucket=bucket_dst,
            Key=key,
            Body=body,
            ContentType=obj.get("ContentType") or "application/octet-stream",
        )
        copied += 1
        if i % 200 == 0 or i == len(keys):
            print(f"  MinIO progress {i}/{len(keys)} copied={copied} skipped={skipped}")
    print(f"MinIO done: copied={copied} skipped_existing={skipped}")


def main() -> None:
    if not os.environ.get("PROD_PG_PASSWORD") and "ErpProdDb" not in PROD_DB:
        # password embedded via env in PROD_DB construction
        pass
    if "172.16.200.159" not in PROD_DB and "PROD_DATABASE_URL" not in os.environ:
        print("WARNING: unexpected prod DB URL", PROD_DB.split("@")[-1])

    local_eng = create_engine(LOCAL_DB, pool_pre_ping=True)
    prod_eng = create_engine(PROD_DB, pool_pre_ping=True)
    try:
        assert_same_democo(local_eng, prod_eng)
        copy_missing_employees(local_eng, prod_eng)
        expected = wipe_and_load_crm(local_eng, prod_eng)
        verify(prod_eng, expected)
        sync_minio()
        print("\nPROMOTE COMPLETE — redeploy app when ready, then login to CRM and verify.")
    finally:
        local_eng.dispose()
        prod_eng.dispose()


if __name__ == "__main__":
    main()
