from __future__ import annotations

import re
from typing import Dict, Iterable, List, Sequence, Tuple


CANONICAL_RULES: List[Tuple[re.Pattern, Sequence[str]]] = [
    (re.compile(r"bird|chirp|tweet|squawk|crow|caw|owl|pigeon|dove|gull|duck|goose|chicken|rooster", re.I), ("bird", "birdsong")),
    (re.compile(r"water|stream|river|ocean|sea|waves?|splash|drip|pour|rain|waterfall", re.I), ("water",)),
    (re.compile(r"rain|thunder|storm", re.I), ("rain", "weather")),
    (re.compile(r"wind|rustl", re.I), ("wind",)),
    (re.compile(r"insect|cricket|mosquito|fly|bee|wasp", re.I), ("insect",)),
    (re.compile(r"speech|conversation|narration|whisper|shout|yell|scream|child|baby|laughter|crying", re.I), ("human",)),
    (re.compile(r"footstep|walk|run", re.I), ("footsteps",)),
    (re.compile(r"car|vehicle|truck|bus|motorcycle|engine|traffic|train|rail|aircraft|airplane|helicopter|boat|ship", re.I), ("vehicle",)),
    (re.compile(r"dog|bark|cat|meow|animal|livestock|horse|cow|sheep|goat|pig", re.I), ("animal",)),
    (re.compile(r"music|musical instrument|guitar|piano|drum|percussion|violin|saxophone|flute|singing", re.I), ("music",)),
]

# Bump this whenever post-processing behavior changes. This is deliberately NOT
# part of the inference fingerprint, so existing raw AI analysis remains reusable.
NORMALIZATION_VERSION = "3"


# Only merge clear spelling/format variants here. Do not merge merely related
# concepts such as Bird / Birdsong / Bird Call / Bird Vocalization, or
# Thunder / Thunderstorm, because keeping those improves searchability.
TAG_ALIASES = {
    "bird song": "Birdsong",
    "bird songs": "Birdsong",
    "bird-song": "Birdsong",
    "bird-songs": "Birdsong",
    "birdsong": "Birdsong",
    "birdsongs": "Birdsong",

    "field recording": "Field Recording",
    "field recordings": "Field Recording",
    "field-recording": "Field Recording",
    "field-recordings": "Field Recording",

    "environmental noise": "Environmental Noise",
    "environmental noises": "Environmental Noise",

    "bird vocalization": "Bird Vocalization",
    "bird vocalizations": "Bird Vocalization",

    "bird call": "Bird Call",
    "bird calls": "Bird Call",
}


def _clean_tag_text(tag: str) -> str:
    return re.sub(r"\s+", " ", str(tag).strip())


def _canonicalize_tag(tag: str) -> str:
    """Normalize one already-split tag to its display/search form."""
    tag = _clean_tag_text(tag)
    if not tag:
        return ""

    alias = TAG_ALIASES.get(tag.casefold())
    if alias:
        return alias

    # User-facing tags use a consistent initial capital for every word.
    return tag.title()


def split_and_normalize_label(label: str) -> List[str]:
    """
    Expand one model label into searchable individual tags.

    AudioSet contains labels such as:
      "Chirp, tweet"
      "Bird vocalization, bird call, bird song"

    Both commas and legacy semicolons are treated as separators. The final
    metadata writer serializes all tags using comma + space.
    """
    out: List[str] = []
    seen = set()

    for part in re.split(r"[;,]", str(label)):
        normalized = _canonicalize_tag(part)
        if not normalized:
            continue
        key = normalized.casefold()
        if key not in seen:
            seen.add(key)
            out.append(normalized)

    return out


def canonical_tags(labels: Iterable[str]) -> List[str]:
    """Return friendly umbrella tags inferred from the original model labels."""
    out: List[str] = []
    seen = set()

    for label in labels:
        for pattern, tags in CANONICAL_RULES:
            if pattern.search(label):
                for tag in tags:
                    normalized = _canonicalize_tag(tag)
                    key = normalized.casefold()
                    if key not in seen:
                        seen.add(key)
                        out.append(normalized)

    return out


def normalize_tag_candidates(candidates: Iterable[str]) -> List[str]:
    """Split, normalize and deduplicate candidates while preserving order."""
    out: List[str] = []
    seen = set()

    for candidate in candidates:
        for tag in split_and_normalize_label(candidate):
            key = tag.casefold()
            if key not in seen:
                seen.add(key)
                out.append(tag)

    return out


def apply_tagging(analysis: Dict, threshold: float, max_tags: int) -> Dict:
    scores = analysis.get("results", analysis).get("aggregate_scores", {})
    eligible = [label for label, v in scores.items() if float(v["score"]) >= threshold]

    # Friendly umbrella tags remain first, as in previous versions. Crucially,
    # normalize/deduplicate before max_tags so variants such as Birdsong and
    # Bird song do not consume two tag slots.
    friendly = canonical_tags(eligible)
    normalized_model_tags = normalize_tag_candidates(eligible)

    tags: List[str] = []
    seen = set()
    for tag in friendly + normalized_model_tags:
        key = tag.casefold()
        if key in seen:
            continue
        seen.add(key)
        tags.append(tag)
        if len(tags) >= max_tags:
            break

    tagkeys = {t.casefold() for t in tags}
    decisions = []
    for label, v in scores.items():
        score = float(v["score"])
        normalized_parts = split_and_normalize_label(label)
        accepted_parts = [tag for tag in normalized_parts if tag.casefold() in tagkeys]

        if score < threshold:
            reason = "below_threshold"
            accepted = False
        elif accepted_parts:
            reason = "accepted"
            accepted = True
        else:
            reason = "max_tag_limit_or_normalized_preference"
            accepted = False

        decisions.append({
            "label": label,
            "score": score,
            "peak_time_sec": v.get("peak_time_sec", 0.0),
            "accepted": accepted,
            "accepted_tags": accepted_parts,
            "reason": reason,
        })

    return {
        "threshold": threshold,
        "max_tags": max_tags,
        "normalization_version": NORMALIZATION_VERSION,
        "tags": tags,
        "decisions": decisions,
    }
