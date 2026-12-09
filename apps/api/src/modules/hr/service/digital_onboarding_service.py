"""Digital onboarding persistence + public portal token APIs."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import NotFoundException, UnauthorizedException
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.digital_onboarding import HrDigitalOnboarding
from modules.hr.service.pii_mask import (
    apply_masks_to_portal,
    looks_masked,
    mask_email,
    mask_phone,
    mask_portal_for_storage,
    merge_portal_pii,
    restore_portal_pii,
)
from security.field_crypto import decrypt_json, encrypt_json, is_encrypted


def read_portal_pii(value: object) -> dict:
    """Return clear portal PII from a stored dict (legacy) or enc1 ciphertext."""
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and is_encrypted(value):
        loaded = decrypt_json(value)
        return loaded if isinstance(loaded, dict) else {}
    return {}


def seal_portal_pii(pii: dict | None) -> str | None:
    if not pii:
        return None
    return encrypt_json(pii)


def seal_case_payload(payload: dict) -> dict:
    """Encrypt portalPii and keep duplicate contact fields masked in case JSON."""
    sealed = dict(payload)
    pii = sealed.get("portalPii")
    if isinstance(pii, dict):
        sealed["portalPii"] = seal_portal_pii(pii)
    phone = str(sealed.get("candidatePhone") or "").strip()
    if phone and not looks_masked(phone):
        sealed["candidatePhone"] = mask_phone(phone)
    email = str(sealed.get("candidateEmail") or "").strip()
    if email and not looks_masked(email):
        sealed["candidateEmail"] = mask_email(email)
    return sealed


def merge_portal_preserving_files(
    existing: dict | None,
    incoming: dict | None,
) -> dict:
    """
    Merge candidate portal updates while keeping previously stored file bytes
    when the incoming payload omits them (lean submit / large-body avoidance).
    """
    base = dict(existing) if isinstance(existing, dict) else {}
    inc = dict(incoming) if isinstance(incoming, dict) else {}
    if not base:
        return inc
    if not inc:
        return base

    merged = {**base, **inc}

    # Documents: match by id, keep fileDataUrl from prior when incoming is empty
    prior_docs = {
        str(d.get("id")): d
        for d in (base.get("documents") or [])
        if isinstance(d, dict) and d.get("id")
    }
    incoming_docs = inc.get("documents")
    if isinstance(incoming_docs, list):
        out_docs: list[dict] = []
        for doc in incoming_docs:
            if not isinstance(doc, dict):
                continue
            doc_id = str(doc.get("id") or "")
            prior = prior_docs.get(doc_id) if doc_id else None
            file_url = str(doc.get("fileDataUrl") or "").strip()
            if not file_url and prior and str(prior.get("fileDataUrl") or "").strip():
                out_docs.append(
                    {
                        **prior,
                        **doc,
                        "fileDataUrl": prior.get("fileDataUrl"),
                        "mimeType": doc.get("mimeType") or prior.get("mimeType"),
                    }
                )
            else:
                out_docs.append(doc)
        # Keep prior docs not listed in incoming (don't drop uploaded files on lean submit)
        seen = {str(d.get("id")) for d in out_docs if isinstance(d, dict) and d.get("id")}
        for doc_id, prior in prior_docs.items():
            if doc_id not in seen:
                out_docs.append(prior)
        merged["documents"] = out_docs

    # Policies / signature
    prior_pol = base.get("policies") if isinstance(base.get("policies"), dict) else {}
    inc_pol = inc.get("policies") if isinstance(inc.get("policies"), dict) else {}
    if prior_pol or inc_pol:
        pol = {**prior_pol, **inc_pol}
        if (
            not str(pol.get("signatureDataUrl") or "").strip()
            and str(prior_pol.get("signatureDataUrl") or "").strip()
        ):
            pol["signatureDataUrl"] = prior_pol.get("signatureDataUrl")
            pol["signatureMimeType"] = pol.get("signatureMimeType") or prior_pol.get(
                "signatureMimeType"
            )
            pol["signatureFileName"] = pol.get("signatureFileName") or prior_pol.get(
                "signatureFileName"
            )
        # Prefer incoming signedDocuments when present; else keep prior
        inc_signed = inc_pol.get("signedDocuments")
        prior_signed = prior_pol.get("signedDocuments")
        if isinstance(inc_signed, list) and inc_signed:
            # Restore file payloads from prior when stripped
            prior_by_id = {
                str(s.get("policyId")): s
                for s in (prior_signed or [])
                if isinstance(s, dict) and s.get("policyId")
            }
            restored: list[dict] = []
            for s in inc_signed:
                if not isinstance(s, dict):
                    continue
                pid = str(s.get("policyId") or "")
                if str(s.get("fileDataUrl") or "").strip():
                    restored.append(s)
                elif (
                    pid
                    and prior_by_id.get(pid)
                    and str(prior_by_id[pid].get("fileDataUrl") or "").strip()
                ):
                    restored.append(
                        {**prior_by_id[pid], **s, "fileDataUrl": prior_by_id[pid]["fileDataUrl"]}
                    )
                else:
                    restored.append(s)
            pol["signedDocuments"] = restored
        elif isinstance(prior_signed, list) and prior_signed and "signedDocuments" not in inc_pol:
            pol["signedDocuments"] = prior_signed
        merged["policies"] = pol

    return merged


class InvalidDigitalOnboardingState(Exception):
    def __init__(self, message: str):
        self.message = message
        super().__init__(message)


class DigitalOnboardingService:
    def __init__(self, db: Session) -> None:
        self._db = db

    def list_cases(self, ctx: TenantContext) -> list[dict]:
        rows = self._db.scalars(
            select(HrDigitalOnboarding)
            .where(
                HrDigitalOnboarding.tenant_id == ctx.tenant_id,
                HrDigitalOnboarding.is_deleted.is_(False),
            )
            .order_by(HrDigitalOnboarding.updated_at.desc())
        ).all()
        return [self._to_case(r, include_pii=False) for r in rows]

    def clear_all_cases(self, ctx: TenantContext) -> dict:
        """Soft-delete every onboarding case for the tenant and free unique codes/tokens."""
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        rows = list(
            self._db.scalars(
                select(HrDigitalOnboarding).where(
                    HrDigitalOnboarding.tenant_id == ctx.tenant_id,
                    HrDigitalOnboarding.is_deleted.is_(False),
                )
            ).all()
        )
        deleted = 0
        now = datetime.now(timezone.utc)
        for i, row in enumerate(rows):
            row.is_deleted = True
            row.deleted_at = now
            row.deleted_by = ctx.user_id
            base = (row.case_code or "ONB")[:12]
            row.case_code = f"{base}-DEL-{stamp}-{i}"[:40]
            row.invitation_token = f"del-{uuid4().hex}"[:64]
            deleted += 1
        self._db.flush()
        return {
            "deleted": deleted,
            "message": f"Cleared {deleted} onboarding case(s).",
        }

    def get_case(self, ctx: TenantContext, case_id: str, *, include_pii: bool = False) -> dict:
        try:
            uid = UUID(str(case_id))
        except ValueError as exc:
            raise NotFoundException("Onboarding case not found") from exc
        row = self._db.scalar(
            select(HrDigitalOnboarding).where(
                HrDigitalOnboarding.id == uid,
                HrDigitalOnboarding.tenant_id == ctx.tenant_id,
                HrDigitalOnboarding.is_deleted.is_(False),
            )
        )
        if row is None:
            raise NotFoundException("Onboarding case not found")
        return self._to_case(row, include_pii=include_pii)

    def upsert_case(self, ctx: TenantContext, case: dict) -> dict:
        case_id = case.get("id")
        row: HrDigitalOnboarding | None = None
        prior_pii: dict | None = None
        prior_portal: dict | None = None
        if case_id:
            try:
                uid = UUID(str(case_id))
            except ValueError as exc:
                raise InvalidDigitalOnboardingState("Invalid case id") from exc
            row = self._db.scalar(
                select(HrDigitalOnboarding).where(
                    HrDigitalOnboarding.id == uid,
                    HrDigitalOnboarding.tenant_id == ctx.tenant_id,
                    HrDigitalOnboarding.is_deleted.is_(False),
                )
            )
            if row is not None and isinstance(row.case_json, dict):
                prior_pii = read_portal_pii(row.case_json.get("portalPii")) or None
                existing_portal = row.case_json.get("portal")
                if isinstance(existing_portal, dict):
                    prior_portal = existing_portal

        invitation = case.get("invitation") or {}
        token = str(invitation.get("token") or "").strip()
        if not token:
            token = uuid4().hex[:16]
            invitation = {**invitation, "token": token}
            case = {**case, "invitation": invitation}

        expires_raw = invitation.get("expiresAt") or invitation.get("expires_at")
        expires_at = self._parse_dt(expires_raw) if expires_raw else None

        clear_email = str(case.get("candidateEmail") or case.get("candidate_email") or "").strip()
        if clear_email and ("*" in clear_email or "•" in clear_email):
            # Client echoed a masked email - keep existing clear value
            clear_email = (row.candidate_email if row else "") or ""

        if row is None:
            case_code = str(
                case.get("caseCode") or case.get("case_code") or f"ONB-{uuid4().hex[:6].upper()}"
            )
            existing_code = self._db.scalar(
                select(HrDigitalOnboarding.id).where(
                    HrDigitalOnboarding.tenant_id == ctx.tenant_id,
                    HrDigitalOnboarding.case_code == case_code,
                    HrDigitalOnboarding.is_deleted.is_(False),
                )
            )
            if existing_code is not None:
                case_code = f"{case_code}-{uuid4().hex[:4].upper()}"
            row = HrDigitalOnboarding(
                id=UUID(str(case_id)) if case_id else uuid4(),
                tenant_id=ctx.tenant_id,
                case_code=case_code,
                invitation_token=token,
                invitation_expires_at=expires_at,
                status=str(case.get("status") or "draft"),
                candidate_name=str(case.get("candidateName") or case.get("candidate_name") or ""),
                candidate_email=clear_email,
                case_json=case,
                terms_accepted_at=self._parse_dt(case.get("termsAcceptedAt")),
                terms_version=case.get("termsVersion"),
            )
            self._db.add(row)
        else:
            conflict = self._db.scalar(
                select(HrDigitalOnboarding).where(
                    HrDigitalOnboarding.invitation_token == token,
                    HrDigitalOnboarding.id != row.id,
                    HrDigitalOnboarding.is_deleted.is_(False),
                )
            )
            if conflict is not None:
                raise InvalidDigitalOnboardingState("Invitation token already in use")
            row.case_code = str(case.get("caseCode") or case.get("case_code") or row.case_code)
            row.invitation_token = token
            row.invitation_expires_at = expires_at
            row.status = str(case.get("status") or row.status)
            row.candidate_name = str(case.get("candidateName") or case.get("candidate_name") or "")
            if clear_email:
                row.candidate_email = clear_email
            if case.get("termsAcceptedAt"):
                row.terms_accepted_at = self._parse_dt(case.get("termsAcceptedAt"))
            if case.get("termsVersion"):
                row.terms_version = str(case.get("termsVersion"))
            row.case_json = {**case, "id": str(row.id), "invitation": invitation}
            row.updated_by = ctx.user_id

        payload = dict(row.case_json or {})
        payload["id"] = str(row.id)
        payload["invitation"] = {**(payload.get("invitation") or {}), "token": token}
        if expires_raw:
            payload["invitation"]["expiresAt"] = expires_raw
        if row.terms_accepted_at:
            payload["termsAcceptedAt"] = row.terms_accepted_at.isoformat()
            payload["termsVersion"] = row.terms_version
        if row.candidate_email:
            payload["candidateEmail"] = row.candidate_email

        incoming_pii = (
            payload.get("portalPii") if isinstance(payload.get("portalPii"), dict) else None
        )
        seed_pii = merge_portal_pii(prior_pii, incoming_pii)
        if isinstance(payload.get("portal"), dict):
            # HR/client sync often omits bulky fileDataUrl — never wipe stored uploads
            incoming_portal = merge_portal_preserving_files(prior_portal, payload.get("portal"))
            masked_portal, portal_pii = mask_portal_for_storage(incoming_portal, seed_pii)
            payload["portal"] = masked_portal
            payload["portalPii"] = portal_pii
        elif seed_pii:
            payload["portalPii"] = seed_pii

        phone = str(payload.get("candidatePhone") or "").strip()
        if phone and "*" not in phone and "•" not in phone:
            pii = dict(payload.get("portalPii") or {})
            personal = dict(pii.get("personal") or {})
            personal["phone"] = personal.get("phone") or phone
            pii["personal"] = personal
            payload["portalPii"] = pii

        row.case_json = seal_case_payload(payload)
        self._db.flush()
        return self._to_case(row, include_pii=False)

    def get_by_token(self, token: str) -> dict:
        row = self._find_by_token(token)
        # Candidate resume editing needs clear PII
        case = self._to_case(row, include_pii=True)
        expired = False
        if row.invitation_expires_at and row.invitation_expires_at < datetime.now(timezone.utc):
            expired = True
            case["status"] = "overdue"
        case["_expired"] = expired
        return self._without_portal_secret(case)

    def accept_terms(
        self,
        token: str,
        *,
        terms_version: str = "v1",
        client_ip: str | None = None,
    ) -> dict:
        row = self._find_by_token(token)
        self._assert_not_expired(row)
        now = datetime.now(timezone.utc)
        row.terms_accepted_at = now
        row.terms_version = terms_version or "v1"
        row.terms_accepted_ip = client_ip
        payload = dict(row.case_json or {})
        payload["termsAcceptedAt"] = now.isoformat()
        payload["termsVersion"] = row.terms_version
        row.case_json = seal_case_payload(payload)
        self._db.flush()
        return self._without_portal_secret(self._to_case(row, include_pii=True))

    def save_portal(self, token: str, portal: dict, *, advance_status: bool = True) -> dict:
        row = self._find_by_token(token)
        self._assert_not_expired(row)
        if not row.terms_accepted_at:
            raise InvalidDigitalOnboardingState(
                "Please accept the terms and conditions before continuing"
            )
        payload = dict(row.case_json or {})
        existing_portal = payload.get("portal") if isinstance(payload.get("portal"), dict) else {}
        merged_portal = merge_portal_preserving_files(existing_portal, portal)
        existing_pii = read_portal_pii(payload.get("portalPii")) or None
        masked_portal, portal_pii = mask_portal_for_storage(merged_portal, existing_pii)
        payload["portal"] = masked_portal
        payload["portalPii"] = portal_pii
        if advance_status and row.status in {"draft", "invitation_sent"}:
            row.status = "in_progress"
            payload["status"] = "in_progress"
        row.case_json = seal_case_payload(payload)
        self._db.flush()
        # Return clear PII so the candidate UI can keep editing
        return self._without_portal_secret(self._to_case(row, include_pii=True))

    def submit_portal(self, token: str, portal: dict) -> dict:
        row = self._find_by_token(token)
        self._assert_not_expired(row)
        if not row.terms_accepted_at:
            raise InvalidDigitalOnboardingState(
                "Please accept the terms and conditions before submitting"
            )
        submitted = dict(portal)
        if not submitted.get("submittedAt"):
            submitted["submittedAt"] = datetime.now(timezone.utc).isoformat()
        payload = dict(row.case_json or {})
        existing_portal = payload.get("portal") if isinstance(payload.get("portal"), dict) else {}
        merged_portal = merge_portal_preserving_files(existing_portal, submitted)
        existing_pii = read_portal_pii(payload.get("portalPii")) or None
        masked_portal, portal_pii = mask_portal_for_storage(merged_portal, existing_pii)
        payload["portal"] = masked_portal
        payload["portalPii"] = portal_pii
        payload["status"] = "hr_review"
        row.status = "hr_review"
        row.case_json = seal_case_payload(payload)
        self._db.flush()
        return self._without_portal_secret(self._to_case(row, include_pii=True))

    def login_by_credentials(self, email: str, password: str) -> dict:
        """Candidate portal login - email + auto-generated password from the invitation."""
        email_norm = (email or "").strip().lower()
        password_plain = (password or "").strip()
        if not email_norm or not password_plain:
            raise UnauthorizedException("Invalid email or password")

        rows = self._db.scalars(
            select(HrDigitalOnboarding).where(HrDigitalOnboarding.is_deleted.is_(False))
        ).all()
        matched: list[HrDigitalOnboarding] = []
        for row in rows:
            payload = row.case_json if isinstance(row.case_json, dict) else {}
            inv = payload.get("invitation") if isinstance(payload.get("invitation"), dict) else {}
            stored_pwd = str(inv.get("portalPassword") or "").strip()
            if not stored_pwd or stored_pwd != password_plain:
                continue
            login_email = (
                str(
                    inv.get("loginEmail")
                    or row.candidate_email
                    or payload.get("candidateEmail")
                    or ""
                )
                .strip()
                .lower()
            )
            if login_email != email_norm:
                continue
            if str(row.status or "") == "cancelled":
                continue
            matched.append(row)

        if not matched:
            raise UnauthorizedException("Invalid email or password")

        def _updated(row: HrDigitalOnboarding):
            return row.updated_at or datetime.min.replace(tzinfo=timezone.utc)

        row = max(matched, key=_updated)
        if row.invitation_expires_at and row.invitation_expires_at < datetime.now(timezone.utc):
            raise UnauthorizedException(
                "This onboarding invitation has expired. Please contact HR."
            )
        return self._without_portal_secret(self._to_case(row, include_pii=True))

    @staticmethod
    def _without_portal_secret(case: dict) -> dict:
        payload = dict(case)
        inv = dict(payload.get("invitation") or {})
        inv.pop("portalPassword", None)
        payload["invitation"] = inv
        return payload

    def _find_by_token(self, token: str) -> HrDigitalOnboarding:
        clean = (token or "").strip()
        if not clean:
            raise NotFoundException("Onboarding link not found")
        row = self._db.scalar(
            select(HrDigitalOnboarding).where(HrDigitalOnboarding.invitation_token == clean)
        )
        if row is None:
            # List-clear rewrites the DB token column; the original stays in case_json.
            for candidate in self._db.scalars(select(HrDigitalOnboarding)).all():
                inv = (candidate.case_json or {}).get("invitation") or {}
                if str(inv.get("token") or "").strip() == clean:
                    row = candidate
                    break
        if row is None or row.is_deleted:
            raise NotFoundException("Onboarding link not found")
        return row

    def _assert_not_expired(self, row: HrDigitalOnboarding) -> None:
        if row.invitation_expires_at and row.invitation_expires_at < datetime.now(timezone.utc):
            raise InvalidDigitalOnboardingState("This onboarding link has expired")

    def _to_case(self, row: HrDigitalOnboarding, *, include_pii: bool = False) -> dict:
        payload = dict(row.case_json or {})
        payload["id"] = str(row.id)
        payload["caseCode"] = row.case_code
        payload["status"] = row.status
        payload["candidateName"] = row.candidate_name or payload.get("candidateName") or ""
        email = row.candidate_email or payload.get("candidateEmail") or ""
        phone = str(payload.get("candidatePhone") or "")
        portal = payload.get("portal") if isinstance(payload.get("portal"), dict) else {}
        portal_pii = read_portal_pii(payload.get("portalPii"))

        if include_pii:
            payload["portal"] = restore_portal_pii(portal, portal_pii)
            # Restore clear contact fields for candidate session when available
            personal_pii = (
                portal_pii.get("personal") if isinstance(portal_pii.get("personal"), dict) else {}
            )
            if personal_pii.get("phone"):
                payload["candidatePhone"] = personal_pii["phone"]
            if personal_pii.get("personalEmail") or personal_pii.get("email"):
                payload["candidateEmail"] = (
                    personal_pii.get("personalEmail") or personal_pii.get("email") or email
                )
            else:
                payload["candidateEmail"] = email
        else:
            # HR / list responses: masked portal only; never leak portalPii
            payload["portal"] = apply_masks_to_portal(portal)
            payload["candidateEmail"] = mask_email(email) if email else email
            if phone:
                payload["candidatePhone"] = mask_phone(phone)
            payload.pop("portalPii", None)

        inv = dict(payload.get("invitation") or {})
        inv["token"] = row.invitation_token
        if row.invitation_expires_at:
            inv["expiresAt"] = row.invitation_expires_at.isoformat()
        payload["invitation"] = inv
        if row.terms_accepted_at:
            payload["termsAcceptedAt"] = row.terms_accepted_at.isoformat()
            payload["termsVersion"] = row.terms_version
        # Never return the clear-text sidecar in API payloads
        payload.pop("portalPii", None)
        return payload

    @staticmethod
    def _parse_dt(value) -> datetime | None:
        if value is None:
            return None
        if isinstance(value, datetime):
            return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        text = str(value).strip()
        if not text:
            return None
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
