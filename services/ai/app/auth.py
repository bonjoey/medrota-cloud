"""ยืนยันว่าผู้เรียกคือ apps/api ด้วยรหัสลับร่วม (AI_SERVICE_TOKEN)

Vercel ปิดบริการนี้จากภายนอกอยู่แล้ว แต่ยังตรวจซ้ำที่นี่ เพราะ payload มีข้อมูลรายบุคคล
และ binding ของ Vercel ให้แค่สิทธิ์เครือข่าย ไม่ได้ยืนยันตัวผู้เรียก
"""
from __future__ import annotations

import os
import secrets
from typing import Annotated

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

bearer = HTTPBearer(auto_error=False)


def require_service_token(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    x_ai_service_token: Annotated[str | None, Header()] = None,
) -> None:
    expected = os.environ.get("AI_SERVICE_TOKEN", "")
    if not expected:
        # ลืมตั้งค่าต้องปิดบริการ ไม่ใช่เปิดให้ทุกคน
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "AI_SERVICE_TOKEN ยังไม่ได้ตั้งค่า")
    # Cloud อาจแทนที่ Authorization ระหว่างบริการ จึงใช้ header ของเราก่อน
    given = x_ai_service_token or (credentials.credentials if credentials else "")
    if not secrets.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "ไม่มีสิทธิ์เรียกบริการนี้")
