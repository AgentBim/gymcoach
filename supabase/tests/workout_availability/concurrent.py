"""Run only against the seeded, isolated PG17 throwaway DB on the RTX 3070."""

import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import psycopg


def scalar(conn, sql, args=()):
    return conn.execute(sql, args).fetchone()[0]


@contextmanager
def session(user=None):
    with psycopg.connect(os.environ["WORKOUT_AVAILABILITY_TEST_DSN"]) as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        conn.execute("SET LOCAL statement_timeout = '15s'")
        if user is not None:
            conn.execute("SET LOCAL ROLE authenticated")
            scalar(conn, """
                select set_config('request.jwt.claims', '{}', true),
                       set_config('request.jwt.claim.sub', visibility_test.id(%s)::text, true)
            """, (user,))
        yield conn


def wait_until_blocked(observer, winner, loser, result):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if result.done():
            raise AssertionError(f"Statement finished before blocking: {result.result()}")
        if scalar(observer, "select %s = any(pg_blocking_pids(%s))",
                  (winner.info.backend_pid, loser.info.backend_pid)):
            return
        time.sleep(0.025)
    raise AssertionError("Expected row or unique-index lock wait was not observed")


def race(pool, observer, winner, loser, sql, args=(), before_commit=None):
    result = pool.submit(scalar, loser, sql, args)
    try:
        wait_until_blocked(observer, winner, loser, result)
        if before_commit is not None:
            before_commit()
    except BaseException:
        winner.rollback()
        raise
    winner.commit()
    return result.result(timeout=15)


def removal_wins(pool, observer, change_sql, send_sql, workout, coach=1, before_commit=None):
    with session(coach) as removal, session(3) as athlete:
        before = scalar(observer, """
            select count(*) from public.workout_feedback where workout_id = visibility_test.id(%s)
        """, (workout,))
        removal.execute(change_sql)
        try:
            race(pool, observer, removal, athlete, send_sql, before_commit=before_commit)
        except psycopg.errors.InsufficientPrivilege as exc:
            assert "row-level security" in str(exc)
            athlete.rollback()
        else:
            raise AssertionError(f"Inserted feedback after removal: {workout}")
        assert scalar(observer, """
            select count(*) from public.workout_feedback where workout_id = visibility_test.id(%s)
        """, (workout,)) == before


def program_races(pool, observer):
    # Each case uses an archived, scheduled workout with no other path.
    # Resave keeps the workout but replaces its program-day row. Delete
    # removes that path and may physically delete a generated workout.
    for index in range(8):
        generated = bool(index & 1)
        deleting = bool(index & 2)
        coach_first = bool(index & 4)
        program, workout, submission = 40 + index, 120 + index, 730 + index
        observer.execute("""
            insert into public.programs (id, coach_id, name)
            values (visibility_test.id(%s), visibility_test.id(1), 'Race program')
        """, (program,))
        observer.execute("""
            update public.athletes set active_program_id = visibility_test.id(%s)
            where id = visibility_test.id(10)
        """, (program,))
        observer.execute("""
            insert into public.workouts (id, coach_id, name, share_token, archived_at,
                                         program_generated, source_program_id)
            values (visibility_test.id(%s), visibility_test.id(1), 'Race workout',
                    visibility_test.token(%s), now(), %s, visibility_test.id(%s))
        """, (workout, workout, generated, program if generated else None))
        observer.execute("""
            insert into public.program_days (program_id, week_number, day_of_week, workout_id)
            values (visibility_test.id(%s), 1, 0, visibility_test.id(%s))
        """, (program, workout))
        observer.execute("""
            insert into public.workout_exercises (id, workout_id, exercise_id, position, sets, reps, rest_seconds)
            values (visibility_test.id(%s + 200), visibility_test.id(%s), visibility_test.id(30), 0, 2, 8, 30)
        """, (workout, workout))
        observer.execute("""
            insert into public.workout_prehab (id, workout_id, exercise_id, position, sets, reps, rest_seconds)
            values (visibility_test.id(%s + 300), visibility_test.id(%s), visibility_test.id(30), 0, 1, 8, 20)
        """, (workout, workout))

        send = "select visibility_test.send_v2(%s, %s)"
        if deleting:
            change = "select public.delete_program(visibility_test.id(%s))"
            change_args = (program,)
        else:
            change = """
                select public.save_program_with_options(visibility_test.id(%s), 'Resaved', null, 1,
                  '[]', jsonb_build_array(jsonb_build_object('week', 1, 'day', 2,
                    'day_type', 'training', 'workout_id', visibility_test.id(%s))),
                  current_date, 'now', 'keep')
            """
            change_args = (program, workout)

        with session(1) as coach, session(3) as athlete:
            if coach_first:
                coach.execute(change, change_args)
            else:
                feedback_id = scalar(athlete, send, (workout, submission))

            # An unrelated athlete must be denied even with the legitimate
            # transaction holding its locks.
            with session(4) as foreign:
                foreign.execute("select visibility_test.reject_sends(%s, 11)", (workout,))
            if coach_first and deleting:
                try:
                    race(pool, observer, coach, athlete, send, (workout, submission))
                except psycopg.errors.InsufficientPrivilege as exc:
                    assert "row-level security" in str(exc)
                    athlete.rollback()
                else:
                    raise AssertionError("New send succeeded after program deletion")
            elif coach_first:
                feedback_id = race(pool, observer, coach, athlete, send, (workout, submission))
                assert feedback_id is not None
            else:
                race(pool, observer, athlete, coach, change, change_args)

        with session(3) as athlete:
            athlete.execute("select visibility_test.check_visibility(%s, %s)", (workout, not deleting))
            if not (coach_first and deleting):
                assert scalar(athlete, send, (workout, submission)) == feedback_id
            if deleting:
                athlete.execute("select visibility_test.reject_sends(%s, 10)", (workout,))

        assert scalar(observer, """
            select exists (select 1 from public.workouts where id = visibility_test.id(%s))
        """, (workout,)) == (not (coach_first and deleting and generated))


def main():
    with session() as observer, ThreadPoolExecutor(max_workers=1) as pool:
        observer.commit()
        observer.autocommit = True
        observer.execute("select visibility_test.check_baseline()")
        assert scalar(observer, "select to_regnamespace('athlete_workout_availability') is not null")

        removal_wins(pool, observer,
                     """select public.assign_workout_roster(visibility_test.id(101),
                            '{}'::uuid[], array[visibility_test.id(10)])""",
                     "select visibility_test.send_legacy(101)", 101)
        removal_wins(pool, observer,
                     "delete from public.athlete_day_overrides where workout_id = visibility_test.id(105)",
                     "select visibility_test.send_direct(105, 10)", 105)
        removal_wins(pool, observer,
                     "delete from public.program_days where workout_id = visibility_test.id(104)",
                     "select visibility_test.send_v2(104, 711)", 104)

        with session(1) as coach, session(3) as athlete:
            # Use the server clock and start the deadline after connecting.
            observer.execute("""update public.workout_assignments set revoked_at = null,
                                expires_at = clock_timestamp() + interval '750 milliseconds'
                                where id = visibility_test.id(201)""")
            coach.execute("select 1 from public.workout_assignments where id = visibility_test.id(201) for update")

            def wait_for_expiry():
                deadline = time.monotonic() + 1
                while time.monotonic() < deadline:
                    if scalar(observer, """select expires_at <= clock_timestamp()
                                            from public.workout_assignments
                                            where id = visibility_test.id(201)"""):
                        return
                    time.sleep(0.025)
                raise AssertionError("Assignment did not expire before the lock timeout")

            try:
                race(pool, observer, coach, athlete, "select visibility_test.send_direct(101, 10)",
                     before_commit=wait_for_expiry)
            except psycopg.errors.InsufficientPrivilege:
                athlete.rollback()
            else:
                raise AssertionError("Assignment expired while waiting, but send succeeded")

        with session(1) as coach, session(3) as athlete:
            coach.execute("select 1 from public.programs where id = visibility_test.id(20) for update")
            send = pool.submit(scalar, athlete, "select visibility_test.send_v2(106, 710)")
            wait_until_blocked(observer, coach, athlete, send)
            try:
                send.result(timeout=5)
            except psycopg.errors.LockNotAvailable:
                athlete.rollback()
            else:
                raise AssertionError("Feedback guard should time out while the coach holds the program lock")

        with session(3) as first, session(3) as second:
            feedback_id = scalar(first, "select visibility_test.send_v2(107, 712)")
            assert race(pool, observer, first, second,
                        "select visibility_test.send_v2(107, 712)") == feedback_id
        assert scalar(observer, """
            select count(*) from public.workout_feedback where submission_id = visibility_test.id(712)
        """) == 1

        # Reversed order: the send takes the access lock first. Archive waits
        # and the committed completion becomes history.
        with session(3) as athlete, session(1) as coach:
            feedback_id = scalar(athlete, "select visibility_test.send_v2(107, 713)")
            assert race(pool, observer, athlete, coach,
                        "select public.archive_workouts(array[visibility_test.id(107)])") == 1
        with session(3) as athlete:
            assert scalar(athlete, "select visibility_test.send_v2(107, 713)") == feedback_id
            athlete.execute("select visibility_test.check_visibility(107, false)")
            athlete.execute("select visibility_test.reject_sends(107, 10)")
        program_races(pool, observer)
        print("Workout availability concurrency checks passed")


if __name__ == "__main__":
    main()
