import contextlib
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from benchdog import MemoryStore
from benchdog.audit import verify_chain
from benchdog.store_contract import STORE_CONTRACT, WHO, StoreCase


@pytest.mark.parametrize("case", STORE_CONTRACT, ids=lambda case: case.__name__)
def test_memory_store(case: StoreCase) -> None:
    case(MemoryStore())


def test_two_writes_at_the_same_time_do_not_take_the_same_seq() -> None:
    # The store reads the clock after it reads the last entry. Without the lock, the two threads
    # meet there with the same last entry. With the lock, the first thread waits in vain.
    both = threading.Barrier(2)

    def clock() -> float:
        with contextlib.suppress(threading.BrokenBarrierError):
            both.wait(timeout=0.2)
        return 0.0

    def put(key: str) -> None:
        store.write("e", {"kind": "putFlag", "flag": {"key": key}}, WHO)

    store = MemoryStore(clock=clock)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(put, ["a", "b"]))
    log = store.audit_log("e")
    assert [x["seq"] for x in log] == [1, 2]
    assert verify_chain(log) == {"valid": True}
