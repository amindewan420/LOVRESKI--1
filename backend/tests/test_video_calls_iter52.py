# Video calls (iter52): lifecycle, billing, privacy, busy, admin logs. Run serially: pytest -n 0
import asyncio
import json
import os
import threading
import time

import pytest
import requests
import websockets
from pymongo import MongoClient

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL").rstrip("/")
WS_URL = BASE_URL.replace("https://", "wss://").replace("http://", "ws://") + "/api/ws?token="


def _env(key):
    for line in open("/app/backend/.env"):
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip().strip('"')


mdb = MongoClient(_env("MONGO_URL"))[_env("DB_NAME")]


def login(email, pw="password123"):
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    d = r.json()
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {d['token']}"
    me = s.get(f"{BASE_URL}/api/auth/me").json()
    uid = me.get("user_id") or me.get("user", {}).get("user_id")
    return s, uid, d["token"]


class WSClient:
    """Keeps a WS open in a background thread, records events."""

    def __init__(self, token):
        self.token, self.events, self._stop = token, [], False
        self.t = threading.Thread(target=lambda: asyncio.run(self._run()), daemon=True)
        self.t.start()
        time.sleep(2)

    async def _run(self):
        async with websockets.connect(WS_URL + self.token) as ws:
            while not self._stop:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=10)
                    self.events.append(json.loads(msg))
                except asyncio.TimeoutError:
                    await ws.send(json.dumps({"type": "ping"}))

    def of(self, t):
        return [e for e in self.events if e.get("type") == t]

    def close(self):
        self._stop = True
        self.t.join(timeout=15)


@pytest.fixture(scope="module")
def users():
    a, aid, atok = login("match_a@lovreski.ru")
    b, bid, btok = login("match_b@lovreski.ru")
    t, tid, ttok = login("testuser1@lovreski.ru")
    orig = {u["user_id"]: (u.get("coins"), u.get("call_privacy")) for u in mdb.users.find({"user_id": {"$in": [aid, bid, tid]}})}
    # close any leftover live calls of these users
    for c in mdb.calls.find({"status": {"$in": ["ringing", "active"]}, "$or": [{"caller_id": {"$in": [aid, bid, tid]}}, {"callee_id": {"$in": [aid, bid, tid]}}]}):
        a.post(f"{BASE_URL}/api/calls/{c['call_id']}/end", json={}) if aid in (c["caller_id"], c["callee_id"]) else None
    yield dict(a=a, aid=aid, atok=atok, b=b, bid=bid, btok=btok, t=t, tid=tid, ttok=ttok)
    for uid, (coins, priv) in orig.items():
        upd = {"$set": {"coins": coins}}
        if priv is None:
            upd["$unset"] = {"call_privacy": ""}
        else:
            upd["$set"]["call_privacy"] = priv
        mdb.users.update_one({"user_id": uid}, upd)


def coins(uid):
    return mdb.users.find_one({"user_id": uid})["coins"]


def call_doc(cid):
    return mdb.calls.find_one({"call_id": cid}, {"_id": 0})


def start(s, callee):
    return s.post(f"{BASE_URL}/api/calls/start", json={"callee_id": callee})


class TestLifecycle:
    def test_start_ringing_no_charge_and_busy(self, users):
        c0 = coins(users["aid"])
        r = start(users["a"], users["bid"])
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["call"]["status"] == "ringing" and d["iceServers"] and d["cost_per_minute"] == 2
        assert coins(users["aid"]) == c0
        r2 = start(users["a"], users["bid"])
        assert r2.status_code == 409 and r2.json()["detail"]["code"] == "busy"
        # caller cancels
        e = users["a"].post(f"{BASE_URL}/api/calls/{d['call']['call_id']}/end", json={})
        assert e.status_code == 200
        doc = call_doc(d["call"]["call_id"])
        assert doc["status"] == "cancelled" and doc["coins_spent"] == 0
        assert coins(users["aid"]) == c0

    def test_decline(self, users):
        cid = start(users["a"], users["bid"]).json()["call"]["call_id"]
        r = users["b"].post(f"{BASE_URL}/api/calls/{cid}/decline")
        assert r.status_code == 200
        assert call_doc(cid)["status"] == "declined" and call_doc(cid)["coins_spent"] == 0

    def test_insufficient_coins_402(self, users):
        c0 = coins(users["aid"])
        mdb.users.update_one({"user_id": users["aid"]}, {"$set": {"coins": 1}})
        try:
            r = start(users["a"], users["bid"])
            assert r.status_code == 402
            det = r.json()["detail"]
            assert det["code"] == "insufficient_coins"
            assert det["message"] == "Insufficient coins. Please recharge to continue video calling."
        finally:
            mdb.users.update_one({"user_id": users["aid"]}, {"$set": {"coins": c0}})

    def test_accept_billing_chat_admin_and_second_minute(self, users):
        wa, wb = WSClient(users["atok"]), WSClient(users["btok"])
        try:
            c0 = coins(users["aid"])
            cid = start(users["a"], users["bid"]).json()["call"]["call_id"]
            time.sleep(1)
            assert any(e["data"]["call_id"] == cid for e in wb.of("call_incoming"))
            r = users["b"].post(f"{BASE_URL}/api/calls/{cid}/accept")
            assert r.status_code == 200, r.text
            assert r.json()["call"]["status"] == "active"
            assert coins(users["aid"]) == c0 - 2
            # double-accept must not double charge
            r2 = users["b"].post(f"{BASE_URL}/api/calls/{cid}/accept")
            assert r2.status_code == 409
            assert coins(users["aid"]) == c0 - 2
            time.sleep(1)
            assert len([e for e in wa.of("call_billed") if e["data"]["call_id"] == cid]) == 1
            assert any(e["data"]["call_id"] == cid for e in wa.of("call_accepted"))
            # signal relay a -> b
            # in-call chat message tagged with call_id
            m = users["a"].post(f"{BASE_URL}/api/chats/{users['bid']}/send", json={"text": "TEST_in_call msg", "kind": "text"})
            assert m.status_code == 200, m.text
            msg = mdb.messages.find_one({"chat_id": call_doc(cid)["chat_id"], "text": "TEST_in_call msg"}, sort=[("created_at", -1)])
            assert msg and msg.get("call_id") == cid
            c_after_msg = coins(users["aid"])
            # second minute
            time.sleep(68)
            doc = call_doc(cid)
            assert doc["status"] == "active", doc
            assert doc["minutes_billed"] == 2 and doc["coins_spent"] == 4
            assert coins(users["aid"]) == c_after_msg - 2
            e = users["a"].post(f"{BASE_URL}/api/calls/{cid}/end", json={"reason": "hangup"})
            assert e.status_code == 200
            doc = call_doc(cid)
            assert doc["status"] == "ended" and doc["duration_s"] >= 65
            time.sleep(1)
            assert any(ev["data"]["call_id"] == cid for ev in wb.of("call_ended"))
            # admin
            ar = requests.post(f"{BASE_URL}/api/admin/login", json={"email": _env("ADMIN_EMAIL"), "password": _env("ADMIN_PASSWORD")})
            assert ar.status_code == 200, ar.text
            h = {"Authorization": f"Bearer {ar.json()['token']}"}
            lst = requests.get(f"{BASE_URL}/api/admin/calls", headers=h)
            assert lst.status_code == 200
            row = next(c for c in lst.json()["calls"] if c["call_id"] == cid)
            assert row["coins_spent"] == 4 and row["duration_s"] >= 65
            det = requests.get(f"{BASE_URL}/api/admin/calls/{cid}", headers=h)
            assert det.status_code == 200
            assert any(x["text"] == "TEST_in_call msg" for x in det.json()["messages"])
            assert requests.get(f"{BASE_URL}/api/admin/calls", headers={"Authorization": f"Bearer {users['atok']}"}).status_code in (401, 403)
            mdb.messages.delete_one({"message_id": msg["message_id"]})
        finally:
            wa.close(); wb.close()
            users["a"].post(f"{BASE_URL}/api/calls/{cid}/end", json={})
            mdb.users.update_one({"user_id": users["aid"]}, {"$set": {"coins": c0}})

    def test_mid_call_insufficient(self, users):
        c0 = coins(users["aid"])
        wa, wb = WSClient(users["atok"]), WSClient(users["btok"])
        try:
            mdb.users.update_one({"user_id": users["aid"]}, {"$set": {"coins": 2}})
            cid = start(users["a"], users["bid"]).json()["call"]["call_id"]
            assert users["b"].post(f"{BASE_URL}/api/calls/{cid}/accept").status_code == 200
            assert coins(users["aid"]) == 0
            time.sleep(68)
            doc = call_doc(cid)
            assert doc["status"] == "ended" and doc["end_reason"] == "insufficient_coins", doc
            assert doc["coins_spent"] == 2
            ev = [e for e in wa.of("call_ended") if e["data"]["call_id"] == cid]
            assert ev and ev[0]["data"]["reason"] == "insufficient_coins"
        finally:
            wa.close(); wb.close()
            mdb.users.update_one({"user_id": users["aid"]}, {"$set": {"coins": c0}})

    def test_network_end_when_nobody_connected(self, users):
        cid = start(users["a"], users["bid"]).json()["call"]["call_id"]
        assert users["b"].post(f"{BASE_URL}/api/calls/{cid}/accept").status_code == 200
        time.sleep(42)
        doc = call_doc(cid)
        assert doc["status"] == "ended" and doc["end_reason"] == "network", doc

    def test_ring_timeout_missed(self, users):
        cid = start(users["a"], users["bid"]).json()["call"]["call_id"]
        time.sleep(48)
        doc = call_doc(cid)
        assert doc["status"] == "missed" and doc["coins_spent"] == 0


class TestPrivacy:
    def test_privacy_rules(self, users):
        a, b, t = users["a"], users["b"], users["t"]
        aid, bid, tid = users["aid"], users["bid"], users["tid"]

        def try_call(s):
            r = start(s, bid)
            if r.status_code == 200:
                s.post(f"{BASE_URL}/api/calls/{r.json()['call']['call_id']}/end", json={})
            return r

        assert b.get(f"{BASE_URL}/api/calls/privacy").json()["who"] in ("matches", "everyone", "one", "nobody")
        # default matches: a allowed; t blocked unless matched/liked
        b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "matches"})
        assert try_call(a).status_code == 200
        matched = mdb.matches.find_one({"users": {"$all": sorted([bid, tid])}}) or mdb.likes.find_one({"from_user": bid, "to_user": tid})
        rt = try_call(t)
        if not matched:
            assert rt.status_code == 403 and rt.json()["detail"]["code"] == "call_not_allowed"
        # nobody
        assert b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "nobody"}).json()["who"] == "nobody"
        r = try_call(a)
        assert r.status_code == 403 and r.json()["detail"]["code"] == "call_not_allowed"
        assert r.json()["detail"]["message"] == "User not available for video call"
        # one without person
        mdb.users.update_one({"user_id": bid}, {"$set": {"call_privacy.allowed_user_id": None}})
        assert b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "one"}).status_code == 400
        # one = a
        p = b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "one", "allowed_user_id": aid})
        assert p.status_code == 200 and p.json()["allowed_user"]["user_id"] == aid
        assert try_call(a).status_code == 200
        assert try_call(t).status_code == 403
        # everyone
        b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "everyone"})
        assert try_call(t).status_code == 200
        # hide video flag reflected in call doc
        a.patch(f"{BASE_URL}/api/calls/privacy", json={"hide_video": True})
        r = start(a, bid)
        assert r.status_code == 200 and r.json()["call"]["caller_video"] is False
        a.post(f"{BASE_URL}/api/calls/{r.json()['call']['call_id']}/end", json={})
        a.patch(f"{BASE_URL}/api/calls/privacy", json={"hide_video": False})
        b.patch(f"{BASE_URL}/api/calls/privacy", json={"who": "matches", "allowed_user_id": None})
        assert b.get(f"{BASE_URL}/api/calls/privacy").json()["who"] == "matches"

    def test_self_call_and_unknown(self, users):
        assert start(users["a"], users["aid"]).status_code == 400
        assert start(users["a"], "nope_xyz").status_code == 404
        assert users["a"].post(f"{BASE_URL}/api/calls/call_nope/accept").status_code == 404
