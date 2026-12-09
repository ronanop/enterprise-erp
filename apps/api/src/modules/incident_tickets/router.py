"""Incident Tickets module router aggregation."""

from fastapi import APIRouter

from modules.incident_tickets.routers import incident_tickets_router

incident_tickets_module_router = APIRouter(prefix="/incident-tickets")
incident_tickets_module_router.include_router(incident_tickets_router)
