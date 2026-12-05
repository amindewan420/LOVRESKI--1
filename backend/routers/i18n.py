"""Translation & app-wide i18n routes."""
from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field
from translation import translate_texts, lang_label

from i18n_base_en import I18N_BASE_EN  # primary language

from typing import List, Literal
import asyncio, hashlib, json as _json
import os
from server import (
    api, db, logger, now_utc, iso,
    get_current_user, TranslateBody,
    I18N_BASE_RU, I18N_VERSION,
)

@api.post("/translate")
async def translate(body: TranslateBody, user: dict = Depends(get_current_user)):
    """Single text → same shared engine as chat batches & legal docs (cached, fail-open)."""
    tr = await translate_texts(db, [body.text], body.target)
    return {"translated": tr.get(body.text, body.text), "target": body.target}


class ContentBatchBody(BaseModel):
    target: str = Field(min_length=2, max_length=10)
    texts: List[str] = Field(max_length=300)
    mode: Literal["text", "name"] = "text"


@api.post("/translate/batch")
async def translate_batch(body: ContentBatchBody, user: dict = Depends(get_current_user)):
    """Translate many chat texts in one consistent pass. Returns {translations: {original: translated}}."""
    texts = [t[:4000] for t in body.texts if isinstance(t, str)]
    return {"target": body.target, "translations": await translate_texts(db, texts, body.target, body.mode)}

class I18nBatchBody(BaseModel):
    lang: str
    strings: list[str]

@api.post("/i18n/translate-batch")
async def i18n_translate_batch(body: I18nBatchBody):
    """Translate a batch of Russian UI strings to `lang`.
    Persists each entry in `db.i18n_dynamic` keyed by (lang, sha16(text))."""
    lang = body.lang.lower().strip()
    # Dedupe + strip empties + cap payload
    raw_strings = [s for s in dict.fromkeys(body.strings or []) if s and s.strip()]
    if not raw_strings:
        return {"translations": {}}
    if lang.startswith("en"):
        return {"translations": {s: s for s in raw_strings}}
    # Cap to prevent abuse
    if len(raw_strings) > 200:
        raw_strings = raw_strings[:200]

    def key_of(s: str) -> str:
        return hashlib.sha256(s.encode("utf-8")).hexdigest()[:20]

    # Look up cache
    keys = [key_of(s) for s in raw_strings]
    docs = await db.i18n_dynamic.find({"lang": lang, "key": {"$in": keys}}, {"_id": 0, "key": 1, "value": 1}).to_list(len(keys) + 10)
    cache_map = {d["key"]: d["value"] for d in docs}
    result: dict[str, str] = {}
    missing: list[str] = []
    for s in raw_strings:
        k = key_of(s)
        if k in cache_map:
            result[s] = cache_map[k]
        else:
            missing.append(s)

    if missing:
        try:
            from emergentintegrations.llm.chat import LlmChat, UserMessage  # type: ignore
            payload = _json.dumps(missing, ensure_ascii=False)
            chat = LlmChat(
                api_key=os.environ['EMERGENT_LLM_KEY'],
                session_id=f"i18n_batch_{lang}_{hashlib.sha256(payload.encode()).hexdigest()[:10]}",
                system_message=(
                    "You are a professional UI translator for a dating app. You will receive a JSON array of UI strings (mostly English, sometimes Russian). "
                    f"Translate every element into {lang_label(lang)}. If an element is already in that language or is a proper name, return it unchanged. "
                    "Return ONLY a JSON array of the same length in the same order. "
                    "Preserve emojis, punctuation, numbers, and any {placeholders}. "
                    "Never wrap the response in markdown or code fences."
                ),
            ).with_model("openai", "gpt-4.1-mini")
            raw = await asyncio.wait_for(chat.send_message(UserMessage(text=payload)), timeout=30.0)
            txt = str(raw).strip()
            if txt.startswith("```"):
                txt = txt.strip("`")
                if txt.lower().startswith("json"):
                    txt = txt[4:].lstrip()
            translated = _json.loads(txt)
            if not isinstance(translated, list) or len(translated) != len(missing):
                raise ValueError("bad shape")
            # Persist and merge
            ops = []
            for src, dst in zip(missing, translated):
                if not isinstance(dst, str) or not dst.strip():
                    continue
                result[src] = dst
                ops.append({"lang": lang, "key": key_of(src), "src": src, "value": dst, "updated_at": iso(now_utc())})
            if ops:
                # bulk upsert
                await asyncio.gather(*[
                    db.i18n_dynamic.update_one(
                        {"lang": lang, "key": op["key"]},
                        {"$set": op},
                        upsert=True,
                    ) for op in ops
                ])
        except Exception as e:
            logger.warning(f"batch translate failed for {lang}: {e}")
            # Fail-open: return russian for missing
            for s in missing:
                result.setdefault(s, s)
    return {"translations": result}
@api.get("/i18n/base")
async def i18n_base():
    """Return the canonical English dictionary (primary language)."""
    return {"lang": "en", "strings": I18N_BASE_EN, "version": I18N_VERSION}

@api.get("/i18n/{lang}")
async def i18n_lang(lang: str):
    """English is the primary dictionary; Russian is hand-written; other languages are translated from English and cached."""
    lang = lang.lower().strip()
    if lang.startswith("en"):
        return {"lang": "en", "strings": I18N_BASE_EN, "cached": True, "version": I18N_VERSION}
    if lang == "ru":
        return {"lang": "ru", "strings": {**I18N_BASE_EN, **I18N_BASE_RU}, "cached": True, "version": I18N_VERSION}
    cached = await db.i18n_cache.find_one({"lang": lang}, {"_id": 0})
    if cached and cached.get('version') == I18N_VERSION:
        return {"lang": lang, "strings": cached['strings'], "cached": True, "version": I18N_VERSION}
    try:
        values = list(dict.fromkeys(I18N_BASE_EN.values()))
        tr = await translate_texts(db, values, lang)
        translated = {k: tr.get(v, v) for k, v in I18N_BASE_EN.items()}
        unchanged = sum(1 for v in values if tr.get(v, v) == v)
        if unchanged > len(values) * 0.3:
            raise RuntimeError(f"{unchanged}/{len(values)} strings untranslated")
        await db.i18n_cache.update_one(
            {"lang": lang},
            {"$set": {"lang": lang, "strings": translated, "version": I18N_VERSION, "updated_at": iso(now_utc())}},
            upsert=True,
        )
        return {"lang": lang, "strings": translated, "cached": False, "version": I18N_VERSION}
    except Exception as e:
        logger.exception("i18n translate failed")
        # Fail-open: return English so the UI stays legible
        return {"lang": "en", "strings": I18N_BASE_EN, "cached": False, "error": str(e), "version": I18N_VERSION}
