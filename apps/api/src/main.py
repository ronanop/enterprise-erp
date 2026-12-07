"""FastAPI application entry point — standalone HRMS."""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from core.config import settings
from core.constants import API_V1_PREFIX, APP_DESCRIPTION
from core.exceptions import register_exception_handlers
from core.logging import setup_logging
from middleware.hr_api_alias import HrToHrmsAliasMiddleware
from middleware.input_validation import InputValidationMiddleware
from middleware.rate_limit import RateLimitMiddleware
from middleware.request_context import RequestContextMiddleware
from middleware.security_headers import SecurityHeadersMiddleware
from shared.router import api_v1_router


@asynccontextmanager
async def lifespan(application: FastAPI):
    setup_logging()
    from core.infra_health import log_infrastructure_connections

    log_infrastructure_connections()
    yield


def create_app() -> FastAPI:
    # Never enable Starlette debug error pages in the served app - they leak stack traces
    # (AppScan Integer Overflow / Application Error findings). Use logs instead.
    # Disable interactive API docs unless explicitly enabled (VAPT: OpenAPI/Swagger exposure).
    docs_enabled = bool(getattr(settings, "enable_api_docs", False))
    application = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=APP_DESCRIPTION,
        debug=False,
        lifespan=lifespan,
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )

    application.add_middleware(RequestContextMiddleware)
    application.add_middleware(SecurityHeadersMiddleware)
    application.add_middleware(InputValidationMiddleware)
    application.add_middleware(RateLimitMiddleware)
    application.add_middleware(HrToHrmsAliasMiddleware)

    cors_kwargs: dict = {
        "allow_origins": settings.cors_origins,
        "allow_credentials": True,
        "allow_methods": ["*"],
        "allow_headers": ["*"],
    }
    if settings.cors_origin_regex:
        cors_kwargs["allow_origin_regex"] = settings.cors_origin_regex
    elif settings.is_development:
        cors_kwargs["allow_origin_regex"] = r"https?://(localhost|127\.0\.0\.1)(:\d+)?"

    application.add_middleware(CORSMiddleware, **cors_kwargs)

    register_exception_handlers(application)
    application.include_router(api_v1_router, prefix=API_V1_PREFIX)

    # ZKTeco ADMS / iClock — devices POST to {CloudServer}/iclock/cdata (no JWT).
    from modules.hr.routers.adms import build_adms_router

    application.include_router(build_adms_router(operation_id_prefix="iclock"), prefix="/iclock")
    application.include_router(
        build_adms_router(operation_id_prefix="iclock_api_v1"),
        prefix=f"{API_V1_PREFIX}/iclock",
    )

    return application


app = create_app()
