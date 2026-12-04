# Iter55: verify backend error messages are English (no Cyrillic) after RU->EN conversion
import os, re, uuid, pytest, requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
CYR = re.compile(r'[\u0400-\u04FF]')


def login(email, pw="password123"):
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def detail_text(r):
    try:
        d = r.json().get("detail")
    except Exception:
        return r.text
    return str(d)


@pytest.fixture(scope="module")
def h1():
    return login("testuser1@lovreski.ru")


@pytest.fixture(scope="module")
def me(h1):
    return requests.get(f"{BASE_URL}/api/auth/me", headers=h1).json()


# Auth errors
def test_wrong_password_english():
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": "match_b@lovreski.ru", "password": "wrong_pw_x"})
    assert r.status_code in (400, 401)
    t = detail_text(r); print(t)
    assert not CYR.search(t)


def test_register_existing_email_english():
    r = requests.post(f"{BASE_URL}/api/auth/register", json={"email": "testuser1@lovreski.ru", "password": "password123", "name": "TEST_dup", "gender": "male", "dob": "1990-01-01"})
    assert r.status_code in (400, 409)
    t = detail_text(r); print(t)
    assert not CYR.search(t)


# Discover like self
def test_like_self_english(h1, me):
    uid = me.get("user_id") or me.get("user", {}).get("user_id")
    r = requests.post(f"{BASE_URL}/api/like/{uid}", headers=h1)
    print(r.status_code, r.text)
    assert r.status_code == 400
    assert "like yourself" in detail_text(r).lower()


# Profile validation
def test_profile_11_interests_english(h1):
    r = requests.put(f"{BASE_URL}/api/profile", headers=h1, json={"interests": [f"i{i}" for i in range(11)]})
    print(r.status_code, r.text)
    assert r.status_code in (400, 422)
    assert not CYR.search(detail_text(r))


def test_age_filter_min_gt_max_english(h1):
    r = requests.put(f"{BASE_URL}/api/profile", headers=h1, json={"age_min": 40, "age_max": 20})
    print(r.status_code, r.text)
    assert r.status_code in (400, 422)
    assert not CYR.search(detail_text(r))


def test_unauth_english():
    r = requests.get(f"{BASE_URL}/api/auth/me")
    assert r.status_code == 401
    assert not CYR.search(detail_text(r))


def test_admin_bad_login_english():
    r = requests.post(f"{BASE_URL}/api/admin/login", json={"email": "nobody_test@x.ru", "password": "x"})
    print(r.status_code, r.text)
    assert r.status_code in (400, 401, 429)
    assert not CYR.search(detail_text(r))


def test_i18n_en_and_ru():
    en = requests.get(f"{BASE_URL}/api/i18n/en").json()
    ru = requests.get(f"{BASE_URL}/api/i18n/ru").json()
    assert ru["lang"] == "ru" and en["lang"] == "en"
    assert any(CYR.search(str(v)) for v in ru["strings"].values())


# Chat message between match pair
def test_chat_message_between_match_pair():
    ha = login("match_a@lovreski.ru")
    chats = requests.get(f"{BASE_URL}/api/chats", headers=ha)
    assert chats.status_code == 200, chats.text
    data = chats.json()
    lst = data if isinstance(data, list) else data.get("chats") or data.get("items") or []
    assert lst, "no chats for match_a"
    print(lst[0])
    cid = lst[0].get("other_id") or (lst[0].get("other") or lst[0].get("user") or {}).get("user_id")
    txt = f"TEST_iter55 {uuid.uuid4().hex[:6]}"
    r = requests.post(f"{BASE_URL}/api/chats/{cid}/send", headers=ha, json={"text": txt})
    print(r.status_code, r.text[:300])
    assert r.status_code in (200, 201, 402, 403)
    if r.status_code in (402, 403):
        assert not CYR.search(r.text), r.text
