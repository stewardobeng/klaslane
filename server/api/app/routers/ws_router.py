"""Realtime room socket: presence, chat, whiteboard strokes, hands, reactions."""
from __future__ import annotations

import json
import logging
import uuid

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..db import SessionLocal
from ..models import ChatMessage, ClassParticipant, ParticipantRole, ParticipantStatus
from ..tokens import resolve_participant
from ..ws import Peer, hub

router = APIRouter(tags=["realtime"])
log = logging.getLogger("gradroom.ws.router")

HOST_ROLES = ("host", "instructor")


@router.websocket("/ws/classes/{class_id}")
async def room_socket(websocket: WebSocket, class_id: uuid.UUID, pt: str | None = None):
    if not pt:
        await websocket.close(code=4401)
        return
    db = SessionLocal()
    try:
        participant, klass = resolve_participant(db, pt)
    except Exception:
        db.close()
        await websocket.close(code=4403)
        return
    if str(participant.class_id) != str(class_id):
        db.close()
        await websocket.close(code=4403)
        return
    db.close()

    await websocket.accept()
    role = participant.role.value
    peer = Peer(
        ws=websocket,
        class_id=str(class_id),
        participant_id=str(participant.id),
        display_name=participant.display_name,
        role=role,
        can_draw=participant.can_draw or role in HOST_ROLES,
    )
    if participant.status == ParticipantStatus.waiting:
        await websocket.send_json({"type": "waiting", "message": "Waiting for the host to admit you"})
    await hub.join(peer)
    await websocket.send_json(
        {
            "type": "hello",
            "participant_id": peer.participant_id,
            "role": role,
            "can_draw": peer.can_draw,
            "status": participant.status.value,
        }
    )

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            mtype = msg.get("type")

            if mtype == "ping":
                await websocket.send_json({"type": "pong"})

            elif mtype == "chat":
                text = (msg.get("text") or "").strip()[:2000]
                if not text:
                    continue
                db = SessionLocal()
                try:
                    p = db.get(ClassParticipant, uuid.UUID(peer.participant_id))
                    row = ChatMessage(
                        class_id=class_id,
                        user_id=p.user_id if p else None,
                        participant_id=p.id if p else None,
                        display_name=peer.display_name,
                        text=text,
                    )
                    db.add(row)
                    db.commit()
                    payload = {
                        "type": "chat",
                        "message": {
                            "id": str(row.id),
                            "participant_id": peer.participant_id,
                            "display_name": row.display_name,
                            "text": row.text,
                            "created_at": row.created_at.isoformat(),
                            "user_id": str(row.user_id) if row.user_id else None,
                        },
                    }
                finally:
                    db.close()
                await hub.broadcast(str(class_id), payload)

            elif mtype == "wb_stroke":
                if peer.role not in HOST_ROLES and not peer.can_draw:
                    await websocket.send_json({"type": "error", "code": "draw_denied"})
                    continue
                await hub.broadcast(
                    str(class_id),
                    {
                        "type": "wb_stroke",
                        "page_index": msg.get("page_index", 0),
                        "stroke": msg.get("stroke"),
                        "by": peer.participant_id,
                    },
                    skip=peer.participant_id,
                )

            elif mtype == "wb_page":
                page = msg.get("page_index")
                if peer.role in HOST_ROLES and type(page) is int and 0 <= page <= 50:
                    await hub.broadcast(
                        str(class_id), {"type": "wb_page", "page_index": page}, skip=peer.participant_id,
                    )

            elif mtype == "wb_clear":
                if peer.role not in HOST_ROLES and not peer.can_draw:
                    continue
                await hub.broadcast(
                    str(class_id),
                    {"type": "wb_clear", "page_index": msg.get("page_index", 0)},
                    skip=peer.participant_id,
                )

            elif mtype == "reaction":
                await hub.broadcast(
                    str(class_id),
                    {
                        "type": "reaction",
                        "emoji": str(msg.get("emoji", "👍"))[:8],
                        "display_name": peer.display_name,
                        "participant_id": peer.participant_id,
                    },
                )

            elif mtype == "raise_hand":
                hub.add_hand(str(class_id), peer.participant_id, peer.display_name)
                await hub.broadcast(str(class_id), {"type": "hands", "hands": hub.room(str(class_id)).hands})

            elif mtype == "lower_hand":
                hub.remove_hand(str(class_id), peer.participant_id)
                await hub.broadcast(str(class_id), {"type": "hands", "hands": hub.room(str(class_id)).hands})

            elif mtype == "lower_hand_for":
                if peer.role in HOST_ROLES:
                    hub.remove_hand(str(class_id), str(msg.get("participant_id")))
                    await hub.broadcast(str(class_id), {"type": "hands", "hands": hub.room(str(class_id)).hands})

            elif mtype == "state":
                await websocket.send_json(
                    {"type": "state", "roster": hub.room(str(class_id)).roster(), "hands": hub.room(str(class_id)).hands}
                )

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.warning("ws error for %s: %s", peer.participant_id, exc)
    finally:
        await hub.leave(str(class_id), peer.participant_id, websocket)
