"""Run: python -m unittest discover -s tests -p test_search_cache.py"""
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('search_cache', Path(__file__).resolve().parents[1] / 'desktop/search_cache.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class SearchCacheFileTests(unittest.TestCase):
    def test_round_trip_clear_and_user_data_isolation(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            user = directory / 'storage.json'
            user.write_text('{"saved":"untouched"}', encoding='utf-8')
            cache = module.SearchCacheFile(str(directory / 'search-cache.json'))
            self.assertIsNone(cache.load())
            self.assertTrue(cache.save('{"cache":"缓存"}'))
            self.assertEqual(cache.load(), '{"cache":"缓存"}')
            self.assertFalse(cache.save('x' * (module.MAX_BYTES + 1)))
            self.assertEqual(cache.load(), '{"cache":"缓存"}')
            self.assertTrue(cache.clear())
            self.assertIsNone(cache.load() or None)
            self.assertEqual(user.read_text(encoding='utf-8'), '{"saved":"untouched"}')

    def test_corrupt_and_oversized_files_are_disposable(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'search-cache.json'
            cache = module.SearchCacheFile(str(path))
            path.write_bytes(b'\xff')
            self.assertIsNone(cache.load())
            path.write_bytes(b'x' * (module.MAX_BYTES + 1))
            self.assertIsNone(cache.load())
            self.assertTrue(cache.save('fresh'))
            self.assertEqual(cache.load(), 'fresh')


if __name__ == '__main__':
    unittest.main()
