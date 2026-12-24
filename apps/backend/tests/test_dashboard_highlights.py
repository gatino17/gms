import unittest
from datetime import date, datetime, timedelta
from types import SimpleNamespace

from app.routers.pms_dashboard import _highlighted_students
from app.routers.pms_students import _student_highlight_progress


class _Result:
    def __init__(self, rows):
        self.rows = rows

    def scalars(self):
        return self

    def all(self):
        return self.rows


class _Database:
    def __init__(self, *results):
        self.results = iter(results)
        self.statements = []

    async def execute(self, statement):
        self.statements.append(statement)
        return _Result(next(self.results))


def _student(student_id):
    return SimpleNamespace(id=student_id, first_name="Ana", last_name="Prueba", photo_url=None, joined_at=date(2026, 1, 1))


def _course(course_id, day_of_week):
    return SimpleNamespace(
        id=course_id,
        day_of_week=day_of_week,
        day_of_week_2=None,
        day_of_week_3=None,
        day_of_week_4=None,
        day_of_week_5=None,
        total_classes=None,
    )


class DashboardHighlightTests(unittest.IsolatedAsyncioTestCase):
    async def test_full_list_is_available_beyond_five_preview_rows(self):
        today = date(2026, 8, 30)
        course = _course(20, 0)
        students = [_student(student_id) for student_id in range(1, 7)]
        payments = [
            (student_id, 20, date(2026, month, 1), date(2026, month, 28), course)
            for student_id in range(1, 7)
            for month in (5, 6, 7)
        ]
        enrollments = [(student_id, 20) for student_id in range(1, 7)]

        preview = await _highlighted_students(_Database(students, payments, enrollments, []), 10, today)
        complete = await _highlighted_students(_Database(students, payments, enrollments, []), 10, today, limit=None)

        self.assertEqual(preview["total"], 6)
        self.assertEqual(len(preview["items"]), 5)
        self.assertEqual(complete["total"], 6)
        self.assertEqual(len(complete["items"]), 6)

    async def test_three_paid_months_show_even_with_low_attendance(self):
        today = date(2026, 8, 30)
        course = _course(20, 0)
        payments = [
            (1, 20, date(2026, month, 1), date(2026, month, 31 if month == 8 else 28), course)
            for month in (5, 6, 7, 8)
        ]
        payments.append((1, 21, date(2026, 7, 1), date(2026, 7, 28), _course(21, 2)))
        db = _Database(
            [_student(1), _student(2)],
            payments,
            [(1, 20)],
            [(1, 20, datetime(2026, 7, 6, 19, 0))],
        )

        result = await _highlighted_students(db, 10, today)

        self.assertEqual(result["total"], 1)
        self.assertEqual(result["by_tier"], {"3": 1, "6": 0, "12": 0})
        student = result["items"][0]
        self.assertEqual(student["months_paid"], 3)
        self.assertEqual(student["tier_months"], 3)
        self.assertLess(student["attendance_rate"], 90)
        self.assertEqual(student["payment_status"], "Al dia")

    async def test_twelve_months_count_in_all_tiers_even_if_payment_now_pending(self):
        today = date(2026, 12, 31)
        course = _course(20, 0)
        payments = [
            (1, 20, date(2026, month, 1), date(2026, month, 28), course)
            for month in range(1, 13)
        ]
        db = _Database([_student(1)], payments, [(1, 20)], [])

        result = await _highlighted_students(db, 10, today)

        self.assertEqual(result["by_tier"], {"3": 1, "6": 1, "12": 1})
        self.assertEqual(result["items"][0]["tier_months"], 12)
        self.assertEqual(result["items"][0]["payment_status"], "Pendiente")
        self.assertEqual(result["items"][0]["attendance_rate"], 0)


class StudentHighlightProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_three_completed_months_are_first_portal_tier(self):
        today = date(2026, 4, 30)
        course = _course(20, 0)
        enrollment = SimpleNamespace(is_active=True, start_date=date(2026, 1, 1), end_date=today)
        paid_periods = [
            (20, date(2026, month, 1), date(2026, month, 28))
            for month in (1, 2, 3)
        ]
        attendance = []
        current = date(2026, 1, 5)
        while current <= today:
            attendance.append((20, datetime.combine(current, datetime.min.time())))
            current += timedelta(days=7)
        db = _Database(paid_periods, attendance)

        result = await _student_highlight_progress(db, 10, _student(1), [(enrollment, course)], today)

        self.assertEqual(result["months_completed"], 3)
        self.assertEqual(result["current_tier_months"], 3)
        self.assertEqual(result["next_tier_months"], 6)
        self.assertEqual(result["celebration_title"], "Constancia 3M lograda")
        self.assertEqual(result["celebration_key"], "highlight-3m-achieved")

    async def test_paid_months_without_attendance_do_not_claim_portal_goal(self):
        today = date(2026, 4, 30)
        course = _course(20, 0)
        enrollment = SimpleNamespace(is_active=True, start_date=date(2026, 1, 1), end_date=today)
        paid_periods = [
            (20, date(2026, month, 1), date(2026, month, 28))
            for month in (1, 2, 3)
        ]
        db = _Database(paid_periods, [])

        result = await _student_highlight_progress(db, 10, _student(1), [(enrollment, course)], today)

        self.assertEqual(result["months_completed"], 3)
        self.assertIsNone(result["current_tier_months"])
        self.assertEqual(result["target_tier_months"], 3)
        self.assertEqual(result["celebration_title"], "Tres meses completados")
        self.assertEqual(result["celebration_key"], "highlight-3m")
