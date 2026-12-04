"""Demo profile seed route — /demo/seed"""
import uuid
from datetime import timedelta
from fastapi import Depends, HTTPException
from server import (
    api, db, logger, now_utc, iso,
    hash_pw, get_current_user, verify_admin,
)

@api.post("/demo/seed")
async def seed_demo(user: dict = Depends(verify_admin)):
    existing = await db.users.count_documents({"is_demo": True})
    if existing >= 15:
        return {"ok": True, "already": existing}
    demo_photos_f = [
        "https://images.unsplash.com/photo-1489278353717-f64c6ee8a4d2?w=600",
        "https://images.unsplash.com/photo-1662850886700-4ec19bd30d11?w=600",
        "https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=600",
        "https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=600",
        "https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?w=600",
        "https://images.unsplash.com/photo-1517841905240-472988babdf9?w=600",
        "https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=600",
        "https://images.unsplash.com/photo-1531123897727-8f129e1688ce?w=600",
    ]
    demo_photos_m = [
        "https://images.unsplash.com/photo-1623366302587-b38b1ddaefd9?w=600",
        "https://images.unsplash.com/photo-1568602471122-7832951cc4c5?w=600",
        "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=600",
        "https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=600",
        "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=600",
        "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=600",
        "https://images.unsplash.com/photo-1552058544-f2b08422138a?w=600",
        "https://images.unsplash.com/photo-1522075469751-3a6694fb2f61?w=600",
    ]
    female_names = ["Anna", "Maria", "Elena", "Olga", "Natalia", "Irina", "Ekaterina", "Julia"]
    male_names = ["Alexey", "Dmitry", "Ivan", "Maxim", "Sergey", "Artem", "Nikita", "Roman"]
    cities = [
        ("Simferopol", 44.9521, 34.1024),
        ("Saint Petersburg", 59.9343, 30.3351),
        ("Kazan", 55.7887, 49.1221),
        ("Novosibirsk", 55.0084, 82.9357),
        ("Sochi", 43.5855, 39.7231),
        ("Moscow", 55.7558, 37.6173),
    ]
    interests_pool = ["Travel", "Coffee and Tea", "Yoga", "Fitness", "Photography", "Music",
                       "Painting", "Cooking", "Books", "Watch romantic movies", "Dancing", "Swimming",
                       "Meditation", "Language Learning", "IT and Tech", "Psychology", "Fashion and Beauty", "Design"]
    goals = ["long_term", "chat", "friendship", "experience"]
    import random
    for i in range(16):
        is_female = i < 8
        name = (female_names if is_female else male_names)[i % 8]
        photo = (demo_photos_f if is_female else demo_photos_m)[i % 8]
        city = random.choice(cities)
        age = random.randint(21, 38)
        year = now_utc().year - age
        uid = f"demo_{uuid.uuid4().hex[:10]}"
        doc = {
            "user_id": uid,
            "email": f"demo{i}@lovreski.ru",
            "name": name,
            "gender": "female" if is_female else "male",
            "dob": f"{year}-06-15",
            "photos": [photo],
            "about": random.choice([
                "I love travelling and good books. Looking for someone interesting to talk to.",
                "Creative soul who adores morning coffee and evening walks.",
                "Active lifestyle, sports, music. Open to meeting new people.",
                "Down-to-earth person with a kind heart. I value sincerity.",
            ]),
            "job": random.choice(["Designer", "Developer", "Marketer", "Doctor", "Photographer", "Teacher"]),
            "education": random.choice(["University degree", "Moscow State University", "Saint Petersburg State University", "Kazan Federal University"]),
            "language": random.choice(["Russian, English", "Russian", "Russian, Spanish"]),
            "height": random.randint(160, 190),
            "goal": random.choice(goals),
            "relationship": "Single",
            "kids": random.choice(["No kids", "I have kids", "No answer"]),
            "smoking": random.choice(["Don't smoke", "Rarely", "Not to answer"]),
            "alcohol": random.choice(["Don't drink", "Rarely", "Drink"]),
            "interests": random.sample(interests_pool, k=5),
            "city": city[0],
            "lat": city[1] + random.uniform(-0.1, 0.1),
            "lng": city[2] + random.uniform(-0.1, 0.1),
            "coins": random.randint(0, 50),
            "is_premium": random.random() < 0.3,
            "verified": random.random() < 0.5,
            "is_admin": False,
            "is_demo": True,
            "popularity": random.choice(["low", "medium", "high"]),
            "show_me": "male" if is_female else "female",
            "age_min": 18, "age_max": 60, "distance_mode": "unlimited",
            "created_at": iso(now_utc()),
            "last_active": iso(now_utc() - timedelta(minutes=random.randint(0, 4000))),
        }
        await db.users.insert_one(doc)
    return {"ok": True, "seeded": 16}


# One-time, idempotent: convert demo profiles seeded with Russian text to English.
_DEMO_EN = {
    "Анна": "Anna", "Мария": "Maria", "Елена": "Elena", "Ольга": "Olga", "Наталья": "Natalia", "Ирина": "Irina",
    "Екатерина": "Ekaterina", "Юлия": "Julia", "Алексей": "Alexey", "Дмитрий": "Dmitry", "Иван": "Ivan",
    "Максим": "Maxim", "Сергей": "Sergey", "Артём": "Artem", "Никита": "Nikita", "Роман": "Roman",
    "Симферополь": "Simferopol", "Санкт-Петербург": "Saint Petersburg", "Казань": "Kazan",
    "Новосибирск": "Novosibirsk", "Сочи": "Sochi", "Москва": "Moscow",
    "Путешествия": "Travel", "Кофе": "Coffee and Tea", "Йога": "Yoga", "Фитнес": "Fitness",
    "Фотография": "Photography", "Музыка": "Music", "Живопись": "Painting", "Кулинария": "Cooking",
    "Книги": "Books", "Кино": "Watch romantic movies", "Танцы": "Dancing", "Плавание": "Swimming",
    "Медитация": "Meditation", "Языки": "Language Learning", "IT": "IT and Tech", "Психология": "Psychology",
    "Мода": "Fashion and Beauty", "Дизайн": "Design",
    "Долгосрочные отношения": "long_term", "Общение и новые знакомства": "chat", "Дружба": "friendship", "Новый опыт": "experience",
    "Люблю путешествия и хорошие книги. Ищу интересного собеседника.": "I love travelling and good books. Looking for someone interesting to talk to.",
    "Творческая натура, обожаю кофе по утрам и вечерние прогулки.": "Creative soul who adores morning coffee and evening walks.",
    "Активный образ жизни, спорт, музыка. Открыт(а) для новых знакомств.": "Active lifestyle, sports, music. Open to meeting new people.",
    "Простая девушка/парень с добрым сердцем. Ценю искренность.": "Down-to-earth person with a kind heart. I value sincerity.",
    "Дизайнер": "Designer", "Разработчик": "Developer", "Маркетолог": "Marketer", "Врач": "Doctor",
    "Фотограф": "Photographer", "Учитель": "Teacher", "Высшее": "University degree", "МГУ": "Moscow State University",
    "СПбГУ": "Saint Petersburg State University", "КФУ": "Kazan Federal University",
    "Русский, English": "Russian, English", "Русский": "Russian", "Русский, Español": "Russian, Spanish",
}


async def migrate_demo_to_english():
    fields = ("name", "city", "goal", "about", "job", "education", "language")
    async for u in db.users.find({"user_id": {"$regex": "^demo_"}}, {"_id": 0, "user_id": 1, "interests": 1, **{f: 1 for f in fields}}):
        upd = {f: _DEMO_EN[u[f]] for f in fields if isinstance(u.get(f), str) and u[f] in _DEMO_EN}
        if any(i in _DEMO_EN for i in (u.get("interests") or [])):
            upd["interests"] = list(dict.fromkeys(_DEMO_EN.get(i, i) for i in u["interests"]))
        if upd:
            await db.users.update_one({"user_id": u["user_id"]}, {"$set": upd})
