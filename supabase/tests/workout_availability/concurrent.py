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


def main():
    with session() as observer, ThreadPoolExecutor(max_workers=1) as pool:
        observer.commit()
        observer.autocommit = True
        observer.execute("select visibility_test.check_baseline()")
        assert scalar(observer, "select to_regnamespace('athlete_workout_availability') is not null")

        removal_wins(pool, observer,
                     "select public.archive_workouts(array[visibility_test.id(106)])",
                     "select visibility_test.send_v2(106, 710)", 106)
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

        # The assignment starts active and remains unrevoked. Its clock expires
        # while an already-started direct send is waiting for the row lock.
        # Poll the server clock from the observer to avoid a host clock skew.
        observer.execute("""update public.workout_assignments set revoked_at = null,
                            expires_at = clock_timestamp() + interval '7 seconds'
                            where id = visibility_test.id(201)""")

        def wait_for_expiry():
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if scalar(observer, """select expires_at <= clock_timestamp()
                                       from public.workout_assignments
                                       where id = visibility_test.id(201)"""):
                    return
                time.sleep(0.05)
            raise AssertionError("Fixture assignment did not expire")

        removal_wins(pool, observer,
                     "select 1 from public.workout_assignments where id = visibility_test.id(201) for update",
                     "select visibility_test.send_direct(101, 10)", 101, before_commit=wait_for_expiry)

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
        print("Workout availability concurrency checks passed")


if __name__ == "__main__":
    main()
