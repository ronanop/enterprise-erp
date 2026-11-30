"""ESS Integration pull client — remote API → local HR."""

__all__ = ["EssIntegrationPullService"]


def __getattr__(name: str):
    if name == "EssIntegrationPullService":
        from modules.ess.integration.pull_service import EssIntegrationPullService

        return EssIntegrationPullService
    raise AttributeError(name)
