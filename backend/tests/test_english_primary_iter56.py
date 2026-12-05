# English-primary i18n conversion tests (iteration 56)
import os, re, uuid, pytest, requests

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL").rstrip("/")
CYR = re.compile(r"[\u0400-\u04FF]")


def _login(email, pw="password123"):
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": pw}, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()["token"]


# i18n endpoints
class TestI18n:
    def test_en(self):
        d = requests.get(f"{BASE_URL}/api/i18n/en", timeout=30).json()
        assert d["lang"] == "en"
        assert len(d["strings"]) == 387
        bad = {k: v for k, v in d["strings"].items() if CYR.search(v) and k != "premium.recipient_name"}
        assert not bad, bad

    def test_base(self):
        d = requests.get(f"{BASE_URL}/api/i18n/base", timeout=30).json()
        assert d["lang"] == "en" and len(d["strings"]) == 387

    def test_ru(self):
        d = requests.get(f"{BASE_URL}/api/i18n/ru", timeout=30).json()
        assert d["lang"] == "ru"
        assert CYR.search(d["strings"].get("nav.home", "")), d["strings"].get("nav.home")
        en_only = [k for k, v in d["strings"].items() if not CYR.search(v) and re.search(r"[A-Za-z]{4,}", v)]
        print("RU keys falling back to English:", len(en_only), en_only[:30])

    def test_de(self):
        d = requests.get(f"{BASE_URL}/api/i18n/de", timeout=120).json()
        print("de lang", d["lang"], d.get("error"), d["strings"].get("nav.home"))
        assert d["lang"] == "de"
        assert d["strings"]["nav.home"] != "Home" or d["strings"].get("nav.chats") != "Chats"
        assert not [k for k, v in d["strings"].items() if CYR.search(v) and k != "premium.recipient_name"]

    def test_en_variants(self):
        d = requests.get(f"{BASE_URL}/api/i18n/en-US", timeout=30).json()
        assert d["lang"] == "en"


# Auth validation messages
class TestAuthMessages:
    def test_wrong_password(self):
        r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": "testuser1@lovreski.ru", "password": "wrongpass1"})
        assert r.status_code in (400, 401)
        assert not CYR.search(r.text), r.text

    def test_bad_email_register(self):
        r = requests.post(f"{BASE_URL}/api/auth/register", json={"email": "bad", "password": "password123", "name": "TEST_x"})
        assert r.status_code in (400, 422)
        assert not CYR.search(r.text), r.text

    def test_short_password_register(self):
        r = requests.post(f"{BASE_URL}/api/auth/register", json={"email": f"test_{uuid.uuid4().hex[:6]}@example.com", "password": "12", "name": "TEST_x"})
        assert r.status_code in (400, 422)
        assert not CYR.search(r.text), r.text


# Demo profiles english
class TestDemoEnglish:
    def test_discover_demo_english(self):
        tok = _login("testuser1@lovreski.ru")
        h = {"Authorization": f"Bearer {tok}"}
        r = requests.get(f"{BASE_URL}/api/discover/feed", headers=h, timeout=30)
        assert r.status_code == 200, r.text
        data = r.json()
        items = data if isinstance(data, list) else (data.get("profiles") or data.get("users") or data.get("items") or [])
        demo = [p for p in items if str(p.get("user_id", p.get("id", ""))).startswith("demo_")]
        print("discover count", len(items), "demo", len(demo))
        offenders = []
        for p in demo:
            for f in ("name", "city", "bio", "job", "goal", "relationship"):
                v = p.get(f)
                if isinstance(v, str) and CYR.search(v):
                    offenders.append((p.get("id"), f, v))
            for i in p.get("interests") or []:
                if CYR.search(str(i)):
                    offenders.append((p.get("id"), "interest", i))
        assert not offenders, offenders[:20]
