"""Simulated ES futures & options market for the PRISMS desk."""
import threading

from .sim import ESSim

_SIM: ESSim | None = None
_LOCK = threading.Lock()


def get_sim(start: bool = True) -> ESSim:
    """Process-wide simulator (lazily created, warmed up and started)."""
    global _SIM
    with _LOCK:
        if _SIM is None:
            _SIM = ESSim()
            if start:
                _SIM.start()
        return _SIM
