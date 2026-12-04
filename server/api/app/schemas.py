"""Pydantic request/response schemas."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr, field_validator


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- auth ----------
class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=200)
    role: Literal["student", "instructor"] = "student"
    classroom_code: str | None = Field(default=None, max_length=24)
    instructor_code: SecretStr | None = Field(default=None, max_length=128)


class LoginIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)
    classroom_code: str | None = Field(default=None, max_length=24)


class ForgotPasswordIn(BaseModel):
    email: EmailStr


class ResetPasswordIn(BaseModel):
    token: SecretStr = Field(min_length=32, max_length=128)
    password: SecretStr = Field(min_length=8, max_length=200)


class UserOut(ORMModel):
    id: uuid.UUID
    name: str
    email: EmailStr
    role: str
    created_at: datetime
    avatar_url: str | None
    two_factor_enabled: bool
    authenticator_enabled: bool = False
    passkey_enabled: bool = False
    whatsapp_phone_hint: str | None = None

    @field_validator("role", mode="before")
    @classmethod
    def _role(cls, v: Any) -> str:
        return getattr(v, "value", v)


class AuthOut(BaseModel):
    user: UserOut
    access_token: str
    csrf_token: str
    token_type: str = "bearer"


class UpdateProfileIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class LoginChallengeOut(BaseModel):
    two_factor_required: Literal[True] = True
    challenge: str
    methods: list[Literal["authenticator", "whatsapp", "passkey", "recovery"]]
    whatsapp_phone_hint: str | None = None


class LoginChallengeIn(BaseModel):
    challenge: SecretStr = Field(min_length=32, max_length=64)


class LoginCodeIn(LoginChallengeIn):
    code: SecretStr = Field(min_length=6, max_length=48)
    method: Literal["authenticator", "whatsapp", "recovery"] | None = None


class PasskeyResponseIn(BaseModel):
    credential: dict[str, Any]


class LoginPasskeyIn(LoginChallengeIn, PasskeyResponseIn):
    pass


class CurrentPasswordIn(BaseModel):
    current_password: SecretStr = Field(min_length=1, max_length=200)


class ChangePasswordIn(CurrentPasswordIn):
    new_password: SecretStr = Field(min_length=8, max_length=200)
    code: SecretStr | None = Field(default=None, min_length=6, max_length=48)


class WhatsappSetupIn(CurrentPasswordIn):
    phone: str = Field(min_length=8, max_length=32)
    code: SecretStr | None = Field(default=None, min_length=6, max_length=48)


class WhatsappConfirmIn(BaseModel):
    phone: str = Field(min_length=8, max_length=32)
    code: SecretStr = Field(min_length=6, max_length=6)


class WhatsappSentOut(BaseModel):
    expires_in: int


class AuthenticatorSetupIn(CurrentPasswordIn):
    code: SecretStr | None = Field(default=None, min_length=6, max_length=48)


class TwoFactorCodeIn(BaseModel):
    code: SecretStr = Field(min_length=6, max_length=48)


class ManageTwoFactorIn(CurrentPasswordIn, TwoFactorCodeIn):
    pass


class TwoFactorSetupOut(BaseModel):
    secret: str
    qr_image: str
    expires_at: datetime


class RecoveryCodesOut(BaseModel):
    user: UserOut
    recovery_codes: list[str]


# ---------- classes ----------
class ClassCreateIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    subject: str = Field(default="General", max_length=120)
    description: str = Field(default="", max_length=4000)
    start_at: datetime
    duration_min: int = Field(default=60, ge=5, le=480)
    waiting_room: bool = True


class MeetingCreateIn(BaseModel):
    title: str = Field(default="Meeting", max_length=200)


class ClassUpdateIn(BaseModel):
    title: str | None = Field(default=None, min_length=3, max_length=200)
    subject: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    start_at: datetime | None = None
    duration_min: int | None = Field(default=None, ge=5, le=480)
    allow_guests: bool | None = None
    waiting_room: bool | None = None
    recording_enabled: bool | None = None


class ClassOut(ORMModel):
    id: uuid.UUID
    title: str
    subject: str
    description: str
    host_id: uuid.UUID
    host_name: str | None = None
    classroom_id: uuid.UUID | None = None
    school_id: uuid.UUID | None = None
    is_meeting: bool = False
    allow_guests: bool = False
    start_at: datetime
    duration_min: int
    join_code: str
    status: str
    waiting_room: bool
    room_locked: bool
    recording_enabled: bool
    mediasoup_enabled: bool = False
    started_at: datetime | None
    ended_at: datetime | None
    created_at: datetime
    participant_count: int = 0
    is_host: bool = False

    @field_validator("status", mode="before")
    @classmethod
    def _status(cls, v: Any) -> str:
        return getattr(v, "value", v)


class ParticipantOut(ORMModel):
    id: uuid.UUID
    display_name: str
    role: str
    status: str
    can_draw: bool
    identity: str
    joined_at: datetime | None

    @field_validator("role", "status", mode="before")
    @classmethod
    def _enums(cls, v: Any) -> str:
        return getattr(v, "value", v)


class JoinIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=120)
    invite_token: str | None = None


class ParticipantNameIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=120)


class GuestJoinIn(BaseModel):
    code: str = Field(min_length=3, max_length=24)
    display_name: str = Field(min_length=1, max_length=120)


class InviteJoinIn(BaseModel):
    invite_token: str = Field(min_length=10, max_length=128)
    display_name: str = Field(min_length=1, max_length=120)


class JoinOut(BaseModel):
    participant: ParticipantOut
    display_name_locked: bool = False
    class_id: uuid.UUID
    status: str
    participant_token: str | None = None
    livekit_url: str | None = None
    livekit_token: str | None = None
    mediasoup_enabled: bool = False
    is_host: bool = False
    can_draw: bool = False
    waiting_room: bool = False


class LiveKitTokenOut(BaseModel):
    url: str
    token: str
    can_publish: bool
    can_subscribe: bool
    room_admin: bool


# ---------- chat ----------
class ChatMessageOut(ORMModel):
    id: uuid.UUID
    participant_id: uuid.UUID | None
    display_name: str
    text: str
    created_at: datetime
    user_id: uuid.UUID | None


class ChatSendIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


# ---------- whiteboard ----------
class WhiteboardPageOut(ORMModel):
    page_index: int
    strokes: list[Any]
    updated_at: datetime


class WhiteboardSaveIn(BaseModel):
    page_index: int = Field(ge=0, le=50)
    strokes: list[Any] = Field(default_factory=list, max_length=5000)


class WhiteboardPointIn(BaseModel):
    x: float = Field(ge=0, le=1600)
    y: float = Field(ge=0, le=900)


class WhiteboardStrokeIn(BaseModel):
    id: uuid.UUID
    tool: Literal["pen", "highlighter", "eraser"]
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    width: int = Field(ge=1, le=72)
    points: list[WhiteboardPointIn] = Field(min_length=1, max_length=5000)


# ---------- tasks ----------
class TaskCreateIn(BaseModel):
    kind: Literal["poll", "quiz", "file"]
    title: str = Field(min_length=2, max_length=300)
    options: list[str] = Field(default_factory=list, max_length=12)
    correct_index: int | None = Field(default=None, ge=0, le=11)


class TaskOut(ORMModel):
    id: uuid.UUID
    kind: str
    title: str
    options: list[Any]
    correct_index: int | None
    answered: bool = False
    is_open: bool
    created_at: datetime

    @field_validator("kind", mode="before")
    @classmethod
    def _kind(cls, v: Any) -> str:
        return getattr(v, "value", v)


class TaskRespondIn(BaseModel):
    answer_index: int | None = Field(default=None, ge=0, le=11)
    text: str | None = Field(default=None, max_length=4000)
    file_name: str | None = Field(default=None, max_length=255)


class TaskResultsOut(BaseModel):
    task: TaskOut
    counts: list[int]
    responses: list[dict[str, Any]]


# ---------- recordings ----------
class RecordingOut(ORMModel):
    id: uuid.UUID
    status: str
    file_name: str | None
    size_bytes: int | None
    duration_sec: int | None
    started_at: datetime
    paused_at: datetime | None = None
    elapsed_before_sec: int = 0
    continuation_of: uuid.UUID | None = None
    ended_at: datetime | None
    error: str | None = None

    @field_validator("status", mode="before")
    @classmethod
    def _status(cls, v: Any) -> str:
        return getattr(v, "value", v)


class AdminRecordingOut(RecordingOut):
    class_id: uuid.UUID
    class_title: str


class DocumentOut(ORMModel):
    id: uuid.UUID
    original_name: str
    mime_type: str
    size_bytes: int
    page_count: int
    current_page: int
    created_at: datetime


class ErrorEnvelope(BaseModel):
    error: str
    code: str = "error"
    detail: Any | None = None
