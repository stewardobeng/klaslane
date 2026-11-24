"""In-room realtime hub: chat, whiteboard, reactions, hand raises, tasks, presence."""
from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

log = logging.getLogger("gradroom.ws")


@dataclass
class Peer:
    ws: WebSocket
    class_id: str
    participant_id: str
    display_name: str
    role: str
    can_draw: bool


@dataclass
class Room:
    peers: dict[str, Peer] = field(default_factory=dict)
    hands: list[dict[str, Any]] = field(default_factory=list)

    def roster(self) -> list[dict[str, Any]]:
        return [
            {
                "participant_id": p.participant_id,
                "display_name": p.display_name,
                "role": p.role,
                "can_draw": p.can_draw,
            }
            for p in self.peers.values()
        ]


class Hub:
    def __init__(self) -> None:
        self.rooms: dict[str, Room] = {}
        self.lock = asyncio.Lock()

    def room(self, class_id: str) -> Room:
        return self.rooms.setdefault(class_id, Room())

    async def join(self, peer: Peer) -> None:
        async with self.lock:
            r = self.room(peer.class_id)
            r.peers[peer.participant_id] = peer
        await self.broadcast(peer.class_id, {"type": "presence", "event": "join", "roster": self.room(peer.class_id).roster()})
        await self.broadcast(peer.class_id, {"type": "hands", "hands": self.room(peer.class_id).hands})

    async def leave(self, class_id: str, participant_id: str, ws: WebSocket | None = None) -> None:
        async with self.lock:
            r = self.rooms.get(class_id)
            if not r:
                return
            current = r.peers.get(participant_id)
            if ws is not None and (not current or current.ws is not ws):
                return
            r.peers.pop(participant_id, None)
            r.hands = [h for h in r.hands if h.get("participant_id") != participant_id]
            empty = not r.peers
        if empty:
            self.rooms.pop(class_id, None)
            return
        await self.broadcast(class_id, {"type": "presence", "event": "leave", "roster": self.room(class_id).roster()})
        await self.broadcast(class_id, {"type": "hands", "hands": self.room(class_id).hands})

    async def rename_peer(self, class_id: str, participant_id: str, name: str) -> None:
        async with self.lock:
            room = self.rooms.get(class_id)
            if not room:
                return
            peer = room.peers.get(participant_id)
            if peer:
                peer.display_name = name
            for hand in room.hands:
                if hand["participant_id"] == participant_id:
                    hand["display_name"] = name
        await self.broadcast(class_id, {"type": "hands", "hands": room.hands})

    async def broadcast(self, class_id: str, payload: dict[str, Any], skip: str | None = None) -> None:
        r = self.rooms.get(class_id)
        if not r:
            return
        dead: list[str] = []
        for pid, peer in list(r.peers.items()):
            if skip and pid == skip:
                continue
            try:
                await peer.ws.send_json(payload)
            except Exception:
                dead.append(pid)
        for pid in dead:
            r.peers.pop(pid, None)

    async def send_to(self, class_id: str, participant_id: str, payload: dict[str, Any]) -> None:
        r = self.rooms.get(class_id)
        if not r:
            return
        peer = r.peers.get(participant_id)
        if peer:
            try:
                await peer.ws.send_json(payload)
            except Exception:
                r.peers.pop(participant_id, None)

    async def broadcast_to_roles(self, class_id: str, payload: dict[str, Any], roles: tuple[str, ...]) -> None:
        r = self.rooms.get(class_id)
        if not r:
            return
        for peer in list(r.peers.values()):
            if peer.role in roles:
                try:
                    await peer.ws.send_json(payload)
                except Exception:
                    r.peers.pop(peer.participant_id, None)

    def set_can_draw(self, class_id: str, participant_id: str, can_draw: bool) -> None:
        r = self.rooms.get(class_id)
        if r and participant_id in r.peers:
            r.peers[participant_id].can_draw = can_draw

    def add_hand(self, class_id: str, participant_id: str, display_name: str) -> None:
        r = self.room(class_id)
        if any(h["participant_id"] == participant_id for h in r.hands):
            return
        r.hands.append({"participant_id": participant_id, "display_name": display_name})

    def remove_hand(self, class_id: str, participant_id: str) -> None:
        r = self.room(class_id)
        r.hands = [h for h in r.hands if h["participant_id"] != participant_id]

    def members(self, class_id: str) -> list[str]:
        r = self.rooms.get(class_id)
        return list(r.peers.keys()) if r else []


hub = Hub()


def parse_uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except (ValueError, AttributeError, TypeError):
        return None
