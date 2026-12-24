from __future__ import annotations


from datetime import datetime

from fastapi import Header, HTTPException, Depends, status
from fastapi.security import OAuth2PasswordBearer
from jose import jwt, JWTError
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.db.session import get_db
from app.core.config import settings
from app.pms import models
from app.schemas import token as token_schema

reusable_oauth2 = OAuth2PasswordBearer(
    tokenUrl=f"{settings.api_title}/login/access-token"
)


async def get_db_session(db: AsyncSession = Depends(get_db)) -> AsyncSession:
    return db

async def get_current_user(
    db: AsyncSession = Depends(get_db), token: str = Depends(reusable_oauth2)
) -> models.User:
    try:
        payload = jwt.decode(
            token, settings.secret_key, algorithms=[settings.algorithm]
        )
        token_data = token_schema.TokenPayload(**payload)
    except (JWTError, ValidationError):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Could not validate credentials",
        )
    if payload.get("role") != "admin" or token_data.sub is None:
        raise HTTPException(status_code=403, detail="Token no es de administrador")
    jti = payload.get("jti")
    if not isinstance(jti, str) or not jti:
        raise HTTPException(status_code=401, detail="Sesion invalida. Vuelve a iniciar sesion.")
    session_res = await db.execute(
        select(models.UserSession).where(models.UserSession.token_jti == jti)
    )
    session = session_res.scalars().first()
    if (
        not session
        or session.user_id != token_data.sub
        or session.tenant_id != payload.get("tenant_id")
        or session.revoked_at is not None
        or session.expires_at <= datetime.utcnow()
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesion cerrada o expirada. Vuelve a iniciar sesion.",
        )
    result = await db.execute(select(models.User).where(models.User.id == token_data.sub))
    user = result.scalars().first()
    if not user or user.role != "admin" or user.tenant_id != session.tenant_id:
        raise HTTPException(status_code=403, detail="Usuario administrador no valido")
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Inactive user")
    return user

async def get_current_active_superuser(
    current_user: models.User = Depends(get_current_user),
) -> models.User:
    if not current_user.is_superuser:
        raise HTTPException(
            status_code=400, detail="The user doesn't have enough privileges"
        )
    return current_user

async def get_tenant_id(
    x_tenant_id: int | None = Header(default=None, alias="X-Tenant-ID"),
    current_user: models.User = Depends(get_current_user),
) -> int:
    # Superusuario: si no envía header, usar su tenant_id si existe; si no, exigir header.
    if current_user.is_superuser:
        # Si no envía header y tiene tenant asignado, úsalo; si no tiene, permitir null y que los endpoints no filtren por tenant.
        if x_tenant_id is not None:
            return x_tenant_id
        if current_user.tenant_id:
            return current_user.tenant_id
        return current_user.tenant_id or 0

    # Usuarios no superuser: requieren header y debe coincidir con su tenant asignado.
    if x_tenant_id is None:
        raise HTTPException(status_code=400, detail="X-Tenant-ID header requerido")
    if current_user.tenant_id is None:
        raise HTTPException(status_code=403, detail="Usuario sin tenant asignado")
    if x_tenant_id != current_user.tenant_id:
        raise HTTPException(status_code=403, detail="Tenant no permitido")
    return x_tenant_id

# ======== Portal alumno (auth por token de alumno) ========
async def get_current_student(
    db: AsyncSession = Depends(get_db), token: str = Depends(reusable_oauth2)
) -> models.Student:
    try:
        payload = jwt.decode(
            token, settings.secret_key, algorithms=[settings.algorithm]
        )
        # reuse TokenPayload but requires "sub" as str/int; role and tenant_id are optional extras
        token_data = token_schema.TokenPayload(**payload)
    except (JWTError, ValidationError):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Could not validate credentials",
        )
    if payload.get("role") != "student":
        raise HTTPException(status_code=403, detail="Token no es de alumno")
    tenant_id = payload.get("tenant_id")
    student_q = select(models.Student).where(models.Student.id == token_data.sub)
    if tenant_id is not None:
        student_q = student_q.where(models.Student.tenant_id == tenant_id)
    res = await db.execute(student_q)
    student = res.scalars().first()
    if not student:
        raise HTTPException(status_code=404, detail="Alumno no encontrado")
    if student.is_active is False:
        raise HTTPException(status_code=400, detail="Alumno inactivo")
    return student
