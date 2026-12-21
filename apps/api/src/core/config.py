"""Environment-backed application settings."""

from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Resolve .env from apps/api regardless of uvicorn cwd (local: apps/api; Docker: /app)
_API_ROOT = Path(__file__).resolve().parents[2]
try:
    _REPO_ROOT = _API_ROOT.parents[1]
except IndexError:
    _REPO_ROOT = _API_ROOT
_ENV_FILES = (
    str(_API_ROOT / ".env"),
    str(_REPO_ROOT / ".env"),
    ".env",
)


class Settings(BaseSettings):
    """Runtime configuration loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=_ENV_FILES,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = Field(default="iConnect Plus API", alias="APP_NAME")
    app_version: str = Field(default="0.1.0", alias="APP_VERSION")
    environment: str = Field(default="development", alias="ENVIRONMENT")
    debug: bool = Field(default=False, alias="DEBUG")
    log_level: str = Field(default="INFO", alias="LOG_LEVEL")

    api_host: str = Field(default="0.0.0.0", alias="API_HOST")
    api_port: int = Field(default=8000, alias="API_PORT")

    database_url: str = Field(
        default="postgresql+psycopg://erp-postgres:erp-postgres@172.16.200.26:5432/erp",
        alias="DATABASE_URL",
    )
    # Local Docker fallbacks (used when VM primary is unreachable).
    # Leave blank in production/Coolify; set in local .env for offline VM work.
    infra_fallback_enabled: bool = Field(default=True, alias="INFRA_FALLBACK_ENABLED")
    database_url_fallback: str = Field(default="", alias="DATABASE_URL_FALLBACK")

    redis_url: str = Field(default="redis://172.16.200.26:6379/0", alias="REDIS_URL")
    redis_url_fallback: str = Field(default="", alias="REDIS_URL_FALLBACK")
    celery_broker_url: str = Field(
        default="amqp://erp:erp_dev_password@172.16.200.26:5672//",
        alias="CELERY_BROKER_URL",
    )
    celery_broker_url_fallback: str = Field(default="", alias="CELERY_BROKER_URL_FALLBACK")
    celery_result_backend: str = Field(
        default="redis://172.16.200.26:6379/1",
        alias="CELERY_RESULT_BACKEND",
    )
    celery_result_backend_fallback: str = Field(
        default="",
        alias="CELERY_RESULT_BACKEND_FALLBACK",
    )

    cors_origins: list[str] = Field(
        default=[
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3001",
        ],
        alias="CORS_ORIGINS",
    )
    # Optional regex for LAN/custom hosts. Empty = disabled in production.
    cors_origin_regex: str | None = Field(default=None, alias="CORS_ORIGIN_REGEX")

    crm_upload_root: str = Field(
        default="",
        alias="CRM_UPLOAD_ROOT",
        description="Directory for CRM attachment files; default apps/api/var/crm-attachments",
    )
    # ClamAV / clamd (VAPT 7.1.25) — scan uploads before persist.
    clamav_enabled: bool = Field(default=False, alias="CLAMAV_ENABLED")
    clamav_host: str = Field(default="clamav", alias="CLAMAV_HOST")
    clamav_port: int = Field(default=3310, alias="CLAMAV_PORT")
    clamav_timeout_seconds: float = Field(default=30.0, alias="CLAMAV_TIMEOUT_SECONDS")
    # When true, allow uploads if clamd is unreachable (dev only). Production: false.
    clamav_fail_open: bool = Field(default=False, alias="CLAMAV_FAIL_OPEN")
    project_tracker_upload_root: str = Field(
        default="",
        alias="PROJECT_TRACKER_UPLOAD_ROOT",
    )

    asset_storage_backend: str = Field(
        default="local",
        alias="ASSET_STORAGE_BACKEND",
        description="Asset file storage: 'local' or 'minio' (S3-compatible via S3_ENDPOINT_URL).",
    )
    asset_storage_path: str = Field(
        default="",
        alias="ASSET_STORAGE_PATH",
        description="Directory for asset-module files (DC challan docs); default apps/api/var/asset-storage",
    )

    object_storage_backend: str = Field(
        default="local",
        alias="OBJECT_STORAGE_BACKEND",
        description="Shared object storage: 'local' or 'minio' (VM MinIO via S3_ENDPOINT_URL). 's3' accepted as alias for minio.",
    )
    s3_bucket: str = Field(default="", alias="S3_BUCKET")
    s3_region: str = Field(default="us-east-1", alias="S3_REGION")
    s3_endpoint_url: str = Field(
        default="",
        alias="S3_ENDPOINT_URL",
        description="Required MinIO API endpoint (e.g. http://minio:9000 or http://172.16.200.30:9000). AWS S3 is not used.",
    )
    s3_endpoint_url_fallback: str = Field(
        default="",
        alias="S3_ENDPOINT_URL_FALLBACK",
        description="Local MinIO endpoint used when the VM primary is unreachable.",
    )
    aws_access_key_id: str = Field(
        default="",
        alias="AWS_ACCESS_KEY_ID",
        description="MinIO access key (MINIO_ROOT_USER).",
    )
    aws_secret_access_key: str = Field(
        default="",
        alias="AWS_SECRET_ACCESS_KEY",
        description="MinIO secret key (MINIO_ROOT_PASSWORD).",
    )
    aws_session_token: str = Field(default="", alias="AWS_SESSION_TOKEN")

    asset_workflow_governance_enabled: bool = Field(
        default=False,
        alias="ASSET_WORKFLOW_GOVERNANCE_ENABLED",
        description="When true, asset mutations require workflow approval (FP-ASSET-WF-GOV-001).",
    )
    asset_dc_challan_max_upload_mb: int = Field(
        default=10,
        alias="ASSET_DC_CHALLAN_MAX_UPLOAD_MB",
        description="Max upload size (MB) for asset DC challan documents.",
    )
    asset_document_max_upload_mb: int = Field(
        default=10,
        alias="ASSET_DOCUMENT_MAX_UPLOAD_MB",
        description="Max upload size (MB) for asset documents (invoice, warranty, etc.).",
    )
    asset_dc_challan_scm_api_key: str = Field(
        default="",
        alias="ASSET_DC_CHALLAN_SCM_API_KEY",
        description="Shared secret for SCM callback POST on asset DC challans.",
    )
    asset_dc_challan_scm_allowed_hosts: str = Field(
        default="",
        alias="ASSET_DC_CHALLAN_SCM_ALLOWED_HOSTS",
        description="Comma-separated allowlist for SCM document URL fetch (SSRF guard).",
    )
    integration_outbound_allowed_hosts: str = Field(
        default="",
        alias="INTEGRATION_OUTBOUND_ALLOWED_HOSTS",
        description="Comma-separated host allowlist for Integration Hub webhooks (required in production).",
    )
    integration_webhook_signing_secret: str = Field(
        default="",
        alias="INTEGRATION_WEBHOOK_SIGNING_SECRET",
        description="HMAC-SHA256 key for X-ERP-Signature on outbound webhooks.",
    )

    ess_login_captcha_enabled: bool = Field(
        default=False,
        alias="ESS_LOGIN_CAPTCHA_ENABLED",
        description="Require math CAPTCHA on ESS employee code login.",
    )
    ess_store_review_mode: bool = Field(
        default=False,
        alias="ESS_STORE_REVIEW_MODE",
        description=(
            "Staging/store-review: relax punch geofence + selfie/face gates so "
            "App Store / Play reviewers can exercise attendance from anywhere."
        ),
    )
    ess_face_match_threshold: float = Field(
        default=0.40,
        alias="ESS_FACE_MATCH_THRESHOLD",
        description=(
            "Minimum cosine similarity (0–1) between enrolled profile selfie "
            "and attendance capture. AuraFace ArcFace default: ≥ 40% match."
        ),
    )
    ess_face_model_root: str = Field(
        default="",
        alias="ESS_FACE_MODEL_ROOT",
        description=(
            "YuNet + AuraFace model root (default: apps/api/var/face-models). "
            "Run scripts/bootstrap_face_models.py once per environment."
        ),
    )
    ess_face_capture_security: bool = Field(
        default=False,
        alias="ESS_FACE_CAPTURE_SECURITY",
        description=(
            "When true, require pose/motion challenge + replay binding. "
            "Product default is false: enroll selfie once, then attendance is "
            "camera capture matched ≥ threshold against the enrolled selfie."
        ),
    )
    ess_face_challenge_ttl_seconds: int = Field(
        default=90,
        alias="ESS_FACE_CHALLENGE_TTL_SECONDS",
        description="TTL for a face capture challenge (seconds).",
    )
    ess_face_replay_ttl_seconds: int = Field(
        default=86_400,
        alias="ESS_FACE_REPLAY_TTL_SECONDS",
        description="How long a punch/enroll selfie fingerprint is blocked from reuse.",
    )
    ess_face_min_live_probes: int = Field(
        default=0,
        alias="ESS_FACE_MIN_LIVE_PROBES",
        description=(
            "Minimum advisory face-check probes that must be stamped on the "
            "challenge session before submit (0 = skip probe loop for faster capture)."
        ),
    )
    ess_face_pose_yaw_threshold: float = Field(
        default=0.05,
        alias="ESS_FACE_POSE_YAW_THRESHOLD",
        description="Min |yaw| for look_left / look_right challenge (0–1 scale).",
    )
    ess_face_pose_pitch_threshold: float = Field(
        default=0.04,
        alias="ESS_FACE_POSE_PITCH_THRESHOLD",
        description="Min upward pitch for look_up challenge (0–1 scale).",
    )
    ess_face_motion_min_center_delta: float = Field(
        default=0.008,
        alias="ESS_FACE_MOTION_MIN_CENTER_DELTA",
        description=(
            "Min normalized face-center movement between the two capture frames "
            "(liveness — rejects frozen stills)."
        ),
    )
    ess_face_motion_min_hamming: int = Field(
        default=2,
        alias="ESS_FACE_MOTION_MIN_HAMMING",
        description="Min aHash Hamming distance between the two capture frames.",
    )
    ess_face_enrolled_fp_max_hamming: int = Field(
        default=10,
        alias="ESS_FACE_ENROLLED_FP_MAX_HAMMING",
        description=(
            "Reject punch selfies whose fingerprint is this close to the enrolled "
            "profile photo (blocks replaying the saved selfie file)."
        ),
    )
    # Employee mobile/PWA force-update policy (public GET /ess/app-version).
    # Empty min version = do not force. Semver strings, e.g. "1.0.1".
    ess_min_app_version: str = Field(
        default="",
        alias="ESS_MIN_APP_VERSION",
        description="Minimum native (iOS/Android) app version required to use the app.",
    )
    ess_latest_app_version: str = Field(
        default="",
        alias="ESS_LATEST_APP_VERSION",
        description="Latest published native app version (informational / soft prompts).",
    )
    ess_min_ios_build: str = Field(
        default="",
        alias="ESS_MIN_IOS_BUILD",
        description="Optional minimum iOS CFBundleVersion (build number).",
    )
    ess_min_android_version_code: str = Field(
        default="",
        alias="ESS_MIN_ANDROID_VERSION_CODE",
        description="Optional minimum Android versionCode.",
    )
    ess_min_web_build: str = Field(
        default="",
        alias="ESS_MIN_WEB_BUILD",
        description="Minimum PWA/web build id (soft by default; hard if ESS_FORCE_WEB_UPDATE).",
    )
    ess_force_web_update: bool = Field(
        default=False,
        alias="ESS_FORCE_WEB_UPDATE",
        description="When true, PWA below min web/native version is hard-blocked like store apps.",
    )
    ess_ios_store_url: str = Field(
        default="https://apps.apple.com/app/id6838875125",
        alias="ESS_IOS_STORE_URL",
        description="App Store product page for the employee app.",
    )
    ess_android_store_url: str = Field(
        default=(
            "https://play.google.com/store/apps/details?"
            "id=com.iconnectplusin.employeeportal"
        ),
        alias="ESS_ANDROID_STORE_URL",
        description="Play Store product page for the employee app.",
    )
    ess_update_message: str = Field(
        default="Please update the app to continue.",
        alias="ESS_UPDATE_MESSAGE",
        description="Blocking / soft-update copy shown in the employee app.",
    )

    opensearch_url: str = Field(
        default="http://172.16.200.26:9200",
        alias="OPENSEARCH_URL",
    )
    opensearch_url_fallback: str = Field(
        default="",
        alias="OPENSEARCH_URL_FALLBACK",
    )

    jwt_secret_key: str = Field(default="change-me-in-production", alias="JWT_SECRET_KEY")
    # Comma-separated; first key encrypts, all keys decrypt (prepend to rotate).
    field_encryption_keys: str = Field(default="", alias="FIELD_ENCRYPTION_KEYS")
    # Passphrase or Fernet key. Changing it makes existing ciphertext unreadable.
    pii_encryption_key: str = Field(
        default="change-me-in-production",
        alias="PII_ENCRYPTION_KEY",
    )
    jwt_algorithm: str = Field(default="HS256", alias="JWT_ALGORITHM")
    # Long-lived by default so ESS mobile/PWA stay signed in (sliding refresh).
    # Prod Coolify must NOT override these to short values (e.g. 30 min) or users
    # appear to "randomly" log out when refresh races / UA bind fail.
    jwt_access_token_expire_minutes: int = Field(
        default=43200, alias="JWT_ACCESS_TOKEN_EXPIRE_MINUTES"
    )  # 30 days
    jwt_refresh_token_expire_days: int = Field(default=365, alias="JWT_REFRESH_TOKEN_EXPIRE_DAYS")
    session_ttl_seconds: int = Field(default=31536000, alias="SESSION_TTL_SECONDS")  # 365 days
    login_rate_limit: int = Field(default=0, alias="LOGIN_RATE_LIMIT")
    login_rate_window_seconds: int = Field(default=900, alias="LOGIN_RATE_WINDOW_SECONDS")
    # Global API rate limit per client IP (0 disables). Keep 0 locally — home dashboard
    # fans out many module calls; set API_RATE_LIMIT=300+ in AppScan / production.
    api_rate_limit: int = Field(default=0, alias="API_RATE_LIMIT")
    api_rate_window_seconds: int = Field(default=60, alias="API_RATE_WINDOW_SECONDS")
    # Mutating methods (POST/PUT/PATCH/DELETE). Enabled by default to stop data-entry floods.
    api_write_rate_limit: int = Field(default=120, alias="API_WRITE_RATE_LIMIT")
    api_write_rate_window_seconds: int = Field(default=60, alias="API_WRITE_RATE_WINDOW_SECONDS")
    # Uploads (multipart + upload-path JSON). Stricter than general writes.
    api_upload_rate_limit: int = Field(default=30, alias="API_UPLOAD_RATE_LIMIT")
    api_upload_rate_window_seconds: int = Field(
        default=60, alias="API_UPLOAD_RATE_WINDOW_SECONDS"
    )
    # Max JSON string length for normal entry fields (content_base64 exempt).
    api_max_entry_string_length: int = Field(
        default=20_000, alias="API_MAX_ENTRY_STRING_LENGTH"
    )
    # Max Content-Length for multipart / known upload routes (bytes). 0 disables.
    api_max_upload_request_bytes: int = Field(
        default=45 * 1024 * 1024, alias="API_MAX_UPLOAD_REQUEST_BYTES"
    )
    # Access token lifetime for platform/super admins (VAPT session hijack window).
    jwt_privileged_access_token_expire_minutes: int = Field(
        default=15, alias="JWT_PRIVILEGED_ACCESS_TOKEN_EXPIRE_MINUTES"
    )
    # Bind access tokens to User-Agent / IP. Default off — Expo/PWA UA strings
    # change across updates and were forcing mid-day re-login for employees.
    access_bind_user_agent: bool = Field(default=False, alias="ACCESS_BIND_USER_AGENT")
    access_bind_ip: bool = Field(default=False, alias="ACCESS_BIND_IP")
    # Refresh-token reuse detection: presenting a revoked refresh kills the session family.
    # Concurrent mobile refreshes use a short grace window in AuthService.refresh.
    refresh_reuse_detection: bool = Field(default=True, alias="REFRESH_REUSE_DETECTION")
    # Reject well-known demo passwords when false. Default true for local DX;
    # production / VAPT hosts must set ALLOW_DEMO_LOGIN=false.
    allow_demo_login: bool = Field(default=True, alias="ALLOW_DEMO_LOGIN")
    # Interactive OpenAPI /docs — off by default even in development (VAPT).
    enable_api_docs: bool = Field(default=False, alias="ENABLE_API_DOCS")
    # Bind refresh to User-Agent / IP. Default off for ESS mobile/PWA persistence.
    session_bind_user_agent: bool = Field(default=False, alias="SESSION_BIND_USER_AGENT")
    session_bind_ip: bool = Field(default=False, alias="SESSION_BIND_IP")
    # Auth cookie names (HttpOnly) - preferred over localStorage.
    auth_cookie_access: str = Field(default="erp_access_token", alias="AUTH_COOKIE_ACCESS")
    auth_cookie_refresh: str = Field(default="erp_refresh_token", alias="AUTH_COOKIE_REFRESH")
    auth_cookie_secure: bool = Field(default=True, alias="AUTH_COOKIE_SECURE")
    auth_cookie_samesite: str = Field(default="lax", alias="AUTH_COOKIE_SAMESITE")
    account_lockout_threshold: int = Field(default=5, alias="ACCOUNT_LOCKOUT_THRESHOLD")
    account_lockout_minutes: int = Field(default=15, alias="ACCOUNT_LOCKOUT_MINUTES")
    # Business-day timezone for attendance punch "today" (IST by default)
    app_timezone: str = Field(default="Asia/Kolkata", alias="APP_TIMEZONE")
    # Push notifications (legacy FCM). Leave empty to keep stub deliveries.
    fcm_server_key: str | None = Field(default=None, alias="FCM_SERVER_KEY")
    # Web Push (PWA) — VAPID. Dev defaults work for LAN; regenerate for production.
    # Generate: python scripts/generate_vapid_keys.py
    vapid_public_key: str = Field(
        default=(
            "BEfQDcHGGiHQVstj_nA4hXNk8GHwDN7oj-U-OJuI8YglXuQ9VNP1KBh4jPtrsR2sJUXmImPczmAg3_j_aU3z_Xg"
        ),
        alias="VAPID_PUBLIC_KEY",
    )
    vapid_private_key: str = Field(
        default="f6OxMayfU7jHDStAValJr7qVubXFeCeP4kFNXEoucHY",
        alias="VAPID_PRIVATE_KEY",
    )
    vapid_subject: str = Field(
        default="mailto:ops@iconnectplus.in",
        alias="VAPID_SUBJECT",
    )
    web_push_ttl_seconds: int = Field(default=86_400, alias="WEB_PUSH_TTL_SECONDS")

    # Notification Engine email channel delivers through SMTP_* below.
    # sync = deliver in-request (local/dev); async = Celery only
    email_delivery_mode: str = Field(default="sync", alias="EMAIL_DELIVERY_MODE")
    # Project stage-save emails - keep false until SMTP is configured
    project_stage_email_notifications_enabled: bool = Field(
        default=False,
        alias="PROJECT_STAGE_EMAIL_NOTIFICATIONS_ENABLED",
    )

    # Microsoft Graph / Entra (optional aliases for Graph mailbox + OAuth apps)
    microsoft_tenant_id: str = Field(default="", alias="MICROSOFT_TENANT_ID")
    microsoft_client_id: str = Field(default="", alias="MICROSOFT_CLIENT_ID")
    microsoft_client_secret: str = Field(default="", alias="MICROSOFT_CLIENT_SECRET")
    microsoft_redirect_uri: str = Field(default="", alias="MICROSOFT_REDIRECT_URI")
    microsoft_user_email_domain: str = Field(default="", alias="MICROSOFT_USER_EMAIL_DOMAIN")
    microsoft_platform_admin_emails: str = Field(
        default="", alias="MICROSOFT_PLATFORM_ADMIN_EMAILS"
    )
    azure_tenant_id: str = Field(default="", alias="AZURE_TENANT_ID")
    azure_client_id: str = Field(default="", alias="AZURE_CLIENT_ID")
    azure_client_secret: str = Field(default="", alias="AZURE_CLIENT_SECRET")
    azure_from_email: str = Field(default="", alias="AZURE_FROM_EMAIL")
    graph_mailbox_email: str = Field(default="", alias="GRAPH_MAILBOX_EMAIL")
    graph_mail_poll_enabled: bool = Field(default=True, alias="GRAPH_MAIL_POLL_ENABLED")

    # MailAPI — local M365 mail proxy (preferred without Graph secrets)
    mailapi_enabled: bool = Field(default=False, alias="MAILAPI_ENABLED")
    mailapi_base_url: str = Field(default="", alias="MAILAPI_BASE_URL")
    mailapi_api_key: str = Field(default="", alias="MAILAPI_API_KEY")
    mailapi_mailbox: str = Field(default="", alias="MAILAPI_MAILBOX")
    mailapi_poll_interval_seconds: int = Field(
        default=120, alias="MAILAPI_POLL_INTERVAL_SECONDS"
    )

    # Email → Service Request Ticket automation (IMAP / Graph / MailAPI)
    email_ticket_enabled: bool = Field(default=False, alias="EMAIL_TICKET_ENABLED")
    email_inbound_webhook_secret: str = Field(default="", alias="EMAIL_INBOUND_WEBHOOK_SECRET")
    email_ticket_default_branch_id: str | None = Field(
        default=None, alias="EMAIL_TICKET_DEFAULT_BRANCH_ID"
    )
    email_ticket_default_category_id: str | None = Field(
        default=None, alias="EMAIL_TICKET_DEFAULT_CATEGORY_ID"
    )
    email_ticket_default_customer_id: str | None = Field(
        default=None, alias="EMAIL_TICKET_DEFAULT_CUSTOMER_ID"
    )
    email_ticket_subject_patterns: str = Field(
        default="ticket", alias="EMAIL_TICKET_SUBJECT_PATTERNS"
    )
    email_ticket_accept_all: bool = Field(default=False, alias="EMAIL_TICKET_ACCEPT_ALL")
    smtp_host: str = Field(default="", alias="SMTP_HOST")
    smtp_port: int = Field(default=587, alias="SMTP_PORT")
    smtp_user: str = Field(default="", alias="SMTP_USER")
    smtp_password: str = Field(default="", alias="SMTP_PASSWORD")
    smtp_from_address: str = Field(default="", alias="SMTP_FROM_ADDRESS")
    # Procurement / SCM outbound From (falls back to SMTP_FROM_ADDRESS when empty)
    smtp_procurement_from_address: str = Field(
        default="",
        alias="SMTP_PROCUREMENT_FROM_ADDRESS",
    )
    smtp_use_tls: bool = Field(default=True, alias="SMTP_USE_TLS")
    # Minimum seconds between SMTP sends (rate-limit friendly; Hostinger etc.)
    smtp_send_delay_seconds: float = Field(default=2.0, alias="SMTP_SEND_DELAY_SECONDS")
    imap_enabled: bool = Field(default=False, alias="IMAP_ENABLED")
    imap_host: str = Field(default="", alias="IMAP_HOST")
    imap_port: int = Field(default=993, alias="IMAP_PORT")
    imap_user: str = Field(default="", alias="IMAP_USER")
    imap_password: str = Field(default="", alias="IMAP_PASSWORD")
    imap_mailbox: str = Field(default="INBOX", alias="IMAP_MAILBOX")
    imap_poll_interval_seconds: int = Field(default=120, alias="IMAP_POLL_INTERVAL_SECONDS")
    sms_gateway_enabled: bool = Field(default=False, alias="SMS_GATEWAY_ENABLED")
    sms_gateway_url: str = Field(default="", alias="SMS_GATEWAY_URL")
    sms_gateway_api_key: str = Field(default="", alias="SMS_GATEWAY_API_KEY")
    whatsapp_gateway_enabled: bool = Field(default=False, alias="WHATSAPP_GATEWAY_ENABLED")
    whatsapp_gateway_url: str = Field(default="", alias="WHATSAPP_GATEWAY_URL")
    whatsapp_gateway_api_key: str = Field(default="", alias="WHATSAPP_GATEWAY_API_KEY")
    service_followup_hours: int = Field(default=24, alias="SERVICE_FOLLOWUP_HOURS")
    service_reopen_restart_sla: bool = Field(default=False, alias="SERVICE_REOPEN_RESTART_SLA")
    service_roster_visibility_enabled: bool = Field(
        default=False, alias="SERVICE_ROSTER_VISIBILITY_ENABLED"
    )
    service_roster_open_reminder_enabled: bool = Field(
        default=True, alias="SERVICE_ROSTER_OPEN_REMINDER_ENABLED"
    )
    service_roster_open_reminder_seconds: int = Field(
        default=600, alias="SERVICE_ROSTER_OPEN_REMINDER_SECONDS"
    )
    service_working_day_start_hour: int = Field(
        default=9, alias="SERVICE_WORKING_DAY_START_HOUR"
    )
    service_working_day_end_hour: int = Field(default=18, alias="SERVICE_WORKING_DAY_END_HOUR")
    service_business_utc_offset_minutes: int = Field(
        default=330, alias="SERVICE_BUSINESS_UTC_OFFSET_MINUTES"
    )

    def resolved_graph_tenant_id(self) -> str:
        return (self.azure_tenant_id or self.microsoft_tenant_id or "").strip()

    def resolved_graph_client_id(self) -> str:
        return (self.azure_client_id or self.microsoft_client_id or "").strip()

    def resolved_graph_client_secret(self) -> str:
        return (self.azure_client_secret or self.microsoft_client_secret or "").strip()

    def resolved_graph_mailbox(self) -> str:
        return (
            self.graph_mailbox_email
            or self.azure_from_email
            or self.imap_user
            or ""
        ).strip()

    def resolved_support_mailbox(self) -> str:
        return (
            self.mailapi_mailbox
            or self.resolved_graph_mailbox()
            or ""
        ).strip()

    @property
    def mailapi_configured(self) -> bool:
        return bool(
            self.email_ticket_enabled
            and self.mailapi_enabled
            and (self.mailapi_base_url or "").strip()
            and (self.mailapi_api_key or "").strip()
        )

    @property
    def graph_mail_configured(self) -> bool:
        return bool(
            self.email_ticket_enabled
            and self.graph_mail_poll_enabled
            and self.resolved_graph_tenant_id()
            and self.resolved_graph_client_id()
            and self.resolved_graph_client_secret()
            and self.resolved_graph_mailbox()
        )

    def graph_credential_diagnostics(self) -> dict:
        present: list[str] = []
        missing: list[str] = []
        checks = {
            "tenant_id": self.resolved_graph_tenant_id(),
            "client_id": self.resolved_graph_client_id(),
            "client_secret": self.resolved_graph_client_secret(),
            "mailbox": self.resolved_graph_mailbox(),
        }
        for key, value in checks.items():
            (present if value else missing).append(key)
        return {
            "present": present,
            "missing": missing,
            "hint": "Set MICROSOFT_* or AZURE_* plus GRAPH_MAILBOX_EMAIL / AZURE_FROM_EMAIL",
        }

    # ElevenLabs Conversational AI (voice agent - server-side only)
    xi_api_key: str = Field(
        default="",
        validation_alias=AliasChoices("XI_API_KEY", "ELEVENLABS_API_KEY"),
    )
    elevenlabs_agent_id: str = Field(default="", alias="ELEVENLABS_AGENT_ID")

    # MCP server (ElevenLabs agent tool discovery)
    mcp_server_base_url: str = Field(
        default="http://127.0.0.1:8000",
        alias="MCP_SERVER_BASE_URL",
    )
    mcp_auth_token: str = Field(default="", alias="MCP_AUTH_TOKEN")

    frontend_url: str = Field(default="http://localhost:3000", alias="FRONTEND_URL")
    # Public origin used only in outbound email deep links (Open / Reset / Login).
    # Keep FRONTEND_URL as the stack origin (IP / LAN); set this for the customer-facing host.
    # Default empty → resolved_email_frontend_url() falls back, then rewrites sslip/LAN to erp.iconnectplus.in.
    email_frontend_url: str = Field(default="", alias="EMAIL_FRONTEND_URL")
    # Canonical customer-facing ERP web host for outbound mail links.
    email_public_web_url: str = Field(
        default="https://erp.iconnectplus.in",
        alias="EMAIL_PUBLIC_WEB_URL",
    )
    employee_app_url: str = Field(
        default="http://localhost:3001",
        alias="EMPLOYEE_APP_URL",
    )

    openai_api_key: str = Field(default="", alias="OPENAI_API_KEY")
    openai_base_url: str = Field(default="https://api.openai.com/v1", alias="OPENAI_BASE_URL")
    openai_model: str = Field(default="gpt-4o-mini", alias="OPENAI_MODEL")
    openai_image_model: str = Field(default="gpt-image-2.5-flare", alias="OPENAI_IMAGE_MODEL")

    # Canva Connect (Marketing "Edit in Canva")
    canva_client_id: str = Field(default="", alias="CANVA_CLIENT_ID")
    canva_client_secret: str = Field(default="", alias="CANVA_CLIENT_SECRET")
    canva_redirect_uri: str = Field(
        default="http://localhost:3000/marketing/content",
        alias="CANVA_REDIRECT_URI",
    )
    canva_scopes: str = Field(
        default="asset:read asset:write design:content:write design:meta:read",
        alias="CANVA_SCOPES",
    )

    # Frankfurter FX (USD→INR) — free lifetime, no API key (https://frankfurter.dev/)
    frankfurter_enabled: bool = Field(default=True, alias="FRANKFURTER_ENABLED")
    frankfurter_base_url: str = Field(
        default="https://api.frankfurter.dev",
        alias="FRANKFURTER_BASE_URL",
    )
    frankfurter_cache_ttl_seconds: int = Field(
        default=43200,
        alias="FRANKFURTER_CACHE_TTL_SECONDS",
        description="Cache USD→INR for 12h (rates update once per day).",
    )
    frankfurter_fallback_usd_inr: float = Field(
        default=95.0,
        alias="FRANKFURTER_FALLBACK_USD_INR",
        description="Used when Frankfurter is unreachable.",
    )

    org_email_domain: str = Field(default="cachedigitech.com", alias="ORG_EMAIL_DOMAIN")
    # HRMS employee codes that count as real onboarded employees (e.g. CT5345, CDPL2014).
    hrms_employee_code_pattern: str = Field(
        default=r"^[A-Za-z]{2,6}[0-9]{3,}$",
        alias="HRMS_EMPLOYEE_CODE_PATTERN",
    )
    password_reset_token_minutes: int = Field(default=30, alias="PASSWORD_RESET_TOKEN_MINUTES")

    # Landing access gate (iconnectplus.com Sign in → code → demo | iConnectPlus ERP)
    access_code_demo: str = Field(default="ICP-DEMO-2026", alias="ACCESS_CODE_DEMO")
    access_code_connectplus: str = Field(
        default="ICP-CONNECT-2026",
        alias="ACCESS_CODE_CONNECTPLUS",
    )
    access_gate_token_hours: int = Field(default=12, alias="ACCESS_GATE_TOKEN_HOURS")

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: str | list[str]) -> list[str]:
        if isinstance(value, str):
            cleaned = value.strip().removeprefix("[").removesuffix("]")
            return [
                origin.strip().strip("\"'")
                for origin in cleaned.split(",")
                if origin.strip().strip("\"'")
            ]
        return value

    @field_validator("cors_origin_regex", mode="before")
    @classmethod
    def parse_cors_origin_regex(cls, value: str | None) -> str | None:
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        return value

    @field_validator("ess_face_match_threshold", mode="before")
    @classmethod
    def parse_ess_face_match_threshold(cls, value: object) -> object:
        # Coolify often ships KEY= with an empty string; treat as default.
        if value is None or (isinstance(value, str) and not value.strip()):
            return 0.40
        return value

    @property
    def is_development(self) -> bool:
        return self.environment.lower() == "development"

    @property
    def resolved_crm_upload_root(self) -> Path:
        if self.crm_upload_root.strip():
            return Path(self.crm_upload_root)
        return _API_ROOT / "var" / "crm-attachments"

    @property
    def resolved_project_tracker_upload_root(self) -> Path:
        if self.project_tracker_upload_root.strip():
            return Path(self.project_tracker_upload_root)
        return _API_ROOT / "var" / "project-trackers"

    @property
    def resolved_asset_storage_path(self) -> Path:
        if self.asset_storage_path.strip():
            return Path(self.asset_storage_path)
        return _API_ROOT / "var" / "asset-storage"

    @property
    def uses_minio_object_storage(self) -> bool:
        backend = (self.object_storage_backend or "local").strip().lower()
        return backend in {"minio", "s3"}

    @property
    def uses_minio_asset_storage(self) -> bool:
        backend = (self.asset_storage_backend or "local").strip().lower()
        return backend in {"minio", "s3"}

    @property
    def s3_configured(self) -> bool:
        """MinIO requires bucket, endpoint, and access keys (no AWS IAM fallback)."""
        return bool(
            self.s3_bucket.strip()
            and self.s3_endpoint_url.strip()
            and self.aws_access_key_id.strip()
            and self.aws_secret_access_key.strip()
        )

    @property
    def smtp_configured(self) -> bool:
        return bool(self.smtp_host and self.smtp_from_address)

    def resolved_email_frontend_url(self) -> str:
        """Public web origin for links inside outbound emails only.

        Never emit sslip.io / raw LAN Traefik hosts in mail — recipients cannot
        open those. Prefer EMAIL_FRONTEND_URL, then rewrite unsafe FRONTEND_URL
        fallbacks to EMAIL_PUBLIC_WEB_URL (default https://erp.iconnectplus.in).
        Localhost stays as-is for local SMTP testing.
        """
        from urllib.parse import urlparse

        public = (self.email_public_web_url or "https://erp.iconnectplus.in").strip().rstrip("/")
        raw = (
            self.email_frontend_url.strip()
            or self.frontend_url.strip()
            or public
            or "http://localhost:3000"
        ).rstrip("/")
        try:
            host = (urlparse(raw).hostname or "").lower()
        except Exception:  # noqa: BLE001
            host = ""
        if not host or host in {"localhost", "127.0.0.1"}:
            return raw
        # Lab / Traefik sslip and private IPs are not usable in customer inboxes.
        if (
            host.endswith(".sslip.io")
            or host.endswith(".nip.io")
            or host.startswith("172.16.")
            or host.startswith("192.168.")
            or host.startswith("10.")
        ):
            return public
        return raw

    def resolved_procurement_from_address(self) -> str:
        """From address for procurement / SCM mail (SES allows any verified-domain From)."""
        return (
            self.smtp_procurement_from_address.strip()
            or self.smtp_from_address.strip()
        )

    def resolve_smtp_from_address(
        self,
        *,
        event_type: str | None = None,
        payload: dict | None = None,
    ) -> str:
        """Pick From mailbox.

        - Vendor / customer SCM & PO mail → SMTP_PROCUREMENT_FROM_ADDRESS
        - Approvals / internal notify (still labeled iConnect Plus Procurement) → SMTP_FROM_ADDRESS
        """
        data = payload or {}
        override = str(data.get("_from_address") or "").strip()
        if override:
            return override
        from shared.email_utils import uses_procurement_mailbox

        if uses_procurement_mailbox(event_type=event_type, payload=data):
            return self.resolved_procurement_from_address()
        return self.smtp_from_address.strip()

    def resolve_smtp_from_display_name(
        self,
        *,
        event_type: str | None = None,
        payload: dict | None = None,
    ) -> str:
        """Outlook display name: ``iConnect Plus {Module}`` (CRM, HRMS, ERP, …)."""
        from shared.email_utils import resolve_smtp_from_display_name

        return resolve_smtp_from_display_name(event_type=event_type, payload=payload)

    @property
    def imap_configured(self) -> bool:
        return bool(self.imap_enabled and self.imap_host and self.imap_user and self.imap_password)

    def smtp_diagnostics(self) -> dict:
        """Safe SMTP diagnostics for UI (never returns secret values)."""
        checks = {
            "SMTP_HOST": bool(self.smtp_host.strip()),
            "SMTP_FROM_ADDRESS": bool(self.smtp_from_address.strip()),
        }
        missing = [name for name, ok in checks.items() if not ok]
        return {
            "configured": not missing,
            "missing": missing,
            "present": [name for name, ok in checks.items() if ok],
            "host": self.smtp_host.strip() or None,
            "port": self.smtp_port,
            "use_tls": self.smtp_use_tls,
            "auth": bool(self.smtp_user.strip()),
            "from_email": self.smtp_from_address.strip() or None,
            "procurement_from_email": self.resolved_procurement_from_address() or None,
            "send_delay_seconds": self.smtp_send_delay_seconds,
            "env_files_found": [p for p in _ENV_FILES if Path(p).is_file()],
            "hint": (
                None
                if not missing
                else "Set SMTP_HOST and SMTP_FROM_ADDRESS (plus SMTP_USER / SMTP_PASSWORD if "
                "your relay needs auth), then restart the API."
            ),
        }


@lru_cache
def get_settings() -> Settings:
    loaded = Settings()
    # Prefer VM primary; switch to local Docker URLs when VM is unreachable.
    from core.infra_resolve import apply_infra_fallback

    apply_infra_fallback(loaded)
    return loaded


settings = get_settings()
