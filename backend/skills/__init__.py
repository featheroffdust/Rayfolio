"""Paper analysis skills package."""

from backend.skills.paper_skills import (
    PAPER_SKILLS,
    SkillId,
    SkillSpec,
    detect_skill_from_query,
    get_skill_spec,
    resolve_skill,
)

__all__ = [
    "PAPER_SKILLS",
    "SkillId",
    "SkillSpec",
    "detect_skill_from_query",
    "get_skill_spec",
    "resolve_skill",
]
