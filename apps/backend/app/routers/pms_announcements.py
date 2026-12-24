from __future__ import annotations

from datetime import date, datetime
from pathlib import Path
import secrets
from typing import List
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from jose import JWTError, jwt
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.pms import models, schemas
from app.pms.deps import get_current_student, get_db_session, get_tenant_id, reusable_oauth2
from app.routers.pms_teachers import _get_current_portal_teacher

router = APIRouter(prefix="/api/pms/announcements", tags=["pms-announcements"])


@router.get("/", response_model=List[schemas.AnnouncementOut])
@router.get("", response_model=List[schemas.AnnouncementOut])
async def list_announcements(
    tenant_id: int = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_db_session),
    active_only: bool = Query(default=True),
    date_ref: date | None = Query(default=None),
    audience: str | None = Query(default=None),
    limit: int = Query(default=4, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    """Administrative view of a tenant's announcements."""
    ref = date_ref or date.today()
    stmt = select(models.Announcement).where(models.Announcement.tenant_id == tenant_id)
    if active_only:
        stmt = stmt.where(models.Announcement.is_active.is_(True))
        stmt = stmt.where(
            or_(models.Announcement.start_date == None, models.Announcement.start_date <= ref),  # noqa: E711
            or_(models.Announcement.end_date == None, models.Announcement.end_date >= ref),      # noqa: E711
        )
    if audience in {"students", "teachers"}:
        stmt = stmt.where(
            or_(
                models.Announcement.audience == audience,
                models.Announcement.audience == "both",
                models.Announcement.audience == None,  # noqa: E711
            )
        )
    stmt = stmt.order_by(
        models.Announcement.sort_order.nulls_last(),
        models.Announcement.created_at.desc(),
    ).offset(offset).limit(limit)
    res = await db.execute(stmt)
    return res.scalars().all()


async def _portal_viewer(
    db: AsyncSession = Depends(get_db_session),
    token: str = Depends(reusable_oauth2),
) -> tuple[int, str]:
    try:
        claims = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
    except JWTError:
        raise HTTPException(status_code=403, detail="Token invalido")

    if claims.get("role") == "student":
        student = await get_current_student(db=db, token=token)
        if claims.get("tenant_id") is None or claims["tenant_id"] != student.tenant_id:
            raise HTTPException(status_code=403, detail="Token de alumno invalido")
        tenant = await db.get(models.Tenant, student.tenant_id)
        if not tenant or not tenant.mobile_enabled or not tenant.student_portal_enabled:
            raise HTTPException(status_code=403, detail="Portal de alumnos no habilitado")
        return student.tenant_id, "students"

    if claims.get("role") == "teacher":
        teacher = await _get_current_portal_teacher(db=db, token=token)
        return teacher.tenant_id, "teachers"

    raise HTTPException(status_code=403, detail="Token no es del portal")


def _add_months(value: date, months: int) -> date:
    month_index = value.year * 12 + value.month - 1 + months
    year, month_index = divmod(month_index, 12)
    month = month_index + 1
    next_month = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    last_day = (next_month - date.resolution).day
    return date(year, month, min(value.day, last_day))


def _visible_in_portal(announcement: models.Announcement, audience: str, today: date) -> bool:
    anchor = announcement.start_date or announcement.created_at.date()
    if audience == "students":
        if announcement.end_date:
            return announcement.end_date >= today
        return (anchor.year, anchor.month) == (today.year, today.month)

    # Teacher notices remain available for at least two months, unless their end date is later.
    visible_until = _add_months(anchor, 2)
    if announcement.end_date and announcement.end_date > visible_until:
        visible_until = announcement.end_date
    return visible_until >= today


@router.get("/portal", response_model=List[schemas.AnnouncementOut])
async def list_portal_announcements(
    viewer: tuple[int, str] = Depends(_portal_viewer),
    db: AsyncSession = Depends(get_db_session),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    tenant_id, audience = viewer
    today = datetime.now(ZoneInfo(settings.tz)).date()
    stmt = (
        select(models.Announcement)
        .where(
            models.Announcement.tenant_id == tenant_id,
            models.Announcement.is_active.is_(True),
            or_(models.Announcement.start_date.is_(None), models.Announcement.start_date <= today),
            or_(
                models.Announcement.audience == audience,
                models.Announcement.audience == "both",
                models.Announcement.audience.is_(None),
            ),
        )
        .order_by(models.Announcement.sort_order.nulls_last(), models.Announcement.created_at.desc())
    )
    res = await db.execute(stmt)
    visible = [item for item in res.scalars().all() if _visible_in_portal(item, audience, today)]
    return visible[offset:offset + limit]


@router.post("/", response_model=schemas.AnnouncementOut)
@router.post("", response_model=schemas.AnnouncementOut)
async def create_announcement(
    payload: schemas.AnnouncementCreate,
    tenant_id: int = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_db_session),
):
    # sort_order autoincremental si no viene
    sort_order = payload.sort_order
    if sort_order is None:
        res = await db.execute(
            select(models.Announcement.sort_order)
            .where(models.Announcement.tenant_id == tenant_id)
            .order_by(models.Announcement.sort_order.desc())
            .limit(1)
        )
        max_sort = res.scalar()
        sort_order = (max_sort or 0) + 1

    obj = models.Announcement(
        tenant_id=tenant_id,
        title=payload.title,
        subtitle=payload.subtitle,
        body=payload.body,
        announcement_type=payload.announcement_type or "important",
        audience=payload.audience or "both",
        start_date=payload.start_date,
        end_date=payload.end_date,
        image_url=payload.image_url,
        link_url=payload.link_url,
        is_active=payload.is_active,
        sort_order=sort_order,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return obj


@router.post("/upload-image")
async def upload_announcement_image(
    file: UploadFile = File(...),
    tenant_id: int = Depends(get_tenant_id),
):
    ct = (file.content_type or "").lower()
    allowed = {"image/jpeg", "image/png", "image/webp"}
    if ct not in allowed:
        raise HTTPException(status_code=400, detail="Tipo no permitido. Use JPG, PNG o WEBP")
    content = await file.read()
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Imagen supera 2 MB")

    from app.main import static_dir  # type: ignore

    filename = Path(file.filename or "image").name
    stem = Path(filename).stem
    ext = Path(filename).suffix or ".jpg"
    safe_name = f"{stem}_{secrets.token_hex(4)}{ext}"
    target = Path(static_dir) / "uploads" / "announcements" / str(tenant_id)
    target.mkdir(parents=True, exist_ok=True)
    (target / safe_name).write_bytes(content)
    public_url = f"/static/uploads/announcements/{tenant_id}/{safe_name}"
    return {"url": public_url}


@router.put("/{announcement_id}", response_model=schemas.AnnouncementOut)
async def update_announcement(
    announcement_id: int,
    payload: schemas.AnnouncementUpdate,
    tenant_id: int = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_db_session),
):
    res = await db.execute(
        select(models.Announcement).where(
            models.Announcement.id == announcement_id,
            models.Announcement.tenant_id == tenant_id,
        )
    )
    obj = res.scalars().first()
    if not obj:
        raise HTTPException(status_code=404, detail="Anuncio no encontrado")

    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(obj, field, value)
    obj.updated_at = datetime.utcnow()
    await db.commit()
    await db.refresh(obj)
    return obj


@router.delete("/{announcement_id}", status_code=204)
async def delete_announcement(
    announcement_id: int,
    tenant_id: int = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_db_session),
):
    res = await db.execute(
        select(models.Announcement).where(
            models.Announcement.id == announcement_id,
            models.Announcement.tenant_id == tenant_id,
        )
    )
    obj = res.scalars().first()
    if not obj:
        raise HTTPException(status_code=404, detail="Anuncio no encontrado")
    await db.delete(obj)
    await db.commit()
    return
