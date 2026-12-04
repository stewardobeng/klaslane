"""Application settings loaded from environment."""
from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://gradroom:gradroom@db:5432/gradroom"
    jwt_secret: str = "change-me"
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 20
    refresh_token_days: int = 365

    livekit_url: str = "http://livekit:7880"
    livekit_public_url: str = "wss://klaslane.steprotech.com"
    livekit_api_key: str = ""
    livekit_api_secret: str = ""

    egress_out_dir: str = "/out"
    recording_template_url: str = "http://api:8000/internal/recording/"
    recordings_dir: str = "/recordings"
    recording_publication_local_only: bool = False
    recording_compression_enabled: bool = True
    recording_compression_idle_only: bool = False
    recording_compression_cloud_only: bool = False
    uploads_dir: str = "/uploads"
    slide_converter_url: str = ""
    mediasoup_archive_secret_file: str = ""
    mediasoup_default_enabled: bool = False
    whatsapp_webhook_base: str = "https://steward.steprotech.com/webhook"
    whatsapp_webhook_token: str = ""
    upload_max_mb: int = 25
    recording_max_minutes: int = 120

    public_origin: str = "https://klaslane.steprotech.com"
    cookie_secure: bool = True
    admin_email: str = "admin@gradroom.local"
    admin_password: str = ""
    seed_demo: bool = False

    class Config:
        env_file = ".env"
        extra = "ignore"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
