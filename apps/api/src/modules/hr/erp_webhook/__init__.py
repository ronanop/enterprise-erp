"""HRMS → ERP outbound webhooks (additive; does not affect HRMS UI)."""

from modules.hr.erp_webhook.emitter import emit_erp_event

__all__ = ["emit_erp_event"]
