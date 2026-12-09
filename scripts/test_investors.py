#!/usr/bin/env python3
"""Focused directory and scoring regression tests without third-party dependencies."""
import copy
import importlib.util
from decimal import Decimal
import json
from pathlib import Path
import shutil
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location("validate_and_build", Path(__file__).with_name("validate_and_build.py"))
catalog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(catalog)


class InvestorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(__file__).resolve().parent.parent
        cls.record = catalog.load_yaml(cls.root / "data/investors/access-venture-partners.yaml")
        cls.tracks = json.loads((cls.root / "rubric/tracks.json").read_text())

    def test_catalog_build_and_schema(self):
        self.assertGreaterEqual(catalog.build(self.root, check=True), 40)
        self.assertEqual(catalog.validate_investor(self.record, 'access-venture-partners.yaml'), 'accessvp.com')
        for field, bad in [('investor_type', 'unknown'), ('stages', ['late']), ('check_size', 'unsupported'),
                           ('aum_range', 'unsupported'), ('description', 'Bad 3-year claim.')]:
            with self.subTest(field=field):
                record = copy.deepcopy(self.record)
                record[field] = bad
                with self.assertRaises(ValueError):
                    catalog.validate_investor(record, 'access-venture-partners.yaml')

    def test_locked_region_slugs(self):
        expected = {'photon-mountain', 'space-peak', 'fusion-canyon', 'genome-basin', 'aero-plateau', 'therma-mesa', 'elsewhere'}
        self.assertEqual(catalog.REGION_SLUGS, expected)
        for slug in sorted(expected):
            with self.subTest(region=slug):
                record = copy.deepcopy(self.record)
                record['region'] = slug
                self.assertEqual(catalog.validate_investor(record, 'access-venture-partners.yaml'), 'accessvp.com')
        for bad in ('front-range', '', ['photon-mountain']):
            with self.subTest(region=bad):
                record = copy.deepcopy(self.record)
                record['region'] = bad
                with self.assertRaises(ValueError):
                    catalog.validate_investor(record, 'access-venture-partners.yaml')

    def test_aggregators_and_official_domain_only(self):
        for host in catalog.AGGREGATORS:
            with self.subTest(host=host):
                record = copy.deepcopy(self.record)
                record['sources'] = ['https://research.' + host + '/firm']
                with self.assertRaises(ValueError):
                    catalog.validate_investor(record, 'access-venture-partners.yaml')
        record = copy.deepcopy(self.record)
        record['sources'] = ['https://some-other-firm.invalid/']
        with self.assertRaises(ValueError):
            catalog.validate_investor(record, 'access-venture-partners.yaml')
        with self.assertRaises(ValueError):
            catalog.first_party_host('http://www.accessvp.com/')

    def test_duplicate_website_host(self):
        normalized = catalog.first_party_host('https://www.accessvp.com/another-page')
        self.assertEqual(normalized, catalog.first_party_host(self.record['website']))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            shutil.copytree(self.root / 'data', root / 'data')
            shutil.copytree(self.root / 'rubric', root / 'rubric')
            record = root / 'data/investors/ai-capital.yaml'
            text = record.read_text().replace('https://www.ai.vc/', 'https://accessvp.com/another-page')
            record.write_text(text)
            with self.assertRaisesRegex(ValueError, 'duplicate investor website'):
                catalog.build(root, check=True)

    def test_colorado_only_capital_metadata(self):
        catalog.validate_tracks(self.tracks)
        capital = self.tracks['tracks'][0]
        self.assertEqual(capital['window_years'], 3)
        self.assertIn('out-of-state investments are excluded', capital['headquarters_rule'])
        self.assertEqual(capital['raw_deal_sheets_purge_days_after_publish'], 90)
        altered = copy.deepcopy(self.tracks)
        altered['tracks'][0]['headquarters_rule'] = 'All investments qualify.'
        with self.assertRaises(ValueError):
            catalog.validate_tracks(altered)

    def test_seven_weights_exact(self):
        fan = self.tracks['tracks'][1]
        self.assertEqual(len(fan['criteria']), 7)
        self.assertEqual(sum((Decimal(str(c['weight'])) for c in fan['criteria']), Decimal(0)), Decimal('1.00'))
        altered = copy.deepcopy(self.tracks)
        altered['tracks'][1]['criteria'][0]['weight'] = 0.21
        with self.assertRaises(ValueError):
            catalog.validate_tracks(altered)

    def test_bayesian_smoothing_and_minimum(self):
        self.assertEqual(catalog.bayesian_score([]), 3)
        self.assertEqual(catalog.bayesian_score([5] * 10), 4)
        self.assertLess(catalog.bayesian_score([5] * 9), 4)
        self.assertEqual(self.tracks['tracks'][1]['min_verified_ratings'], 10)
        with self.assertRaises(ValueError):
            catalog.bayesian_score([6])
        perfect = {key: 5 for key in catalog.CRITERIA}
        self.assertIsNone(catalog.eligible_fan_score([perfect] * 9, self.tracks))
        self.assertEqual(catalog.eligible_fan_score([perfect] * 10, self.tracks), 4)
        altered = dict(perfect, founder_friendliness=1)
        self.assertAlmostEqual(catalog.eligible_fan_score([altered] * 10, self.tracks), 3.6)

    def test_initial_directory_cannot_publish_ranks(self):
        records = {p.stem: catalog.load_yaml(p) for p in (self.root / 'data/investors').glob('*.yaml')}
        edition = catalog.load_yaml(self.root / 'data/editions/2026-directory.yaml')
        catalog.validate_edition(edition, records)
        edition['entries'][0]['rank'] = 1
        with self.assertRaises(ValueError):
            catalog.validate_edition(edition, records)


if __name__ == '__main__':
    unittest.main(verbosity=2)
