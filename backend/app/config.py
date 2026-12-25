from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings, read from environment variables (or a local .env)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    swiftly_api_key: str = ""
    swiftly_agency: str = "miami"
    database_url: str = ""
    redis_url: str = "redis://redis:6379/0"

    # Ingestion worker
    swiftly_base_url: str = "https://api.goswift.ly/real-time"
    positions_interval_s: float = 15
    trip_updates_interval_s: float = 30
    # Swiftly allows 180 requests per 15 minutes; stay well under it.
    swiftly_max_requests: int = 150
    swiftly_window_s: float = 900
    gtfs_refresh_interval_s: float = 24 * 3600
    raw_retention_days: int = 3
    # Whole calendar months of history to keep: raw GPS pings and computed results (trip
    # outcomes, stop arrivals, bunching). On the 1st of each month the oldest month goes.
    # At about 0.5 GB of pings a day, 11 months is roughly 165-180 GB. 0 keeps everything.
    retention_months: int = 11

    # API: vehicles not heard from in this long are left off the map.
    traffic_reports: bool = False
    vehicle_max_age_s: int = 1800

    # Commute alerts (browser push). Generate a key pair with `python -m app.alerts.keys`;
    # alerts are switched off while these are empty. The subject tells push services who
    # runs this sender: a mailto: address or a URL.
    vapid_public_key: str = ""
    vapid_private_key: str = ""
    # Who push services can contact: a mailto: address, or an https: site without a path.
    vapid_subject: str = "mailto:AndrewPuig77@users.noreply.github.com"

    # Trip planner place search (OpenStreetMap Nominatim). Its usage policy asks every app
    # to name itself in the User-Agent. Empty URL turns place search off.
    geocoder_url: str = "https://nominatim.openstreetmap.org/search"
    geocoder_user_agent: str = "ghost-bus-miami (+https://github.com/AndrewPuig77/ghost-bus-miami)"

    # Walking distances and paths (OSRM, foot profile). The public server allows light use, at
    # most one request a second. Empty goes back to straight-line estimates.
    walk_router_url: str = "https://routing.openstreetmap.de/routed-foot"

    @property
    def psycopg_dsn(self) -> str:
        """DATABASE_URL without the SQLAlchemy driver suffix, for direct psycopg use."""
        return self.database_url.replace("postgresql+psycopg://", "postgresql://", 1)


@lru_cache
def get_settings() -> Settings:
    return Settings()
