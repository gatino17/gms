import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from jose import jwt

from app.core import security
from app.core.config import settings
from app.pms.deps import get_current_user
from app.routers.auth import login_access_token


class _Result:
    def __init__(self, value):
        self.value = value

    def scalars(self):
        return self

    def first(self):
        return self.value


class AdminTokenBoundaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_admin_login_issues_role_and_session_id(self):
        user = SimpleNamespace(
            id=1,
            email="admin@example.com",
            hashed_password="hash",
            full_name="Admin",
            role="admin",
            is_active=True,
            is_superuser=True,
            tenant_id=None,
        )
        db = SimpleNamespace(
            execute=AsyncMock(side_effect=[_Result(user), None]),
            add=lambda session: None,
            commit=AsyncMock(),
        )
        request = SimpleNamespace(headers={}, client=None)
        form = SimpleNamespace(username=user.email, password="password")
        with patch.object(security, "verify_password", return_value=True):
            result = await login_access_token(request=request, db=db, form_data=form)
        claims = jwt.decode(
            result["access_token"], settings.secret_key, algorithms=[settings.algorithm]
        )
        self.assertEqual(claims["role"], "admin")
        self.assertEqual(claims["sub"], "1")
        self.assertTrue(claims["jti"])
        db.commit.assert_awaited_once()

    async def test_student_and_teacher_tokens_cannot_resolve_colliding_admin_id(self):
        for role in ("student", "teacher"):
            with self.subTest(role=role):
                token = security.create_access_token(
                    1, extra={"role": role, "tenant_id": 10}
                )
                db = SimpleNamespace(execute=AsyncMock())
                with self.assertRaises(HTTPException) as error:
                    await get_current_user(db=db, token=token)
                self.assertEqual(error.exception.status_code, 403)
                db.execute.assert_not_awaited()

    async def test_admin_token_requires_session(self):
        token = security.create_access_token(1, extra={"role": "admin", "tenant_id": 10})
        db = SimpleNamespace(execute=AsyncMock())
        with self.assertRaises(HTTPException) as error:
            await get_current_user(db=db, token=token)
        self.assertEqual(error.exception.status_code, 401)
        db.execute.assert_not_awaited()

    async def test_admin_token_must_match_session_user_and_tenant(self):
        for session_user_id, session_tenant_id in ((2, 10), (1, 11)):
            with self.subTest(user_id=session_user_id, tenant_id=session_tenant_id):
                token = security.create_access_token(
                    1, extra={"role": "admin", "tenant_id": 10, "jti": "session-id"}
                )
                session = SimpleNamespace(
                    user_id=session_user_id,
                    tenant_id=session_tenant_id,
                    revoked_at=None,
                    expires_at=datetime.utcnow() + timedelta(hours=1),
                )
                db = SimpleNamespace(execute=AsyncMock(return_value=_Result(session)))
                with self.assertRaises(HTTPException) as error:
                    await get_current_user(db=db, token=token)
                self.assertEqual(error.exception.status_code, 401)
                db.execute.assert_awaited_once()

    async def test_valid_admin_session_resolves_user(self):
        token = security.create_access_token(
            1, extra={"role": "admin", "tenant_id": 10, "jti": "session-id"}
        )
        session = SimpleNamespace(
            user_id=1,
            tenant_id=10,
            revoked_at=None,
            expires_at=datetime.utcnow() + timedelta(hours=1),
        )
        user = SimpleNamespace(id=1, role="admin", tenant_id=10, is_active=True)
        db = SimpleNamespace(execute=AsyncMock(side_effect=[_Result(session), _Result(user)]))
        self.assertIs(await get_current_user(db=db, token=token), user)
        self.assertEqual(db.execute.await_count, 2)


if __name__ == "__main__":
    unittest.main()
