import unittest
from datetime import date, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core import security
from app.main import app
from app.pms import models
from app.pms.deps import get_db_session
from app.routers import pms_announcements


class _Scalars:
    def __init__(self, rows):
        self.rows = rows

    def scalars(self):
        return self

    def all(self):
        return self.rows


class AnnouncementAccessTests(unittest.IsolatedAsyncioTestCase):
    async def test_both_list_routes_require_authentication(self):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            for path in ("/api/pms/announcements", "/api/pms/announcements/portal"):
                with self.subTest(path=path):
                    response = await client.get(path, headers={"X-Tenant-ID": "10"})
                    self.assertEqual(response.status_code, 401)

    async def test_admin_list_rejects_student_token_even_with_tenant_header(self):
        token = security.create_access_token(1, extra={"role": "student", "tenant_id": 10})
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/pms/announcements?active_only=false",
                headers={"X-Tenant-ID": "10", "Authorization": f"Bearer {token}"},
            )
        self.assertEqual(response.status_code, 403)

    async def test_portal_rejects_admin_token(self):
        token = security.create_access_token(1, extra={"role": "admin", "tenant_id": 10})
        db = SimpleNamespace(execute=AsyncMock())
        with self.assertRaises(HTTPException) as error:
            await pms_announcements._portal_viewer(db=db, token=token)
        self.assertEqual(error.exception.status_code, 403)
        db.execute.assert_not_awaited()

    async def test_student_portal_uses_token_tenant_and_requires_enabled_portal(self):
        token = security.create_access_token(5, extra={"role": "student", "tenant_id": 10})
        student = SimpleNamespace(id=5, tenant_id=10)
        tenant = SimpleNamespace(mobile_enabled=True, student_portal_enabled=True)
        db = SimpleNamespace(get=AsyncMock(return_value=tenant))
        with patch.object(pms_announcements, "get_current_student", AsyncMock(return_value=student)):
            self.assertEqual(await pms_announcements._portal_viewer(db=db, token=token), (10, "students"))
            student.tenant_id = 11
            with self.assertRaises(HTTPException) as error:
                await pms_announcements._portal_viewer(db=db, token=token)
            self.assertEqual(error.exception.status_code, 403)
            student.tenant_id = 10
            tenant.student_portal_enabled = False
            with self.assertRaises(HTTPException) as error:
                await pms_announcements._portal_viewer(db=db, token=token)
            self.assertEqual(error.exception.status_code, 403)

    async def test_teacher_portal_uses_authenticated_teacher_tenant(self):
        token = security.create_access_token(8, extra={"role": "teacher", "tenant_id": 10, "teacher_id": 7})
        teacher = SimpleNamespace(id=7, tenant_id=10)
        with patch.object(pms_announcements, "_get_current_portal_teacher", AsyncMock(return_value=teacher)):
            self.assertEqual(await pms_announcements._portal_viewer(db=SimpleNamespace(), token=token), (10, "teachers"))

    async def test_portal_query_enforces_active_tenant_and_audience(self):
        today = date.today()
        row = SimpleNamespace(start_date=None, end_date=today, created_at=datetime.now())
        db = SimpleNamespace(execute=AsyncMock(return_value=_Scalars([row])))
        result = await pms_announcements.list_portal_announcements(
            viewer=(10, "students"), db=db, limit=50, offset=0
        )
        self.assertEqual(result, [row])
        statement = str(db.execute.call_args.args[0].compile(compile_kwargs={"literal_binds": True}))
        self.assertIn("announcements.tenant_id = 10", statement)
        self.assertIn("announcements.is_active IS true", statement)
        self.assertIn("announcements.audience = 'students'", statement)
        self.assertNotIn("announcements.audience = 'teachers'", statement)

    async def test_portal_ignores_client_attempts_to_change_security_filters(self):
        row = models.Announcement(
            id=1,
            tenant_id=10,
            title="Aviso alumnos",
            audience="students",
            announcement_type="important",
            is_active=True,
            start_date=date(2020, 1, 1),
            end_date=date(2100, 1, 1),
            created_at=datetime.now(),
            updated_at=datetime.now(),
        )
        db = SimpleNamespace(execute=AsyncMock(return_value=_Scalars([row])))

        async def override_db():
            return db

        app.dependency_overrides[pms_announcements._portal_viewer] = lambda: (10, "students")
        app.dependency_overrides[get_db_session] = override_db
        try:
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                response = await client.get(
                    "/api/pms/announcements/portal",
                    params={"active_only": "false", "audience": "teachers", "date_ref": "2020-01-01"},
                    headers={"X-Tenant-ID": "11"},
                )
            self.assertEqual(response.status_code, 200)
            self.assertEqual([item["title"] for item in response.json()], ["Aviso alumnos"])
            statement = str(db.execute.call_args.args[0].compile(compile_kwargs={"literal_binds": True}))
            self.assertIn("announcements.tenant_id = 10", statement)
            self.assertIn("announcements.is_active IS true", statement)
            self.assertIn("announcements.audience = 'students'", statement)
            self.assertNotIn("announcements.audience = 'teachers'", statement)
        finally:
            app.dependency_overrides.clear()

    def test_portal_respects_student_dates_and_teacher_two_month_window(self):
        today = date(2026, 8, 15)
        july = SimpleNamespace(start_date=date(2026, 7, 1), end_date=None, created_at=datetime(2026, 7, 1))
        ended = SimpleNamespace(start_date=date(2026, 6, 1), end_date=date(2026, 7, 31), created_at=datetime(2026, 6, 1))
        current = SimpleNamespace(start_date=date(2026, 8, 1), end_date=None, created_at=datetime(2026, 8, 1))
        self.assertFalse(pms_announcements._visible_in_portal(july, "students", today))
        self.assertFalse(pms_announcements._visible_in_portal(ended, "students", today))
        self.assertTrue(pms_announcements._visible_in_portal(current, "students", today))
        self.assertTrue(pms_announcements._visible_in_portal(july, "teachers", today))
        self.assertFalse(pms_announcements._visible_in_portal(ended, "teachers", today))


if __name__ == "__main__":
    unittest.main()
