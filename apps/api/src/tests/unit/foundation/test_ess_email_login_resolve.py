"""ESS login: unique-email fallback when app company code mismatches."""

from __future__ import annotations

from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from modules.foundation.domain.exceptions import InvalidCredentialsException
from modules.foundation.service.auth_service import AuthService


def _employee(*, emp_id=None, user_id=None, company_id=None, code="VPL5315"):
    return SimpleNamespace(
        id=emp_id or uuid4(),
        user_id=user_id,
        company_id=company_id or uuid4(),
        branch_id=uuid4(),
        tenant_id=uuid4(),
        employee_code=code,
        first_name="Akshay",
        last_name="Kumar",
        is_deleted=False,
    )


def test_unique_email_resolve_single_match():
    emp = _employee()
    db = MagicMock()
    scalars = MagicMock()
    # email_lookup query then user_id query
    scalars.all.side_effect = [[emp], []]
    db.scalars.return_value = scalars

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._users.get_active_by_email.return_value = None

    with patch(
        "modules.foundation.service.auth_service.pii_lookup",
        return_value="lookup-key",
    ):
        found = svc._resolve_ess_employee_by_unique_email("akshay@vyuha.ai")

    assert found is emp


def test_unique_email_resolve_ambiguous_fails():
    emp_a = _employee()
    emp_b = _employee()
    db = MagicMock()
    scalars = MagicMock()
    scalars.all.side_effect = [[emp_a, emp_b], []]
    db.scalars.return_value = scalars

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._users.get_active_by_email.return_value = None

    with patch(
        "modules.foundation.service.auth_service.pii_lookup",
        return_value="lookup-key",
    ):
        assert svc._resolve_ess_employee_by_unique_email("shared@example.com") is None


def test_unique_email_resolve_unknown_fails():
    db = MagicMock()
    scalars = MagicMock()
    scalars.all.side_effect = [[], []]
    db.scalars.return_value = scalars

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._users.get_active_by_email.return_value = None

    with patch(
        "modules.foundation.service.auth_service.pii_lookup",
        return_value="lookup-key",
    ):
        assert svc._resolve_ess_employee_by_unique_email("nobody@example.com") is None


def test_login_ess_scoped_company_still_used():
    """When employee is under the typed company, skip cross-company resolve."""
    company_id = uuid4()
    company = SimpleNamespace(id=company_id, company_code="CDPL", company_name="Demo")
    emp = _employee(company_id=company_id, user_id=uuid4())
    user = SimpleNamespace(
        id=emp.user_id,
        tenant_id=emp.tenant_id,
        is_deleted=False,
        password_hash="hash",
        locked_until=None,
        status="active",
        mfa_enabled=False,
        must_change_password=False,
        failed_login_count=0,
    )
    ess_cred = SimpleNamespace(
        employee_id=emp.id,
        password_hash="ess-hash",
        must_change_password=False,
    )

    db = MagicMock()
    db.scalar.side_effect = [
        company,  # OrgCompany
        emp,  # scoped MasterEmployee by email_lookup
        SimpleNamespace(date_of_birth=date(2003, 5, 10), is_deleted=False),  # profile
        ess_cred,  # hr_ess_credential
    ]
    db.get.return_value = user

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._issue_tokens = MagicMock(return_value={"access_token": "t"})
    resolve_spy = MagicMock()
    svc._resolve_ess_employee_by_unique_email = resolve_spy

    with (
        patch(
            "modules.foundation.service.auth_service.verify_challenge",
            return_value=True,
        ),
        patch(
            "modules.foundation.service.auth_service.pii_lookup",
            return_value="lookup-key",
        ),
        patch(
            "modules.ess.ess_credential_service.PasswordHasher.verify_password",
            return_value=True,
        ),
    ):
        result = svc.login_ess(
            company_code="CDPL0112",
            email="review.employee@iconnectplus.in",
            password="Review@2026",
        )

    assert result["access_token"] == "t"
    resolve_spy.assert_not_called()
    svc._issue_tokens.assert_called_once()
    assert svc._issue_tokens.call_args.kwargs.get("must_change_password") is False


def test_login_ess_mismatch_company_unique_email_succeeds():
    company = SimpleNamespace(id=uuid4(), company_code="CDPL", company_name="Demo")
    other_company_id = uuid4()
    emp = _employee(company_id=other_company_id, user_id=None, code="VPL5315")
    profile = SimpleNamespace(date_of_birth=date(2003, 5, 10), is_deleted=False)
    created_user = SimpleNamespace(
        id=uuid4(),
        tenant_id=emp.tenant_id,
        is_deleted=False,
        password_hash="new",
        locked_until=None,
        status="active",
        mfa_enabled=False,
        must_change_password=True,
        failed_login_count=0,
    )
    ess_cred = SimpleNamespace(
        employee_id=emp.id,
        password_hash="ess-hash",
        must_change_password=True,
    )

    db = MagicMock()
    # company, scoped email emp (None), profile, ess cred (None) then upsert path
    db.scalar.side_effect = [company, None, profile, None]
    db.get.return_value = None

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._users.get_active_by_email.return_value = None
    svc._resolve_ess_employee_by_unique_email = MagicMock(return_value=emp)
    svc._issue_tokens = MagicMock(return_value={"access_token": "ok", "must_change_password": True})

    with (
        patch(
            "modules.foundation.service.auth_service.verify_challenge",
            return_value=True,
        ),
        patch(
            "modules.foundation.service.auth_service.pii_lookup",
            return_value="lookup-key",
        ),
        patch(
            "security.ess_default_password.verify_ess_dob_password",
            return_value=True,
        ),
        patch(
            "modules.ess.ess_credential_service.PasswordHasher.hash_password",
            return_value="hashed",
        ),
        patch(
            "modules.ess.ess_credential_service.SecUser",
            return_value=created_user,
        ),
        patch(
            "modules.ess.ess_credential_service.EssCredentialService.upsert",
            return_value=ess_cred,
        ),
        patch(
            "modules.ess.ess_credential_service.EssCredentialService.ensure_portal_user",
            return_value=created_user,
        ),
    ):
        result = svc.login_ess(
            company_code="CDPL0112",
            email="akshay@vyuha.ai",
            password="VPL531510052003",
        )

    assert result["access_token"] == "ok"
    svc._resolve_ess_employee_by_unique_email.assert_called_once_with("akshay@vyuha.ai")
    assert svc._issue_tokens.call_args.kwargs.get("must_change_password") is True


def test_login_ess_unknown_email_fails():
    company = SimpleNamespace(id=uuid4(), company_code="CDPL", company_name="Demo")
    db = MagicMock()
    db.scalar.side_effect = [company, None, None]

    svc = AuthService(db)
    svc._users = MagicMock()
    svc._users.get_active_by_email.return_value = None
    svc._resolve_ess_employee_by_unique_email = MagicMock(return_value=None)

    with (
        patch(
            "modules.foundation.service.auth_service.verify_challenge",
            return_value=True,
        ),
        patch(
            "modules.foundation.service.auth_service.pii_lookup",
            return_value="lookup-key",
        ),
        pytest.raises(InvalidCredentialsException),
    ):
        svc.login_ess(
            company_code="CDPL0112",
            email="nobody@example.com",
            password="whatever",
        )
