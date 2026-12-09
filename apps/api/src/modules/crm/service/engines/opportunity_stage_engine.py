"""Opportunity stage history engine."""

from modules.crm.domain.exceptions import InvalidOpportunityState


class OpportunityStageEngine:
    def validate_transition(self, from_stage: str, to_stage: str) -> None:
        if from_stage == to_stage:
            return
        allowed = {
            "qualification": {"discovery", "proposal", "negotiation", "won", "lost"},
            "discovery": {"proposal", "negotiation", "won", "lost"},
            "proposal": {"negotiation", "won", "lost"},
            "negotiation": {"won", "lost"},
            "needs_analysis": {"proposal", "negotiation", "won", "lost"},
            "value_proposition": {"proposal", "negotiation", "won", "lost"},
        }
        # Imported / custom stages (e.g. Zoho) are not locked to the native graph.
        if from_stage not in allowed:
            return
        if to_stage not in allowed.get(from_stage, set()):
            raise InvalidOpportunityState(f"Invalid stage transition {from_stage} -> {to_stage}")
