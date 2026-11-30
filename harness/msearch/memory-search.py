#!/usr/bin/env python3
"""
Search agent memories from Redis Stack.

CLI:
  python3 scripts/memory-search.py "query"
"""

from __future__ import annotations

import argparse
import hashlib
from datetime import datetime, timezone
from functools import lru_cache
import json
import os
import re
import struct
import sys
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv
import redis


import msearch_intent
from msearch_scope import EMPTY_PROJECT, NO_STORE, USER_STORE, in_scopes, resolve_store, search_scopes
from msearch_config import (
    CHANNEL_ID,
    CHANNEL_KEY_ID,
    EMBEDDING_MODEL,
    INDEX_NAME,
    KEY_PREFIX,
    MAX_VECTOR_DISTANCE,
    MEMORY_ROOT,
    REDIS_URL,
    RETURN_K,
    STATE_DIR,
    TOP_K,
    describe as describe_config,
    state_path,
)

RECALL_LOG_PATH = state_path("recall-log.jsonl")

META_PENALTY = -2.5   # 기억에 대한 기억(검색 체험·골든셋 기록) — recency 보너스(+2.0)를 상쇄하고도 남게
load_dotenv(STATE_DIR / ".env")  # OPENAI_API_KEY
CONTEXT_MESSAGES = 5
SHORT_QUERY_LENGTH = 10
STRONG_ANCHOR_THRESHOLD = 0.7
RECENT_DAYS_STRONG = 7
RECENT_DAYS_WEAK = 30
MIN_RESULT_RANK_SCORE = 8.0
MIN_PARTIAL_LEXICAL_RANK_SCORE = 10.0
MIN_RESULT_TOKEN_OVERLAP = 0.34
MAX_SEMANTIC_DISTANCE = 0.665
STRONG_SEMANTIC_ABS_DISTANCE = 0.50
MIN_SEMANTIC_DOCUMENT_GAP = 0.025
MAX_LEXICAL_SEMANTIC_DISTANCE = 0.68
SEMANTIC_RESCUE_WINDOW = 5
RESULT_NEAR_TIE_DELTA = 1.5
VERIFY_CUE = "Note: Memory records state why and past decisions, not live code state — verify code claims against the repo before acting."

QUERY_WORD_RE = re.compile(r"\d{1,4}(?:년|월|일)|[A-Za-z0-9][A-Za-z0-9_.+/#:-]*|[가-힣]+")
REDISEARCH_SPECIAL_CHARS = set(r"\,.<>{}[]\"':;!@#$%^&*()-+=~|")

DEICTIC_HINTS = {"그거", "이거", "저거", "아까", "방금", "전에", "그때", "요즘"}
META_HINTS = {"시스템", "검색", "테스트", "인덱스", "BM25", "bm25", "벡터", "vector", "메모리", "memory"}
ANCHOR_STOPWORDS = {
    "기억", "기억나다", "기억나", "기억해", "기억하",
    "관련", "정도", "오늘", "어제", "내일",
    "어떻게", "괜찮아", "혹시", "그냥", "뭐야", "뭔가", "진짜", "뭐였지", "뭐였더라",
    "뭐였는지", "어땠었지", "어땠는지", "언제였더라", "언제였는지", "했었는지", "였더라",
    "감각", "묘사", "상세", "상세하다", "상세하게", "소개", "소개해봐", "느낌", "쾌감", "대화", "계속",
    "컨텍스트", "스크립트", "실행", "판정", "응답", "출력",
    "언니", "오빠", "친구", "선배",
    "그거", "이거", "저거", "아까", "방금", "전에", "그때", "요즘",
    "생각", "생각나", "생각나다", "생각해", "말", "말해", "말해줘", "해줘", "알려", "요약",
    "무슨", "어느", "어떤", "진짜", "때", "거", "것", "알았",
}
BM25_INTENT_STOPWORDS = {
    "기억", "기억나다", "기억나", "기억해", "기억하", "나다",
    "말", "말하", "말해", "말해줘", "해주", "해줘", "관련",
    "생각", "생각나", "생각나다", "알리", "알려", "설명",
    "요약", "찾아", "찾아줘", "궁금",
    "어떻다", "괜찮다", "혹시", "그냥", "뭐", "뭔가", "이다", "하다",
    "뭐였는지", "어땠었지", "어땠는지", "언제였더라", "언제였는지", "했었는지", "였더라",
    "감각", "묘사", "상세", "상세하게", "소개", "소개해봐", "느낌", "쾌감", "대화", "계속",
    "컨텍스트", "스크립트", "실행", "판정", "응답", "출력",
    "무슨", "어느", "어떤", "진짜", "때", "거", "것", "알았",
}
QUERY_PARTICLE_SUFFIXES = (
    "으로부터", "한테서", "에게서", "에서", "으로", "이랑", "에게", "한테",
    "까지", "부터", "처럼", "보다", "라고", "이라", "이나", "하고", "라도",
)
QUERY_SINGLE_PARTICLES = ("가", "은", "는", "을", "를", "에", "도")
QUERY_ENDING_SUFFIXES = (
    "했었는지", "했더라", "했었지", "했다가", "했는지", "했던", "했어", "했고",
    "하면", "하는", "하다", "였더라", "였는지", "이었지", "였지", "였던", "였다",
    "인지", "었던", "았던", "었지", "던",
)


@dataclass(frozen=True)
class Anchor:
    token: str
    score: float
    kind: str


def dedupe_preserve_order(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item in seen:
            continue
        seen.add(item)
        result.append(item)
    return result


def normalize_query_token(token: str) -> str:
    if not re.fullmatch(r"[가-힣]+", token):
        return token.lower()
    for suffix in QUERY_ENDING_SUFFIXES + QUERY_PARTICLE_SUFFIXES:
        if token.endswith(suffix) and len(token) - len(suffix) >= 2:
            return token[:-len(suffix)]
    for suffix in QUERY_SINGLE_PARTICLES:
        if token.endswith(suffix) and len(token) - len(suffix) >= 2:
            return token[:-len(suffix)]
    if token.endswith("이") and len(token) >= 3 and token[-2] != "리":
        return token[:-1]
    if token.endswith("인") and len(token) >= 3:
        return token[:-1]
    if token.endswith("로") and len(token) == 3:
        return token[:-1]
    return token


@lru_cache(maxsize=256)
def tokenize_ko_tokens(text: str) -> list[str]:
    tokens = [normalize_query_token(token) for token in QUERY_WORD_RE.findall(text)]
    return dedupe_preserve_order([token for token in tokens if token])


# Records are English now: English function words in a query match every record and once let
# "Postgres index is not used" score a phrase hit on "is not" in an unrelated file.
ENGLISH_STOPWORDS = frozenset("""
a an the and or but nor so yet if then than that this these those there here
is am are was were be been being do does did doing done have has had having
i me my we our you your he she it its they them their what which who whom whose why how when where
to of in on at by for with without from into onto out over under up down off about after before
again once all any both each few more most other some such no not only own same too very
can could should would will shall may might must just also still even ever never not
as per via vs etc s t don doesn didn isn aren wasn weren won can't don't doesn't isn't
get gets got make makes made use used using one ones every
""".split())


def is_intent_only_token(token: str) -> bool:
    if token in ANCHOR_STOPWORDS or token in BM25_INTENT_STOPWORDS:
        return True
    if token.lower() in ENGLISH_STOPWORDS:
        return True
    return bool(re.fullmatch(r"(?:뭐|어때|어땠|언제|기억|했었|였)(?:는지|었지|더라|나)?", token))


def is_conversational_recall(query: str) -> bool:
    return bool(re.search(r"기억나|뭐였(?:는지|지|더라)|어땠(?:었지|는지)|언제였(?:더라|는지)|했었는지|였더라", query))


def escape_redis_token(token: str) -> str:
    return "".join(f"\\{char}" if char in REDISEARCH_SPECIAL_CHARS else char for char in token)


def escape_tag_value(value: str) -> str:
    return escape_redis_token(value).replace(" ", r"\ ")


def channel_filter() -> str:
    return f"@channel:{{{escape_tag_value(CHANNEL_ID)}}}"


def redis_or_query(tokens: list[str]) -> str:
    escaped = [escape_redis_token(token) for token in tokens if token.strip()]
    if not escaped:
        return "*"
    return "@content_tokenized:(" + "|".join(escaped) + ")"


def redis_and_query(tokens: list[str]) -> str:
    escaped = [escape_redis_token(token) for token in tokens if token.strip()]
    if not escaped:
        return "*"
    return " ".join(f"@content_tokenized:({token})" for token in escaped)


def redis_fuzzy_query(token: str) -> str:
    escaped = escape_redis_token(token)
    return f"@content_tokenized:(%{escaped}%)"


def scoped_text_query(tokens: list[str]) -> str:
    text_query = redis_or_query(tokens)
    if text_query == "*":
        return channel_filter()
    return f"{channel_filter()} {text_query}"


def scoped_vector_query(knn_clause: str) -> str:
    return f"({channel_filter()})=>[{knn_clause}]"


def vector_to_bytes(vector: list[float]) -> bytes:
    return struct.pack(f"{len(vector)}f", *vector)


def extract_anchors(text: str) -> list[Anchor]:
    anchors: list[Anchor] = []
    for token in tokenize_ko_tokens(text):
        if is_intent_only_token(token):
            continue
        if re.fullmatch(r"[가-힣]+", token):
            if len(token) < 2:
                continue
            score = 0.8 if len(token) >= 4 else 0.7
            kind = "surface"
        else:
            if len(token) < 2:
                continue
            score = 0.8 if len(token) >= 3 else 0.55
            kind = "latin"
        anchors.append(Anchor(token=token, score=score, kind=kind))
    return anchors


def anchor_tokens(anchors: list[Anchor]) -> list[str]:
    return [anchor.token for anchor in anchors]


def anchor_strength(anchors: list[Anchor]) -> float:
    return max((anchor.score for anchor in anchors), default=0.0)


def has_deictic_hint(prompt: str) -> bool:
    return any(hint in prompt for hint in DEICTIC_HINTS)


def has_meta_hint(prompt: str) -> bool:
    return any(hint in prompt for hint in META_HINTS)


def should_use_context(prompt: str, anchors: list[Anchor]) -> bool:
    if has_meta_hint(prompt):
        return False
    if has_deictic_hint(prompt):
        return True
    if anchor_strength(anchors) >= STRONG_ANCHOR_THRESHOLD:
        return False
    if not anchors and len(prompt.strip()) <= SHORT_QUERY_LENGTH:
        return True
    return False


def read_recent_user_messages(transcript_path: str) -> list[str]:
    if not transcript_path or not Path(transcript_path).exists():
        return []

    messages: list[str] = []
    with open(transcript_path, "r", encoding="utf-8") as handle:
        for line in handle:
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                continue
            if data.get("type") != "user":
                continue
            content = data.get("message", {}).get("content", "")
            if isinstance(content, list):
                content = " ".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
            if isinstance(content, str) and len(content.strip()) > 2:
                messages.append(content.strip())
    return messages


def get_recent_context(transcript_path: str, current_prompt: str, anchors: list[Anchor]) -> str:
    if not should_use_context(current_prompt, anchors):
        return current_prompt

    try:
        messages = read_recent_user_messages(transcript_path)
    except OSError:
        return current_prompt

    recent = messages[-(CONTEXT_MESSAGES + 1):-1] if len(messages) > 1 else []
    if not recent:
        return current_prompt

    tokens = anchor_tokens(anchors)
    if has_deictic_hint(current_prompt):
        filtered = recent[-2:]
    elif tokens:
        filtered = [message for message in recent if any(token in message for token in tokens)] or recent[-2:]
    else:
        filtered = recent[-2:]

    parts = [f"[이전] {message[:200]}" for message in filtered]
    parts.append(f"[현재] {current_prompt}")
    return "\n".join(parts)


def bm25_tokens(text: str, anchors: list[Anchor]) -> list[str]:
    tokens = tokenize_ko_tokens(text)
    anchor_list = anchor_tokens(anchors)
    # 의도어("뭐였지" 등)는 앵커 강도와 무관하게 상시 제거 — 약한 앵커(3글자 고유명사 등)
    # 쿼리에서 의도어가 BM25를 흐려 장기기억 후보가 묻히는 문제 방지.
    tokens = [token for token in tokens if not is_intent_only_token(token)]
    if anchor_strength(anchors) >= STRONG_ANCHOR_THRESHOLD:
        tokens = [token for token in tokens if len(token) > 1 or token in anchor_list]
    date_tokens = [
        day
        for _month, day in re.findall(r"(\d{1,2})월\s*(\d{1,2})일", text)
        if len(day) > 1
    ]
    return dedupe_preserve_order(tokens + anchor_list + date_tokens)


def normalize_memory(doc: dict[str, object], score_key: str) -> dict[str, object]:
    score = doc.get(score_key, 0)
    try:
        score_value = float(score)
    except (TypeError, ValueError):
        score_value = 0.0
    content = str(doc.get("content", ""))
    return {
        "title": str(doc.get("title", "")),
        "description": str(doc.get("description", "")),
        "section": str(doc.get("section", "")),
        "content": content,
        "content_preview": content[:700],
        "mtime": str(doc.get("mtime", "")),
        "rel_path": str(doc.get("rel_path", "")),
        "key": str(doc.get("_key", "")),
        "score": score_value,
        "meta": str(doc.get("meta", "")),
    }


def parse_hash_result(result: list[object], include_score: str = "score") -> list[dict[str, object]]:
    memories: list[dict[str, object]] = []
    if not result or len(result) <= 1:
        return memories

    for index in range(1, len(result), 2):
        if index + 1 >= len(result):
            continue
        doc_key = result[index].decode() if isinstance(result[index], bytes) else str(result[index])
        fields = result[index + 1]
        doc: dict[str, object] = {}
        for field_index in range(0, len(fields), 2):
            key = fields[field_index].decode() if isinstance(fields[field_index], bytes) else fields[field_index]
            value = fields[field_index + 1]
            if isinstance(value, bytes):
                value = value.decode("utf-8", errors="replace")
            doc[str(key)] = value
        doc["_key"] = doc_key
        memories.append(normalize_memory(doc, include_score))
    return memories


def _ft_field(container: object, name: str) -> object:
    """Read one field from an FT reply map whose keys may be bytes or str."""
    if not isinstance(container, dict):
        return None
    if name in container:
        return container[name]
    return container.get(name.encode())


def normalize_ft_search(result: object, with_scores: bool = False) -> object:
    """Return an FT.SEARCH reply in the flat-array shape the parsers expect.

    redis-py 8 hands back a map (`total_results` / `results` / `extra_attributes`)
    instead of the flat `[total, key, fields, ...]` array the older client
    produced, so every parser here raised `KeyError: 1` on a fresh install. The
    package list is unpinned, which means a new machine always lands on the new
    client. Rebuilding the old shape keeps one parser path for both clients
    rather than teaching each parser two layouts. Older replies pass through
    untouched.
    """
    if not isinstance(result, dict):
        return result

    flat: list[object] = [_ft_field(result, "total_results") or 0]
    for item in _ft_field(result, "results") or []:
        flat.append(_ft_field(item, "id"))
        if with_scores:
            flat.append(_ft_field(item, "score"))
        attributes = _ft_field(item, "extra_attributes") or {}
        pairs: list[object] = []
        for key, value in attributes.items():
            pairs.append(key)
            pairs.append(value)
        flat.append(pairs)
    return flat


def parse_bm25_result(result: list[object]) -> list[dict[str, object]]:
    memories: list[dict[str, object]] = []
    if not result or len(result) <= 1:
        return memories

    for index in range(1, len(result), 3):
        if index + 2 >= len(result):
            continue
        doc_key = result[index].decode() if isinstance(result[index], bytes) else str(result[index])
        raw_score = result[index + 1]
        fields = result[index + 2]
        doc: dict[str, object] = {}
        for field_index in range(0, len(fields), 2):
            key = fields[field_index].decode() if isinstance(fields[field_index], bytes) else fields[field_index]
            value = fields[field_index + 1]
            if isinstance(value, bytes):
                value = value.decode("utf-8", errors="replace")
            doc[str(key)] = value
        doc["_key"] = doc_key
        memory = normalize_memory(doc, "score")
        try:
            memory["_bm25_score"] = float(raw_score)
        except (TypeError, ValueError):
            memory["_bm25_score"] = 0.0
        memory["_score_kind"] = "bm25"
        memories.append(memory)
    return memories


def parse_hybrid_result(result: list[object]) -> list[dict[str, object]]:
    if not result:
        return []

    result_dict: dict[str, object] = {}
    for index in range(0, len(result), 2):
        if index + 1 >= len(result):
            continue
        key = result[index].decode() if isinstance(result[index], bytes) else result[index]
        result_dict[str(key)] = result[index + 1]

    memories: list[dict[str, object]] = []
    for item in result_dict.get("results", []) or []:
        doc: dict[str, object] = {}
        for field_index in range(0, len(item), 2):
            key = item[field_index].decode() if isinstance(item[field_index], bytes) else item[field_index]
            value = item[field_index + 1]
            if isinstance(value, bytes):
                value = value.decode("utf-8", errors="replace")
            doc[str(key).removeprefix("@")] = value
        score_field = "rrf_score" if "rrf_score" in doc else "__score"
        memory = normalize_memory(doc, score_field)
        for field in ("rrf_score", "vector_distance", "text_score"):
            try:
                raw_value = doc.get(field, doc.get("__score", 0.0) if field == "rrf_score" else 0.0)
                memory[f"_{field}"] = float(raw_value or 0.0)
            except (TypeError, ValueError):
                memory[f"_{field}"] = 0.0
        memory["_score_kind"] = "hybrid_rrf"
        memories.append(memory)
    return memories


def search_bm25(r: redis.Redis, text_query: str, anchors: list[Anchor], limit: int) -> list[dict[str, object]]:
    tokens = [token for token in bm25_tokens(text_query, anchors) if len(token) > 1]
    if not tokens:
        return []
    strong_tokens = [anchor.token for anchor in anchors if anchor.score >= STRONG_ANCHOR_THRESHOLD]
    queries: list[tuple[str, str]] = []
    if strong_tokens:
        queries.append((f"{channel_filter()} {redis_and_query(strong_tokens)}", ""))
    # A recalled word is often close but not exact (for example a loanword ending).
    # RedisSearch fuzzy matching keeps that approximate clue useful without a
    # project-specific synonym table or a special query syntax.
    for token in strong_tokens:
        if len(token) >= 4 and re.fullmatch(r"[가-힣]+", token):
            queries.append((f"{channel_filter()} {redis_fuzzy_query(token)}", token))
    queries.append((scoped_text_query(tokens), ""))

    memories: list[dict[str, object]] = []
    seen_queries: set[str] = set()
    for query, fuzzy_token in queries:
        if query in seen_queries:
            continue
        seen_queries.add(query)
        result = r.execute_command(
            "FT.SEARCH", INDEX_NAME,
            query,
            "WITHSCORES",
            "RETURN", "8", "title", "description", "section", "content", "rel_path", "mtime", "score", "meta",
            "LIMIT", "0", str(limit),
            "DIALECT", "2",
        )
        parsed = parse_bm25_result(normalize_ft_search(result, with_scores=True))
        if fuzzy_token:
            for memory in parsed:
                memory["_fuzzy_tokens"] = [fuzzy_token]
        memories.extend(parsed)
    return dedupe_results(memories, limit * 2)


def high_confidence_vector_results(memories: list[dict[str, object]]) -> list[dict[str, object]]:
    return [memory for memory in memories if float(memory.get("score", 1.0)) <= MAX_VECTOR_DISTANCE]


def apply_semantic_evidence(
    candidates: list[dict[str, object]], vector_results: list[dict[str, object]]
) -> None:
    """Attach document-level vector evidence to every candidate.

    Chunk-level runner-up gaps are misleading when adjacent chunks from the same
    document are all good matches. Compare the nearest distinct documents, then
    annotate every candidate so ranking, semantic rescue, and lexical false-positive
    filtering all share the same document-level distance.
    """
    best_by_document: dict[str, float] = {}
    for memory in vector_results:
        rel_path = str(memory.get("rel_path", ""))
        if not rel_path:
            continue
        try:
            distance = float(memory.get("score", 1.0))
        except (TypeError, ValueError):
            continue
        best_by_document[rel_path] = min(distance, best_by_document.get(rel_path, 1.0))
    ordered = sorted(best_by_document.items(), key=lambda item: item[1])
    if not ordered:
        return
    rank_by_doc = {rel_path: idx for idx, (rel_path, _) in enumerate(ordered)}
    for memory in candidates:
        memory["_vector_checked"] = True
        rel_path = str(memory.get("rel_path", ""))
        if rel_path not in best_by_document:
            continue
        rank = rank_by_doc[rel_path]
        dist = best_by_document[rel_path]
        next_dist = ordered[rank + 1][1] if rank + 1 < len(ordered) else 1.0
        memory["_semantic_distance"] = dist
        memory["_semantic_rank"] = rank
        memory["_semantic_document_gap"] = next_dist - dist


def query_embedding(client, text: str) -> bytes:
    response = client.embeddings.create(model=EMBEDDING_MODEL, input=text[:2000])
    return vector_to_bytes(response.data[0].embedding)


@lru_cache(maxsize=8)
def cached_query_embedding(text: str) -> bytes:
    """한 질의의 임베딩은 한 번만 받는다 — 기억 검색과 intent 검색이 같은 벡터를 쓴다."""
    from openai import OpenAI

    return query_embedding(OpenAI(), text)


def search_vector(r: redis.Redis, query_bytes: bytes, limit: int) -> list[dict[str, object]]:
    result = r.execute_command(
        "FT.SEARCH", INDEX_NAME,
        scoped_vector_query(f"KNN {limit} @vector $vec AS score"),
        "PARAMS", "2", "vec", query_bytes,
        "RETURN", "8", "title", "description", "section", "content", "rel_path", "mtime", "score", "meta",
        "SORTBY", "score",
        "LIMIT", "0", str(limit),
        "DIALECT", "2",
    )
    return parse_hash_result(normalize_ft_search(result))


def search_hybrid(
    r: redis.Redis,
    text_query: str,
    query_bytes: bytes,
    anchors: list[Anchor],
    limit: int,
) -> list[dict[str, object]]:
    tokens = bm25_tokens(text_query, anchors)
    text_filter = scoped_text_query(tokens)
    # FT.HYBRID only exists on newer servers. Redis Stack 7.4 rejects it as an
    # unknown command, and the caller wraps hybrid and vector search in one try
    # block, so that rejection used to take vector search down with it --
    # semantic recall silently disappeared on those servers. Report "no hybrid
    # results" instead so the vector pass still runs.
    try:
        result = r.execute_command(
            "FT.HYBRID", INDEX_NAME,
            "SEARCH", text_filter,
            "VSIM", "@vector", query_bytes,
            "KNN", "2", "K", str(limit),
            "COMBINE", "RRF", "4", "WINDOW", "20", "CONSTANT", "30",
            "LIMIT", "0", str(limit),
            "LOAD", "8", "@title", "@description", "@section", "@content", "@rel_path", "@mtime", "@__score", "@meta",
        )
    except redis.ResponseError as exc:
        if "unknown command" in str(exc).lower():
            return []
        raise
    return parse_hybrid_result(result)


def memory_text(memory: dict[str, object]) -> str:
    return "\n".join(
        str(memory.get(key, ""))
        for key in ("title", "description", "section", "content", "rel_path")
        if memory.get(key)
    )


def parse_memory_datetime(memory: dict[str, object]) -> datetime | None:
    raw_mtime = memory.get("mtime")
    if raw_mtime not in (None, ""):
        try:
            ts = float(raw_mtime)
            if ts > 0:
                return datetime.fromtimestamp(ts, tz=timezone.utc)
        except (TypeError, ValueError, OSError):
            pass

    for key in ("date", "createdAt"):
        value = str(memory.get(key, "")).strip()
        if not value:
            continue
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            value = f"{value}T00:00:00+09:00"
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            pass

    rel_path = str(memory.get("rel_path", ""))
    match = re.search(r"(\d{4}-\d{2}-\d{2})", rel_path)
    if match:
        try:
            return datetime.fromisoformat(f"{match.group(1)}T00:00:00+09:00")
        except ValueError:
            return None
    return None


def memory_age_days(memory: dict[str, object]) -> int | None:
    dt = parse_memory_datetime(memory)
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, int((datetime.now(dt.tzinfo) - dt).total_seconds() // 86400))


def format_age_stamp(memory: dict[str, object]) -> str:
    days = memory_age_days(memory)
    if days is None:
        return ""
    if days == 0:
        return "(updated today)"
    return f"(updated {days}d ago)"


def recency_weight(memory: dict[str, object]) -> float:
    dt = parse_memory_datetime(memory)
    if dt is None:
        return 0.0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    age_days = max(0.0, (datetime.now(dt.tzinfo) - dt).total_seconds() / 86400)
    if age_days <= RECENT_DAYS_STRONG:
        return 0.6
    if age_days <= RECENT_DAYS_WEAK:
        return 0.3
    if age_days <= 120:
        return 0.1
    return 0.0


def exact_phrase_hit(query: str, text: str) -> bool:
    compact_query = re.sub(r"\s+", "", query)
    compact_text = re.sub(r"\s+", "", text)
    return len(compact_query) >= 3 and compact_query in compact_text


def date_phrase_hit(query: str, text: str) -> bool:
    for month, day in re.findall(r"(\d{1,2})월\s*(\d{1,2})일", query):
        month_number = int(month)
        day_number = int(day)
        forms = (
            f"{month_number}/{day_number}",
            f"{month_number:02d}/{day_number:02d}",
            f"{month_number}-{day_number}",
            f"{month_number:02d}-{day_number:02d}",
        )
        if any(form in text for form in forms):
            return True
    return False


def month_phrase_hit(query: str, text: str) -> bool:
    for month in re.findall(r"(?<!\d)(\d{1,2})월", query):
        month_number = int(month)
        forms = (
            f"{month_number}월",
            f"-{month_number:02d}-",
            f"/{month_number:02d}/",
        )
        if any(form in text for form in forms):
            return True
    return False


def core_phrase_hit(query: str, anchors: list[Anchor], text: str) -> bool:
    """Match a consecutive content phrase even when recall wording wraps it."""
    compact_text = re.sub(r"[^A-Za-z0-9가-힣]+", "", text).lower()
    content_tokens = [
        token.lower()
        for token in bm25_tokens(query, anchors)
        if len(token) > 1 and not is_intent_only_token(token)
    ]
    for size in (4, 3, 2):
        for start in range(0, len(content_tokens) - size + 1):
            phrase = "".join(content_tokens[start:start + size])
            if len(phrase) >= 4 and phrase in compact_text:
                return True
    return False


def heading_content_hits(query: str, anchors: list[Anchor], memory: dict[str, object]) -> int:
    heading = "\n".join(str(memory.get(key, "")) for key in ("title", "description", "section")).lower()
    hits = 0
    for token in bm25_tokens(query, anchors):
        normalized = token.lower()
        if len(normalized) <= 1 or is_intent_only_token(normalized):
            continue
        if normalized in heading:
            hits += 1
            continue
        if normalized.endswith("다") and len(normalized) >= 4 and normalized[:-1][:2] in heading:
            hits += 1
    return hits


def lexical_score(query: str, anchors: list[Anchor], memory: dict[str, object]) -> tuple[float, list[str]]:
    text = memory_text(memory)
    text_lower = text.lower()
    score = 0.0
    reasons: list[str] = []

    matched_query = False

    fuzzy_tokens = [
        str(token)
        for token in memory.get("_fuzzy_tokens", [])
        if str(token)
    ]
    if fuzzy_tokens:
        score += 4.0 + min(2.0, float(len(fuzzy_tokens)))
        reasons.append("fuzzy_token")
        matched_query = True

    if exact_phrase_hit(query, text):
        score += 7.0
        reasons.append("exact_phrase")
        matched_query = True
    elif is_conversational_recall(query) and core_phrase_hit(
        query,
        anchors,
        "\n".join(str(memory.get(key, "")) for key in ("title", "description", "section")),
    ):
        score += 5.5
        reasons.append("heading_core_phrase")
        matched_query = True
    elif is_conversational_recall(query) and core_phrase_hit(query, anchors, text):
        # A consecutive topic phrase is stronger evidence than the same number
        # of query words scattered across a progress log.
        score += 5.0
        reasons.append("core_phrase")
        matched_query = True
    elif core_phrase_hit(query, anchors, text):
        score += 2.0
        reasons.append("core_phrase")
        matched_query = True

    if date_phrase_hit(query, text):
        score += 7.0
        reasons.append("date_phrase")
        matched_query = True
    elif month_phrase_hit(query, text):
        score += 3.0
        reasons.append("month_phrase")
        matched_query = True

    if is_conversational_recall(query) and heading_content_hits(query, anchors, memory) >= 2:
        score += 1.5
        reasons.append("heading_content")
        matched_query = True

    tokens = bm25_tokens(query, anchors)
    content_tokens = [token for token in tokens if token not in BM25_INTENT_STOPWORDS and len(token) > 1]
    if content_tokens:
        hits = [token for token in content_tokens if token.lower() in text_lower]
        overlap = len(hits) / max(len(content_tokens), 1)
        score += overlap * 5.0
        if hits:
            reasons.append(f"token_overlap={len(hits)}/{len(content_tokens)}")
            matched_query = True
        desc_text = str(memory.get("description", "")).lower()
        if desc_text:
            desc_hits = [token for token in content_tokens if token.lower() in desc_text]
            if desc_hits:
                score += (len(desc_hits) / max(len(content_tokens), 1)) * 3.5
                reasons.append(f"description_overlap={len(desc_hits)}/{len(content_tokens)}")
                matched_query = True

    strong_hits = [anchor.token for anchor in anchors if anchor.score >= STRONG_ANCHOR_THRESHOLD and anchor.token in text]
    if strong_hits:
        score += 2.0 + len(strong_hits)
        reasons.append("strong_anchor")
        matched_query = True

    return score, reasons


def token_overlap_ratio(reasons: list[str]) -> float:
    for reason in reasons:
        match = re.fullmatch(r"token_overlap=(\d+)/(\d+)", reason)
        if not match:
            continue
        hit_count = int(match.group(1))
        total_count = int(match.group(2))
        return hit_count / max(total_count, 1)
    return 0.0


def semantic_score_weight(memory: dict[str, object]) -> float:
    raw = memory.get("_semantic_distance")
    if raw is None and memory.get("_score_kind") not in ("bm25", "hybrid_rrf"):
        raw = memory.get("score")
    if raw is None:
        return 0.0
    try:
        dist = float(raw)
    except (TypeError, ValueError):
        return 0.0
    if dist <= 0:
        return 0.0
    return min(12.0, max(0.0, (MAX_LEXICAL_SEMANTIC_DISTANCE - dist) * 22.0))


def redis_score_weight(
    memory: dict[str, object],
    conversational_recall: bool = False,
    reasons: list[str] | None = None,
) -> float:
    sem = semantic_score_weight(memory)
    if memory.get("_score_kind") == "bm25":
        evidence = reasons or []
        overlap_hits = 0
        for reason in evidence:
            match = re.fullmatch(r"token_overlap=(\d+)/\d+", reason)
            if match:
                overlap_hits = int(match.group(1))
                break
        if overlap_hits < 2 and not any(
            marker in evidence
            for marker in ("exact_phrase", "heading_core_phrase", "fuzzy_token", "date_phrase")
        ):
            return sem
        try:
            bm25 = min(3.0, float(memory.get("_bm25_score", 0.0) or 0.0) * 0.20)
        except (TypeError, ValueError):
            bm25 = 0.0
        return bm25 + sem
    if memory.get("_score_kind") == "hybrid_rrf":
        rrf = min(4.0, float(memory.get("_rrf_score", 0.0) or 0.0) * 60.0)
        return rrf + sem
    return sem


def rank_memories(query: str, memories: list[dict[str, object]], anchors: list[Anchor], limit: int) -> list[dict[str, object]]:
    ranked: list[dict[str, object]] = []
    conversational_recall = is_conversational_recall(query)
    for memory in memories:
        lexical, reasons = lexical_score(query, anchors, memory)
        recency = recency_weight(memory) * (0.5 if conversational_recall else 1.0)
        total = lexical + recency + redis_score_weight(memory, conversational_recall, reasons)
        if str(memory.get("meta", "")) == "1":
            total += META_PENALTY
            reasons.append("meta_record")
        ranked_memory = dict(memory)
        ranked_memory["rank_score"] = round(total, 4)
        ranked_memory["rank_reasons"] = reasons
        ranked.append(ranked_memory)

    ranked.sort(
        key=lambda memory: (
            float(memory.get("rank_score", 0.0)),
            recency_weight(memory),
        ),
        reverse=True,
    )
    return dedupe_results(ranked, limit)


def dedupe_results(memories: list[dict[str, object]], limit: int) -> list[dict[str, object]]:
    seen_paths: set[str] = set()
    seen_content: set[tuple[str, str]] = set()
    unique: list[dict[str, object]] = []
    for memory in memories:
        rel_path = str(memory.get("rel_path", ""))
        doc_key = str(memory.get("key", ""))
        normalized_rel = "/" + rel_path.replace("\\", "/").lstrip("/")
        if "/backups/" in normalized_rel or "/backup/" in normalized_rel or "/repo/archive/" in normalized_rel or normalized_rel.startswith("/archive/"):
            continue
        if doc_key and not doc_key.startswith(KEY_PREFIX):
            continue
        if not rel_path:
            continue
        # Per-document dedupe: each record gets at most one slot (its highest-scoring chunk).
        if rel_path in seen_paths:
            continue
        # 내용 기반 dedupe — 같은 기억이 두 저장소에 쌍둥이로 존재할 수 있다(복사·이사).
        # 경로가 달라도 내용이 같으면 한 슬롯만. 공백 정규화 후 앞 160자로 동일성 판정.
        content_fp = re.sub(r"\s+", "", str(memory.get("content", "")))[:160]
        content_key = (content_fp, str(memory.get("section", "")))
        if content_fp and content_key in seen_content:
            continue
        seen_paths.add(rel_path)
        seen_content.add(content_key)
        unique.append(memory)
        if len(unique) >= limit:
            break
    return unique


def search_memories(query: str, transcript_path: str = "", limit: int = RETURN_K) -> list[dict[str, object]]:
    anchors = extract_anchors(query)
    # Embeddings need the user's complete clue. Reducing a vague recollection to
    # extracted anchors discards the very context semantic search is meant to use.
    vector_query = get_recent_context(transcript_path, query, anchors)

    r = redis.from_url(REDIS_URL, decode_responses=False)
    candidates: list[dict[str, object]] = []

    bm25_only = search_bm25(r, query, anchors, TOP_K)
    if bm25_only:
        candidates.extend(bm25_only)

    rank_limit = max(limit * 4, limit)
    lexical_ranked = rank_memories(query, candidates, anchors, rank_limit)
    if lexical_result_decisive(lexical_ranked):
        return lexical_ranked

    try:
        query_bytes = cached_query_embedding(vector_query)
        memories = search_hybrid(r, query, query_bytes, anchors, TOP_K)
        vector_results = search_vector(r, query_bytes, max(TOP_K, 40))
        vec_candidates = high_confidence_vector_results(vector_results)
        if memories:
            memories.extend(vec_candidates)
        else:
            memories = vec_candidates
        apply_semantic_evidence(candidates + memories, vector_results)
    except Exception:
        memories = []

    candidates.extend(memories)

    return rank_memories(query, candidates, anchors, rank_limit)


def log_recall(query: str, memories: list[dict[str, object]], caller: str) -> None:
    """CLI 검색 기록 — 무엇을 찾았고 무엇이 돌아왔나. shadow/eval은 기록 안 함.

    빈 결과도 남긴다. 적중만 남기면 로그가 "검색은 늘 뭔가를 찾는다"로 읽혀
    회수율을 잴 수 없다.
    """
    if os.getenv("MSEARCH_RECALL_LOG", "1") == "0" or os.getenv("ROO_RECALL_LOG", "1") == "0":
        return
    try:
        entry = {
            "ts": datetime.now().astimezone().isoformat(timespec="seconds"),
            "caller": caller,
            "query": query[:200],
            "hits": [
                {
                    "key": str(memory.get("key", "")),
                    "rel_path": str(memory.get("rel_path", "")),
                    "section": str(memory.get("section", ""))[:80],
                    "rank_score": memory.get("rank_score"),
                }
                for memory in memories
            ],
        }
        with open(RECALL_LOG_PATH, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass  # 신호 적재 실패가 검색을 막으면 안 됨


# Records are written in English (`## Symptom`, `## Conclusion`); stores not yet migrated keep the
# Korean headings, so both are read.
SYMPTOM_SECTIONS = ("Symptom", "증상")
ANSWER_SECTIONS = ("Conclusion", "결론")


def _markdown_section(text: str, heading: str) -> str | None:
    match = re.search(rf"^##\s+{re.escape(heading)}\s*$(.*?)(?=^##\s|\Z)", text, re.M | re.S)
    return match.group(1).strip() if match else None


def _first_section(text: str, headings: tuple[str, ...]) -> tuple[str, str] | None:
    for heading in headings:
        body = _markdown_section(text, heading)
        if body:
            return heading, body
    return None


def answer_symptom_hits(memories: list[dict[str, object]]) -> list[dict[str, object]]:
    """A hit on the symptom section returns that file's conclusion instead.

    `## Symptom` keeps the raw error or the user's own words so the next person, who arrives
    with that text, finds the file. What they need is the answer, so a symptom hit shows the
    same file's conclusion. A file already in the results appears once.
    """
    out: list[dict[str, object]] = []
    seen: set[str] = set()
    for memory in memories:
        rel = str(memory.get("rel_path", ""))
        if rel and rel in seen:
            continue
        if str(memory.get("section", "")).strip() in SYMPTOM_SECTIONS and rel:
            try:
                answer = _first_section((MEMORY_ROOT / rel).read_text(encoding="utf-8"), ANSWER_SECTIONS)
            except OSError:
                answer = None
            if answer:
                heading, body = answer
                memory = {**memory, "section": f"{heading} (found by symptom)", "content": body, "content_preview": body}
        if rel:
            seen.add(rel)
        out.append(memory)
    return out


def format_context(memories: list[dict[str, object]], include_paths: bool = False) -> str:
    if not memories:
        return ""
    parts: list[str] = []
    for memory in memories:
        section = f" - {memory['section']}" if memory.get("section") else ""
        age = format_age_stamp(memory)
        if include_paths and memory.get("rel_path"):
            age_suffix = f" {age}" if age else ""
            path = f"\n[{memory['rel_path']}]{age_suffix}"
        elif age:
            path = f"\n{age}"
        else:
            path = ""
        content = str(memory.get("content_preview", memory.get("content", "")))
        parts.append(f"**{memory['title']}**{section}{path}\n{content}")
    return f"{VERIFY_CUE}\n\n" + "\n\n---\n\n".join(parts)


def json_context(memories: list[dict[str, object]]) -> str:
    serialized: list[dict[str, object]] = []
    for memory in memories:
        item = dict(memory)
        # `score` used to expose the Redis hash/vector field. BM25 candidates do
        # not populate that field, so both exact and unrelated hits commonly
        # reported 0.0. At the CLI boundary score is the final, higher-is-better
        # ranking signal; preserve the backend-specific value for diagnostics.
        item["retrieval_score"] = item.get("score", 0.0)
        item["score"] = item.get("rank_score", 0.0)
        dt = parse_memory_datetime(memory)
        if dt is not None:
            item["updated_at"] = dt.isoformat()
            item["age_days"] = memory_age_days(memory)
        serialized.append(item)
    return json.dumps(serialized, ensure_ascii=False, indent=2)


def strong_semantic_match(memory: dict[str, object]) -> bool:
    try:
        distance = float(memory.get("_semantic_distance", 1.0))
        gap = float(memory.get("_semantic_document_gap", 0.0))
    except (TypeError, ValueError):
        return False
    if distance <= STRONG_SEMANTIC_ABS_DISTANCE:
        return True
    return distance <= MAX_SEMANTIC_DISTANCE and gap >= MIN_SEMANTIC_DOCUMENT_GAP


def result_worthy(memory: dict[str, object]) -> bool:
    reasons = [str(reason) for reason in memory.get("rank_reasons", [])]
    if strong_semantic_match(memory):
        return True

    try:
        rank_score = float(memory.get("rank_score", 0.0))
    except (TypeError, ValueError):
        rank_score = 0.0
    if rank_score < MIN_RESULT_RANK_SCORE:
        return False

    # Exact text and explicit dates are independently strong evidence.
    if "exact_phrase" in reasons or "date_phrase" in reasons:
        return True

    overlap = token_overlap_ratio(reasons)
    # When vector search ran and this document is semantically far (or absent from vector top-K),
    # reject accidental partial-word collisions unless lexical coverage is very high.
    if memory.get("_vector_checked"):
        raw_dist = memory.get("_semantic_distance")
        try:
            dist = float(raw_dist) if raw_dist is not None else 1.0
        except (TypeError, ValueError):
            dist = 1.0
        if dist > MAX_LEXICAL_SEMANTIC_DISTANCE:
            return rank_score >= MIN_PARTIAL_LEXICAL_RANK_SCORE and overlap >= 0.67

    return rank_score >= MIN_PARTIAL_LEXICAL_RANK_SCORE and overlap >= MIN_RESULT_TOKEN_OVERLAP


def trusted_results(memories: list[dict[str, object]]) -> list[dict[str, object]]:
    trusted = [memory for memory in memories if result_worthy(memory)]
    trusted_paths = {str(m.get("rel_path", "")) for m in trusted}
    # Consider strong semantic matches beyond slot 0 so an accidental lexical hit
    # at rank 0 does not discard a genuine paraphrase in the top window.
    for memory in memories[:SEMANTIC_RESCUE_WINDOW]:
        rel = str(memory.get("rel_path", ""))
        if strong_semantic_match(memory) and rel not in trusted_paths:
            trusted.append(memory)
            trusted_paths.add(rel)
    trusted.sort(key=lambda m: float(m.get("rank_score", 0.0) or 0.0), reverse=True)
    return trusted


def lexical_result_decisive(memories: list[dict[str, object]]) -> bool:
    if not memories or not result_worthy(memories[0]):
        return False
    top = memories[0]
    top_score = float(top.get("rank_score", 0.0) or 0.0)
    if top_score < 12.0:
        return False
    reasons = [str(reason) for reason in top.get("rank_reasons", [])]
    # Only skip vector search on a verbatim exact_phrase match; partial lexical hits
    # still need vector evidence both to rescue paraphrases and to reject off-domain noise.
    return "exact_phrase" in reasons


def select_result_amount(memories: list[dict[str, object]], limit: int) -> list[dict[str, object]]:
    trusted = trusted_results(memories)
    if not trusted or limit <= 0:
        return []
    selected = [trusted[0]]
    used_groups = {str(trusted[0].get("rel_path") or trusted[0].get("key", ""))}
    top_score = float(trusted[0].get("rank_score", 0.0) or 0.0)
    for memory in trusted[1:]:
        score = float(memory.get("rank_score", 0.0) or 0.0)
        if top_score - score > RESULT_NEAR_TIE_DELTA:
            break
        group = str(memory.get("rel_path") or memory.get("key", ""))
        if group and group in used_groups:
            continue
        selected.append(memory)
        if group:
            used_groups.add(group)
        if len(selected) >= limit:
            break
    return selected


def scope_filter(memories: list[dict[str, object]], scopes: frozenset[str] | None) -> list[dict[str, object]]:
    """저장소 집합으로 좁힌다. None 이면 전체.

    색인은 메모리 루트를 통째로 훑으므로 rel_path 가 `<identity>/repo/...` 로
    시작한다. 그 첫 조각이 저장소 id 다.
    """
    return [memory for memory in memories if in_scopes(str(memory.get("rel_path", "")), scopes)]


# Records are written in English; a query with Hangul also runs as its English rendering, so a
# Korean question finds an English record. The original still runs: `## Symptom` and quotes keep
# the user's own words. One small model call per new query, cached; without it, the original alone.
TRANSLATION_CACHE_PATH = state_path("query-translations.json")
TRANSLATION_MODEL = os.getenv("MSEARCH_TRANSLATE_MODEL", "gpt-4.1-mini")
# Words Rubato uses in Korean with a fixed meaning; without them "사고" (thinking) becomes "accident".
# The same list is in memory-discipline (writers) and the dream's language-migration.md.
TRANSLATION_PROMPT = (
    "You turn a search query into the English words its answer would be written in. "
    "The records are engineering notes about software built with AI coding agents.\n"
    "Rubato terms: 사고 = thinking (model reasoning), 꿈 = dream (memory maintenance run), 기억 = memory, "
    "의도/인텐트 = intent, 서브에이전트 = subagent, 팀원 = teammate, 센파이 = Senpi, 파이 = pi, 루바토 = Rubato.\n"
    "Keep code, paths, names and numbers as they are. Add no words the query does not have. "
    "Reply with the English query only, no quotes."
)
HANGUL_RE = re.compile(r"[\u1100-\u11FF\u3131-\u318E\uAC00-\uD7A3]")


def _translate(query: str) -> str:
    from openai import OpenAI

    response = OpenAI(timeout=10.0).chat.completions.create(
        model=TRANSLATION_MODEL,
        temperature=0,
        messages=[{"role": "system", "content": TRANSLATION_PROMPT}, {"role": "user", "content": f"<query>{query[:500]}</query>"}],
    )
    return (response.choices[0].message.content or "").strip().strip('"').strip()


@lru_cache(maxsize=8)
def english_query(query: str) -> str | None:
    """The English rendering of a query with Hangul, or None (no Hangul, turned off, or it failed)."""
    if not HANGUL_RE.search(query) or os.getenv("MSEARCH_TRANSLATE", "1") == "0":
        return None
    # The cache belongs to one model and prompt; a change starts it over.
    version = hashlib.sha256(f"{TRANSLATION_MODEL}\n{TRANSLATION_PROMPT}".encode()).hexdigest()[:12]
    try:
        stored = json.loads(TRANSLATION_CACHE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        stored = {}
    cache = stored.get("entries") if isinstance(stored, dict) and stored.get("version") == version else None
    if not isinstance(cache, dict):
        cache = {}
    found = cache.get(query)
    if not isinstance(found, str):
        try:
            found = _translate(query)
        except Exception:
            return None
        if not found:
            return None
        cache[query] = found
        try:
            TRANSLATION_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            TRANSLATION_CACHE_PATH.write_text(json.dumps({"version": version, "entries": cache}, ensure_ascii=False, indent=1), encoding="utf-8")
        except OSError:
            pass
    return found if found.strip() and found.strip() != query.strip() else None


def merge_ranked(*lists: list[dict[str, object]]) -> list[dict[str, object]]:
    """One ranked list from the results of several renderings: per document, the best score."""
    best: dict[str, dict[str, object]] = {}
    for memories in lists:
        for memory in memories:
            rel = str(memory.get("rel_path", ""))
            key = rel or f"__nosec__:{memory.get('section', '')}"
            if key not in best or float(memory.get("rank_score", 0.0) or 0.0) > float(best[key].get("rank_score", 0.0) or 0.0):
                best[key] = memory
    return sorted(best.values(), key=lambda memory: float(memory.get("rank_score", 0.0) or 0.0), reverse=True)


def search_results(
    query: str, limit: int = RETURN_K, scope: frozenset[str] | None = None
) -> list[dict[str, object]]:
    # 좁힐 때는 후보를 떄떄하게 뽑아야 한다. 랭킹을 끝낸 뒤 걸러내면 다른 저장소가
    # 상위를 차지한 만큼 번째 손이가 빈다.
    fetch = limit if scope is None else max(limit * 8, 40)
    found = scope_filter(search_memories(query, limit=fetch), scope)
    english = english_query(query)
    if english is not None:
        found = merge_ranked(found, scope_filter(search_memories(english, limit=fetch), scope))
    return select_result_amount(found, limit)


def indexed_scopes() -> list[str]:
    """색인에 실제로 들어있는 저장소 id 목록."""
    client = redis.from_url(REDIS_URL)
    found: set[str] = set()
    for key in client.scan_iter(match=f"{KEY_PREFIX}*", count=500):
        try:
            if client.type(key) != b"hash":
                continue
            rel = client.hget(key, "rel_path")
        except redis.RedisError:
            continue
        if rel:
            found.add(rel.decode("utf-8", "replace").split("/", 1)[0])
    return sorted(found)


def current_scope() -> str | None:
    """현재 디렉터리가 쓰는 저장소 이름. 규칙은 `msearch_scope.py` 한 곳에 있다.

    결과가 색인에 없으면 호출자가 전체로 넓힌다.
    """
    return resolve_store(Path.cwd(), MEMORY_ROOT)



SCOPE_NOTICES = {
    NO_STORE: "(이 폴더에는 프로젝트 기억 저장소가 없어 사용자에 대한 기억만 찾았다. 모든 프로젝트를 보려면 -a.)",
    EMPTY_PROJECT: "(이 프로젝트에는 아직 색인된 기억이 없어 사용자에 대한 기억만 찾았다. 다른 프로젝트까지 보려면 -a.)",
}


def resolve_scope(args: argparse.Namespace) -> tuple[frozenset[str] | None, str | None]:
    """(저장소 집합, 알림). 집합이 None 이면 전체 검색. 규칙은 `msearch_scope.search_scopes`."""
    if args.all or args.scope or args.user:
        return search_scopes(None, [], everything=args.all, scope=args.scope, user_only=args.user)
    return search_scopes(current_scope(), indexed_scopes())


def project_scope(scopes: frozenset[str] | None) -> str | None:
    """합의 기록을 고를 프로젝트 저장소. 사용자 저장소엔 프로젝트 루트가 없다."""
    if scopes is None:
        return None
    projects = sorted(scope for scope in scopes if scope != USER_STORE)
    return projects[0] if projects else ""


def ensure_index_fresh(quiet: bool = True) -> None:
    """검색 직전에 색인이 메모리보다 뒤처졌는지 보고 따라잡는다.

    메모리는 에이전트가 수시로 고친다. 사람이 색인 명령을 기억해야 한다면 반드시
    잊어버리고, 그때 검색은 조용히 낡은 결과를 준다 — 틀렸다고 말해주지도 않는다.
    평상시 비용은 20ms 안팽이라 매번 물어보는 편이 낫다.
    """
    if os.getenv("MSEARCH_NO_AUTOINDEX", "").strip() not in ("", "0"):
        return
    try:
        import msearch_freshness

        msearch_freshness.ensure_fresh(redis.from_url(REDIS_URL), quiet=quiet)
    except Exception:
        # 갱신은 거듭이다. 실패해도 검색은 기존 색인으로 그대로 진행한다.
        pass


def search_intents(query: str, scope: str | None) -> list[msearch_intent.Candidate]:
    """현재 저장소의 프로젝트 루트들에 있는 합의 기록. 기억 랭킹과 섞지 않는다.

    scope 가 None(전체 검색)이면 모든 저장소의 루트를 본다. intent 쪽이 실패해도 기억
    결과는 그대로 나가야 하므로 오류는 빈 결과로 바꾼다.
    """
    anchors = extract_anchors(query)
    tokens = [
        token
        for token in bm25_tokens(query, anchors)
        if len(token) > 1 and not is_intent_only_token(token)
    ]
    root_ids = None
    if scope is not None:
        root_ids = [msearch_intent.root_id(root) for root in msearch_intent.store_roots(MEMORY_ROOT, scope)]
        if not root_ids:
            return []

    def vector() -> bytes | None:
        try:
            return cached_query_embedding(query)
        except Exception:
            return None

    try:
        r = redis.from_url(REDIS_URL, decode_responses=False)
        return msearch_intent.search(r, tokens, vector, root_ids)
    except Exception:
        return []


def search_intents_any_language(query: str, scope: str | None) -> list[msearch_intent.Candidate]:
    """Intents found by the query or its English rendering; per intent, the better score."""
    found = search_intents(query, scope)
    english = english_query(query)
    if english is None:
        return found
    best = {item.fields.get("path", ""): item for item in found}
    for item in search_intents(english, scope):
        owner = item.fields.get("path", "")
        if owner not in best or item.score > best[owner].score:
            best[owner] = item
    return sorted(best.values(), key=lambda item: item.score, reverse=True)[: msearch_intent.RETURN_K]


def run_cli(args: argparse.Namespace) -> int:
    if args.list_scopes:
        scopes = indexed_scopes()
        if not scopes:
            print("(색인된 저장소 없음 — msearch --index 를 먼저)")
            return 1
        here = current_scope()
        for scope in scopes:
            note = "  (사용자에 대한 기억, 기본 검색에 늘 포함)" if scope == USER_STORE else ""
            print(f"{'* ' if scope == here else '  '}{scope}{note}")
        return 0
    query = " ".join(args.query).strip()
    if not query:
        print("query is required", file=sys.stderr)
        return 2
    ensure_index_fresh(quiet=args.json)
    scope, notice = resolve_scope(args)
    memories = search_results(query, limit=args.limit, scope=scope)
    # --json 은 기억 목록 계약 그대로 둔다. intent 는 사람이 읽는 출력에만 따로 붙는다.
    intent_scope = project_scope(scope)
    intents = [] if args.json or intent_scope == "" else search_intents_any_language(query, intent_scope)
    if not memories:
        log_recall(query, [], caller="cli")
        empty = "NO RELEVANT MEMORY" if notice is None else f"NO RELEVANT MEMORY\n\n{SCOPE_NOTICES[notice]}"
        print("[]" if args.json else msearch_intent.render(empty, intents, Path.cwd()))
        return 0
    log_recall(query, memories, caller="cli")
    memories = answer_symptom_hits(memories)
    if args.json:
        print(json_context(memories))
    else:
        rendered = format_context(memories, include_paths=True)
        if notice is not None:
            rendered = f"{rendered}\n\n{SCOPE_NOTICES[notice]}"
        print(msearch_intent.render(rendered, intents, Path.cwd()))
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Search agent memories")
    parser.add_argument("query", nargs="*", help="query string for CLI mode")
    parser.add_argument(
        "--all",
        "-a",
        action="store_true",
        help="search every memory store, not just the current project's and the user's",
    )
    parser.add_argument(
        "--scope",
        metavar="ID",
        help="search one memory store by its identity id (see --list-scopes)",
    )
    parser.add_argument(
        "--user",
        "-u",
        action="store_true",
        help="search only the shared memory about the user",
    )
    parser.add_argument(
        "--list-scopes",
        action="store_true",
        help="list the indexed memory stores and exit",
    )
    parser.add_argument("--limit", "-k", type=int, default=RETURN_K, help="number of results")
    parser.add_argument("--json", action="store_true", help="print structured search results")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    # --list-scopes 는 질의가 아니라 조회다. query 검사보다 먼저 통과시킨다.
    if args.list_scopes or args.query:
        return run_cli(args)
    print("query is required", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
