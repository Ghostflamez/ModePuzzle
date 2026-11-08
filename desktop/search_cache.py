"""Disposable bounded cache, isolated from storage.json and save backups."""
from __future__ import annotations

import os
import threading

MAX_BYTES = 4 * 1024 * 1024


class SearchCacheFile:
    def __init__(self, path: str):
        self.path = path
        self.lock = threading.Lock()

    def load(self):
        try:
            with self.lock, open(self.path, 'rb') as stream:
                raw = stream.read(MAX_BYTES + 1)
            return raw.decode('utf-8') if len(raw) <= MAX_BYTES else None
        except (OSError, UnicodeError):
            return None

    def save(self, raw):
        if not isinstance(raw, str):
            return False
        data = raw.encode('utf-8')
        if len(data) > MAX_BYTES:
            return False
        try:
            with self.lock:
                os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
                with open(self.path + '.tmp', 'wb') as stream:
                    stream.write(data)
                os.replace(self.path + '.tmp', self.path)
            return True
        except OSError:
            return False

    def clear(self):
        try:
            with self.lock:
                # Atomic empty snapshot also discards a failed write's temp data.
                with open(self.path + '.tmp', 'wb') as stream:
                    stream.write(b'')
                os.replace(self.path + '.tmp', self.path)
            return True
        except FileNotFoundError:
            return True
        except OSError:
            return False
