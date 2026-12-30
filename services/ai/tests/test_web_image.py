"""ชุดเล็กบน Vercel (Dockerfile.web) ต้องตรวจกฎและคิดความเหนื่อยล้าได้โดยไม่มีไลบรารีหนัก"""
from pathlib import Path

ROOT = Path(__file__).parent.parent


def pins(name: str) -> set[str]:
    lines = (ROOT / name).read_text().splitlines()
    return {line.replace("[standard]", "") for line in lines if line and not line.startswith("#")}


def test_versions_match_full_image():
    assert pins("requirements-web.txt") <= pins("requirements.txt")
