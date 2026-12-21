"""Application exception types and FastAPI handlers."""

import logging

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import (
    DBAPIError,
    DataError,
    IntegrityError,
    OperationalError,
    TimeoutError as SATimeoutError,
)
from sqlalchemy.orm.exc import StaleDataError

from shared.schemas import ErrorResponse

logger = logging.getLogger(__name__)


class AppException(Exception):
    """Base application exception with HTTP status mapping."""

    def __init__(self, message: str, *, status_code: int = status.HTTP_400_BAD_REQUEST) -> None:
        self.message = message
        self.status_code = status_code
        super().__init__(message)


class NotFoundException(AppException):
    def __init__(self, message: str = "Resource not found") -> None:
        super().__init__(message, status_code=status.HTTP_404_NOT_FOUND)


class DatabaseUnavailableException(AppException):
    def __init__(self, message: str = "Database unavailable") -> None:
        super().__init__(message, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)


class RedisUnavailableException(AppException):
    def __init__(self, message: str = "Session store unavailable") -> None:
        super().__init__(message, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)


class UnauthorizedException(AppException):
    def __init__(self, message: str = "Unauthorized") -> None:
        super().__init__(message, status_code=status.HTTP_401_UNAUTHORIZED)


class ForbiddenException(AppException):
    def __init__(self, message: str = "Forbidden") -> None:
        super().__init__(message, status_code=status.HTTP_403_FORBIDDEN)


class ConflictException(AppException):
    def __init__(self, message: str = "Conflict") -> None:
        super().__init__(message, status_code=status.HTTP_409_CONFLICT)


class ValidationException(AppException):
    def __init__(self, message: str = "Validation error") -> None:
        super().__init__(message, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)


class TooManyRequestsException(AppException):
    def __init__(self, message: str = "Too many requests") -> None:
        super().__init__(message, status_code=status.HTTP_429_TOO_MANY_REQUESTS)


def conflict_from_integrity(exc: IntegrityError) -> ConflictException:
    """Turn a DB constraint failure into a client-facing 409."""
    orig = getattr(exc, "orig", None)
    name = type(orig).__name__ if orig is not None else ""
    detail = str(orig) if orig is not None else str(exc)
    lowered = detail.lower()
    if "CheckViolation" in name or "check constraint" in lowered:
        if "ck_proc_ol_unit_cost" in lowered:
            return ConflictException("Each PO line needs a rate greater than 0.")
        if "ck_proc_ol_qty" in lowered:
            return ConflictException("Each PO line needs a quantity greater than 0.")
        return ConflictException(
            "This status or value is not allowed for this record.",
        )
    if "ForeignKeyViolation" in name or "foreign key" in lowered:
        return ConflictException(
            "Cannot delete or change this record because other data still depends on it.",
        )
    if "UniqueViolation" in name or "unique constraint" in lowered:
        if "uk_hr_bio_device_code" in lowered or "hr_biometric_device" in lowered:
            return ConflictException(
                "Device code already registered for this company. Choose a different code."
            )
        return ConflictException("A record with these values already exists.")
    if "NotNullViolation" in name or "not-null constraint" in lowered:
        if "company_id" in lowered:
            return ConflictException(
                "Company is required. Select a branch that belongs to a company and try again."
            )
        return ConflictException("A required value is missing, so this could not be saved.")
    return ConflictException("This change conflicts with existing data.")


def _cors_headers_for_request(request: Request) -> dict[str, str]:
    """Keep browser CORS errors from masking 4xx AppExceptions on cross-origin ERP UI."""
    origin = request.headers.get("origin")
    if not origin:
        return {}
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Vary": "Origin",
    }


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppException)
    async def app_exception_handler(request: Request, exc: AppException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(message=exc.message).model_dump(),
            headers=_cors_headers_for_request(request),
        )

    @app.exception_handler(StaleDataError)
    async def stale_data_handler(_: Request, __: StaleDataError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content=ErrorResponse(
                message="Record was modified by another user. Reload and try again."
            ).model_dump(),
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        from core.config import settings

        # Field names + short msgs are OK for operators; omit raw input / URLs (VAPT).
        errors: list[str] = []
        for err in exc.errors():
            loc = err.get("loc") or ()
            # Skip leading "body" / "query" / "path" from FastAPI.
            parts = [str(p) for p in loc if p not in ("body", "query", "path")]
            field = ".".join(parts) if parts else "request"
            msg = str(err.get("msg") or "invalid")
            errors.append(f"{field}: {msg}")
        logger.info(
            "request validation failed path=%s errors=%s",
            request.url.path,
            errors[:12],
        )
        if not settings.is_development:
            # Keep messages actionable but drop overly long internals.
            errors = [e[:180] for e in errors[:20]] or ["One or more fields failed validation"]
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=ErrorResponse(
                message="Validation error",
                errors=errors,
            ).model_dump(),
            headers=_cors_headers_for_request(request),
        )

    @app.exception_handler(DatabaseUnavailableException)
    async def database_unavailable_handler(
        _: Request,
        exc: DatabaseUnavailableException,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(message=exc.message).model_dump(),
        )

    @app.exception_handler(OperationalError)
    async def operational_error_handler(_: Request, exc: OperationalError) -> JSONResponse:
        logger.warning("database operational error: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=ErrorResponse(message="Database temporarily unavailable").model_dump(),
        )

    @app.exception_handler(SATimeoutError)
    async def pool_timeout_handler(_: Request, exc: SATimeoutError) -> JSONResponse:
        logger.warning("database pool timeout: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=ErrorResponse(message="Database temporarily unavailable").model_dump(),
        )

    @app.exception_handler(DataError)
    async def data_error_handler(_: Request, exc: DataError) -> JSONResponse:
        logger.warning("database data error (invalid input): %s", exc)
        # Surface a short, safe DB hint (column/value type) so CRM forms can be fixed.
        detail = "One or more field values are out of range or invalid for storage"
        try:
            orig = getattr(exc, "orig", None)
            raw = str(getattr(orig, "diag", None) and getattr(orig.diag, "message_primary", None) or orig or "")
            raw = " ".join(raw.split())
            if raw:
                # Keep response compact; full exception stays in server logs.
                detail = f"{detail} ({raw[:180]})"
        except Exception:  # noqa: BLE001
            pass
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=ErrorResponse(
                message="Validation error",
                errors=[detail],
            ).model_dump(),
        )

    @app.exception_handler(IntegrityError)
    async def integrity_error_handler(_: Request, exc: IntegrityError) -> JSONResponse:
        logger.warning("database integrity error: %s", exc)
        conflict = conflict_from_integrity(exc)
        return JSONResponse(
            status_code=conflict.status_code,
            content=ErrorResponse(message=conflict.message).model_dump(),
        )

    @app.exception_handler(DBAPIError)
    async def dbapi_error_handler(_: Request, exc: DBAPIError) -> JSONResponse:
        if isinstance(exc.orig, Exception) and "too many clients" in str(exc.orig).lower():
            logger.warning("database connection pool exhausted: %s", exc.orig)
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(message="Database temporarily unavailable").model_dump(),
            )
        logger.exception("database error")
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=ErrorResponse(message="Internal server error").model_dump(),
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        origin = request.headers.get("origin")
        headers: dict[str, str] = {}
        if origin:
            headers["Access-Control-Allow-Origin"] = origin
            headers["Access-Control-Allow-Credentials"] = "true"
        # ClientDisconnect / ExceptionGroup from aborted uploads must not surface
        # as opaque HTML 500s ("Server error while saving").
        exc_name = type(exc).__name__
        if exc_name in {"ClientDisconnect", "ExceptionGroup", "BaseExceptionGroup"} or (
            "ClientDisconnect" in repr(exc)
        ):
            logger.warning(
                "client disconnected on %s %s", request.method, request.url.path
            )
            return JSONResponse(
                status_code=408,
                content=ErrorResponse(
                    message="Upload was interrupted (timed out or cancelled). Try again."
                ).model_dump(),
                headers=headers,
            )
        logger.exception("unhandled exception on %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=ErrorResponse(message="Internal server error").model_dump(),
            headers=headers,
        )
