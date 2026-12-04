"""Video calls — privacy, ICE servers, call lifecycle, per-minute coin billing, admin call logs.

Media flows peer-to-peer (WebRTC); this module only authorizes, signals state and bills the caller.
"""
import asyncio
import os
import time
import uuid
from typing import Literal, Optional

import httpx
from fastapi import Depends, HTTPException
from pydantic import BaseModel

from server import (
    api, db, logger, now_utc, iso, ws_manager, get_current_user, require_admin, chat_id, _parse_dt,
)

CALL_COST = 2               # coins per started minute, paid by the caller
RING_TIMEOUT_S = 45
OFFLINE_GRACE_S = 30        # both sides get this long to reconnect before the server ends the call
PRIVACY_DEFAULTS = {"hide_video": False, "who": "matches", "allowed_user_id": None}
STUN_FALLBACK = [{"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]}]

_billing_tasks: dict[str, asyncio.Task] = {}
_ice_cache: dict = {"at": 0.0, "servers": None}


def _privacy(u: dict) -> dict:
    return {**PRIVACY_DEFAULTS, **(u.get("call_privacy") or {})}


def _brief(u: dict) -> dict:
    return {"user_id": u["user_id"], "name": u.get("name"), "photo": (u.get("photos") or [None])[0]}


# ───────────── Privacy settings ─────────────
class PrivacyBody(BaseModel):
    hide_video: Optional[bool] = None
    who: Optional[Literal["matches", "everyone", "one", "nobody"]] = None
    allowed_user_id: Optional[str] = None


@api.get("/calls/privacy")
async def get_privacy(user: dict = Depends(get_current_user)):
    p = _privacy(user)
    allowed = None
    if p["allowed_user_id"]:
        u = await db.users.find_one({"user_id": p["allowed_user_id"]}, {"_id": 0, "user_id": 1, "name": 1, "photos": 1})
        allowed = _brief(u) if u else None
    return {**p, "allowed_user": allowed}


@api.patch("/calls/privacy")
async def update_privacy(body: PrivacyBody, user: dict = Depends(get_current_user)):
    changes = body.model_dump(exclude_unset=True)
    if changes.get("who") == "one" and not (changes.get("allowed_user_id") or _privacy(user)["allowed_user_id"]):
        raise HTTPException(status_code=400, detail="Choose a person first")
    if changes.get("allowed_user_id") and not await db.users.find_one({"user_id": changes["allowed_user_id"]}, {"_id": 1}):
        raise HTTPException(status_code=404, detail="User not found")
    if changes:
        await db.users.update_one({"user_id": user["user_id"]}, {"$set": {f"call_privacy.{k}": v for k, v in changes.items()}})
    fresh = await db.users.find_one({"user_id": user["user_id"]}, {"_id": 0})
    return await get_privacy(fresh)


async def _callee_allows(callee: dict, caller: dict) -> bool:
    p = _privacy(callee)
    if caller["user_id"] in (callee.get("blocked") or []) or callee["user_id"] in (caller.get("blocked") or []):
        return False
    if p["who"] == "everyone":
        return True
    if p["who"] == "nobody":
        return False
    if p["who"] == "one":
        return p["allowed_user_id"] == caller["user_id"]
    # "matches": mutual match, or the callee liked the caller
    pair = sorted([callee["user_id"], caller["user_id"]])
    if await db.matches.find_one({"users": {"$all": pair}}, {"_id": 1}):
        return True
    return bool(await db.likes.find_one({"from_user": callee["user_id"], "to_user": caller["user_id"], "type": {"$in": ["like", "super"]}}, {"_id": 1}))


# ───────────── ICE servers (Metered TURN with STUN fallback) ─────────────
@api.get("/calls/ice-servers")
async def ice_servers(user: dict = Depends(get_current_user)):
    return {"iceServers": await _get_ice_servers()}


async def _get_ice_servers() -> list:
    domain, key = os.environ.get("METERED_DOMAIN"), os.environ.get("METERED_API_KEY")
    if not (domain and key):
        return STUN_FALLBACK
    if _ice_cache["servers"] and time.time() - _ice_cache["at"] < 3600:
        return _ice_cache["servers"]
    try:
        domain = domain.strip().removeprefix("https://").removeprefix("http://").split("/")[0]
        key = key.strip()
        async with httpx.AsyncClient(timeout=8) as client:
            r = await client.get(f"https://{domain}/api/v1/turn/credentials", params={"apiKey": key})
            if r.status_code == 401:
                # Account secret key given instead of a credential API key → look one up
                lst = await client.get(f"https://{domain}/api/v2/turn/credentials", params={"secretKey": key})
                lst.raise_for_status()
                creds = lst.json().get("data") or []
                if not creds:
                    raise ValueError("no TURN credentials in Metered account")
                r = await client.get(f"https://{domain}/api/v1/turn/credentials", params={"apiKey": creds[0]["apiKey"]})
        r.raise_for_status()
        servers = r.json()
        if not isinstance(servers, list):
            raise ValueError("unexpected ICE payload")
        _ice_cache.update(at=time.time(), servers=servers)
        return servers
    except Exception as e:  # never log the key / query string
        logger.warning(f"[calls] TURN credentials unavailable: {type(e).__name__}")
        return _ice_cache["servers"] or STUN_FALLBACK


# ───────────── Call lifecycle ─────────────
class StartBody(BaseModel):
    callee_id: str


class EndBody(BaseModel):
    reason: Optional[str] = None


async def _busy(user_id: str) -> bool:
    return bool(await db.calls.find_one({"status": {"$in": ["ringing", "active"]}, "$or": [{"caller_id": user_id}, {"callee_id": user_id}]}, {"_id": 1}))


async def _notify(call: dict, payload: dict):
    for uid in (call["caller_id"], call["callee_id"]):
        await ws_manager.send_to(uid, payload)


async def _finish(call_id: str, status: str, reason: Optional[str] = None, from_statuses=("ringing", "active")) -> Optional[dict]:
    """Atomically move a call to a final status; returns the updated call or None if already final."""
    call = await db.calls.find_one({"call_id": call_id}, {"_id": 0})
    if not call or call["status"] not in from_statuses:
        return None
    ended = now_utc()
    duration = 0
    if call.get("accepted_at"):
        duration = max(0, int((ended - _parse_dt(call["accepted_at"])).total_seconds()))
    res = await db.calls.update_one({"call_id": call_id, "status": call["status"]},
                                    {"$set": {"status": status, "end_reason": reason, "ended_at": iso(ended), "duration_s": duration}})
    if res.modified_count == 0:
        return None
    task = _billing_tasks.pop(call_id, None)
    if task and task is not asyncio.current_task():
        task.cancel()
    call.update(status=status, end_reason=reason, ended_at=iso(ended), duration_s=duration)
    await _notify(call, {"type": "call_ended", "data": {"call_id": call_id, "status": status, "reason": reason, "duration_s": duration, "coins_spent": call.get("coins_spent", 0)}})
    return call


async def _charge_minute(call: dict) -> bool:
    res = await db.users.update_one({"user_id": call["caller_id"], "coins": {"$gte": CALL_COST}}, {"$inc": {"coins": -CALL_COST}})
    if res.modified_count == 0:
        return False
    await db.calls.update_one({"call_id": call["call_id"]}, {"$inc": {"coins_spent": CALL_COST, "minutes_billed": 1}})
    await db.coin_spends.insert_one({"spend_id": f"sp_{uuid.uuid4().hex[:12]}", "user_id": call["caller_id"], "kind": "video_call",
                                     "call_id": call["call_id"], "coins": CALL_COST, "created_at": iso(now_utc())})
    caller = await db.users.find_one({"user_id": call["caller_id"]}, {"_id": 0, "coins": 1})
    await ws_manager.send_to(call["caller_id"], {"type": "call_billed", "data": {"call_id": call["call_id"], "coins": caller.get("coins", 0), "cost": CALL_COST}})
    return True


async def _billing_loop(call_id: str):
    """Bills the caller every started minute and ends ghost calls when a side stays offline."""
    try:
        next_bill = time.monotonic() + 60
        offline_since = None
        while True:
            await asyncio.sleep(5)
            call = await db.calls.find_one({"call_id": call_id}, {"_id": 0})
            if not call or call["status"] != "active":
                return
            online = ws_manager.is_online(call["caller_id"]) and ws_manager.is_online(call["callee_id"])
            offline_since = None if online else (offline_since or time.monotonic())
            if offline_since and time.monotonic() - offline_since > OFFLINE_GRACE_S:
                await _finish(call_id, "ended", "network")
                return
            if time.monotonic() >= next_bill:
                next_bill += 60
                if not await _charge_minute(call):
                    await _finish(call_id, "ended", "insufficient_coins")
                    return
    except asyncio.CancelledError:
        pass
    except Exception as e:
        logger.exception(f"[calls] billing loop failed: {e}")
        await _finish(call_id, "ended", "error")


async def _ring_timeout(call_id: str):
    await asyncio.sleep(RING_TIMEOUT_S)
    await _finish(call_id, "missed", "no_answer", from_statuses=("ringing",))


@api.post("/calls/start")
async def start_call(body: StartBody, user: dict = Depends(get_current_user)):
    if body.callee_id == user["user_id"]:
        raise HTTPException(status_code=400, detail="Cannot call yourself")
    callee = await db.users.find_one({"user_id": body.callee_id}, {"_id": 0})
    if not callee:
        raise HTTPException(status_code=404, detail="User not found")
    if not await _callee_allows(callee, user):
        raise HTTPException(status_code=403, detail={"code": "call_not_allowed", "message": "User not available for video call"})
    if int(user.get("coins") or 0) < CALL_COST:
        raise HTTPException(status_code=402, detail={"code": "insufficient_coins", "required": CALL_COST, "have": int(user.get("coins") or 0),
                                                     "message": "Insufficient coins. Please recharge to continue video calling."})
    if await _busy(user["user_id"]) or await _busy(callee["user_id"]):
        raise HTTPException(status_code=409, detail={"code": "busy", "message": "User is busy on another call"})
    call = {
        "call_id": f"call_{uuid.uuid4().hex[:12]}",
        "chat_id": chat_id(user["user_id"], callee["user_id"]),
        "caller_id": user["user_id"], "callee_id": callee["user_id"],
        "caller_name": user.get("name"), "callee_name": callee.get("name"),
        "status": "ringing", "created_at": iso(now_utc()),
        "coins_spent": 0, "minutes_billed": 0, "duration_s": 0,
        "caller_video": not _privacy(user)["hide_video"],
    }
    await db.calls.insert_one(dict(call))
    await ws_manager.send_to(callee["user_id"], {"type": "call_incoming", "data": {
        "call_id": call["call_id"], "from": _brief(user), "caller_video": call["caller_video"]}})
    asyncio.create_task(_ring_timeout(call["call_id"]))
    return {"call": call, "callee": _brief(callee), "iceServers": await _get_ice_servers(), "cost_per_minute": CALL_COST}


async def _own_call(call_id: str, user_id: str) -> dict:
    call = await db.calls.find_one({"call_id": call_id}, {"_id": 0})
    if not call or user_id not in (call["caller_id"], call["callee_id"]):
        raise HTTPException(status_code=404, detail="Call not found")
    return call


@api.post("/calls/{call_id}/accept")
async def accept_call(call_id: str, user: dict = Depends(get_current_user)):
    call = await _own_call(call_id, user["user_id"])
    if call["callee_id"] != user["user_id"]:
        raise HTTPException(status_code=403, detail="Only the person being called can accept")
    res = await db.calls.update_one({"call_id": call_id, "status": "ringing"},
                                    {"$set": {"status": "active", "accepted_at": iso(now_utc()), "callee_video": not _privacy(user)["hide_video"]}})
    if res.modified_count == 0:
        raise HTTPException(status_code=409, detail={"code": "call_over", "message": "This call is no longer available"})
    call = await db.calls.find_one({"call_id": call_id}, {"_id": 0})
    # First minute is billed the moment the call is answered
    if not await _charge_minute(call):
        await _finish(call_id, "ended", "insufficient_coins")
        raise HTTPException(status_code=402, detail={"code": "insufficient_coins", "message": "Call ended: Insufficient coins"})
    _billing_tasks[call_id] = asyncio.create_task(_billing_loop(call_id))
    caller = await db.users.find_one({"user_id": call["caller_id"]}, {"_id": 0})
    await ws_manager.send_to(call["caller_id"], {"type": "call_accepted", "data": {"call_id": call_id, "callee_video": call["callee_video"]}})
    return {"call": {**call, "coins_spent": CALL_COST}, "caller": _brief(caller), "iceServers": await _get_ice_servers()}


@api.post("/calls/{call_id}/decline")
async def decline_call(call_id: str, user: dict = Depends(get_current_user)):
    call = await _own_call(call_id, user["user_id"])
    status = "declined" if call["callee_id"] == user["user_id"] else "cancelled"
    await _finish(call_id, status, status, from_statuses=("ringing",))
    return {"ok": True}


@api.post("/calls/{call_id}/end")
async def end_call(call_id: str, body: EndBody, user: dict = Depends(get_current_user)):
    call = await _own_call(call_id, user["user_id"])
    if call["status"] == "ringing":
        status = "cancelled" if call["caller_id"] == user["user_id"] else "declined"
    else:
        status = "ended"
    reason = body.reason if body.reason in ("hangup", "network", "permission") else "hangup"
    done = await _finish(call_id, status, reason)
    return {"ok": True, "call": done or call}


@api.get("/calls/active")
async def active_call(user: dict = Depends(get_current_user)):
    call = await db.calls.find_one({"status": {"$in": ["ringing", "active"]}, "$or": [{"caller_id": user["user_id"]}, {"callee_id": user["user_id"]}]}, {"_id": 0})
    return {"call": call}


async def relay_signal(user_id: str, data: dict):
    """WS 'call_signal' relay: only between the two participants of a live call."""
    call = await db.calls.find_one({"call_id": data.get("call_id"), "status": {"$in": ["ringing", "active"]}}, {"_id": 0})
    if not call or user_id not in (call["caller_id"], call["callee_id"]):
        return
    other = call["callee_id"] if user_id == call["caller_id"] else call["caller_id"]
    await ws_manager.send_to(other, {"type": "call_signal", "data": {"call_id": call["call_id"], "from": user_id, "signal": data.get("signal")}})


async def active_call_id_between(a: str, b: str) -> Optional[str]:
    call = await db.calls.find_one({"chat_id": chat_id(a, b), "status": "active"}, {"_id": 0, "call_id": 1})
    return call["call_id"] if call else None


async def close_stale_calls():
    """After a restart the billing loops are gone — close anything still marked live."""
    await db.calls.update_many({"status": {"$in": ["ringing", "active"]}}, {"$set": {"status": "ended", "end_reason": "server_restart", "ended_at": iso(now_utc())}})


# ───────────── Admin call logs ─────────────
@api.get("/admin/calls")
async def admin_calls(limit: int = 100, _: dict = Depends(require_admin)):
    calls = await db.calls.find({}, {"_id": 0}).sort("created_at", -1).to_list(min(limit, 500))
    total = await db.calls.aggregate([{"$group": {"_id": None, "coins": {"$sum": "$coins_spent"}, "seconds": {"$sum": "$duration_s"}, "n": {"$sum": 1}}}]).to_list(1)
    return {"calls": calls, "totals": (total[0] if total else {"coins": 0, "seconds": 0, "n": 0}) | {"_id": None}}


@api.get("/admin/calls/{call_id}")
async def admin_call_detail(call_id: str, _: dict = Depends(require_admin)):
    call = await db.calls.find_one({"call_id": call_id}, {"_id": 0})
    if not call:
        raise HTTPException(status_code=404, detail="Call not found")
    msgs = await db.messages.find({"call_id": call_id}, {"_id": 0, "message_id": 1, "from_user": 1, "kind": 1, "text": 1, "media_url": 1, "created_at": 1}).sort("created_at", 1).to_list(1000)
    return {"call": call, "messages": msgs}
