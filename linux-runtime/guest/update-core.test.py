import hashlib
import importlib.util
import json
import lzma
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('guest_core', Path(__file__).resolve().parents[2] / 'scripts/update-linux-guest-core.py')
guest_core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guest_core)


class CoreUpdateInputs(unittest.TestCase):
    def test_full_core_inventory_and_optional_maps_are_verified(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            records = {}
            for relative in sorted(guest_core.REQUIRED | {'server-main.js.map'}):
                file = root / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(relative.encode())
                records[relative] = {'sha256': guest_core.sha(file), 'bytes': file.stat().st_size, 'runtime': not relative.endswith('.map')}
            provenance = {'capabilities': {'localProcessHost': True}, 'files': records}
            provenance['editorCoreSha256'] = hashlib.sha256(''.join(f'{name}\t{records[name]["sha256"]}\t{records[name]["bytes"]}\n' for name in sorted(records) if records[name]['runtime']).encode()).hexdigest()
            self.assertEqual(len(guest_core.core_inventory(root, provenance, False)), len(records))
            self.assertNotIn('server-main.js.map', guest_core.core_inventory(root, provenance, True))
            (root / 'nls.messages.js').write_text('modified after build')
            with self.assertRaisesRegex(RuntimeError, 'changed after'):
                guest_core.core_inventory(root, provenance, False)

    def test_incomplete_core_and_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            provenance = {'capabilities': {'localProcessHost': True}, 'files': {}}
            with self.assertRaisesRegex(RuntimeError, 'incomplete'):
                guest_core.core_inventory(root, provenance, False)
            (root / 'untrusted-link').symlink_to('/outside-core')
            with self.assertRaisesRegex(RuntimeError, 'symlinks'):
                guest_core.core_inventory(root, provenance, False)

    def test_seed_decode_preserves_logical_bytes_and_refuses_hash_mismatch(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            data = b'filesystem header' + bytes(4 * 1024 * 1024) + b'last block'
            compressed, decoded = root / 'base.xz', root / 'base.ext4'
            compressed.write_bytes(lzma.compress(data))
            before = compressed.read_bytes()
            guest_core.unpack_seed(compressed, decoded, len(data), hashlib.sha256(data).hexdigest())
            self.assertEqual(decoded.read_bytes(), data)
            self.assertEqual(compressed.read_bytes(), before)
            with self.assertRaisesRegex(RuntimeError, 'immutable manifest'):
                guest_core.unpack_seed(compressed, root / 'rejected.ext4', len(data), '0' * 64)
            self.assertFalse((root / 'rejected.ext4').exists())


if __name__ == '__main__':
    unittest.main()
