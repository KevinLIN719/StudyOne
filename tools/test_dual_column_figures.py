"""Geometry regressions; generated PDFs are temporary, local sources read-only."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import figure
import figure_catalogue as catalogue
import figure_isolation as isolation

pdf = catalogue.m1_parse.pymupdf


def fixture(path, *, columns=True, spanning=False, short=False, header=True,
            multipart=False, repeat=True):
    with pdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        if header:
            page.insert_text((260, 63), 'Running title', fontsize=9)
        if spanning and not multipart:
            page.draw_rect((50, 75, 550, 200))
        else:
            # Gutter at x=240, deliberately far from the page midpoint.
            page.draw_rect((45, 75, 230, 200))
            page.draw_rect((250, 75, 555, 200))
        if spanning:
            text = ('Figure 5. A spanning chart.' if short else
                    'Figure 5. Both panels belong to the same spanning figure with a shared caption.')
            page.insert_text((45, 225), text, fontsize=9)
        else:
            page.insert_text((45, 225), 'Figure 5. Left chart.', fontsize=9)
            if columns:
                page.insert_text((250, 225), 'Figure 7. Right chart.', fontsize=9)
        text = 'The measured observations establish repeated body text alignment.'
        for y in (420, 444, 468, 492, 516):
            for x0, x1 in ([(45, 230), (250, 555)] if columns else [(45, 555)]):
                size = (x1 - x0) / pdf.get_text_length(text, fontsize=1)
                page.insert_text((x0, y), text, fontsize=size)
        if header and repeat:
            doc.new_page(width=600, height=800).insert_text((260, 63), 'Running title', fontsize=9)
        doc.save(path)


def absolute(item):
    return pdf.Rect([v * (600 if i % 2 == 0 else 800)
                     for i, v in enumerate(item['regions'][0]['bounds'])])


class DualColumnFigures(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'geometry.pdf'

    def items(self, **options):
        fixture(self.path, **options)
        return catalogue.catalogue(self.path, {}, page_no=1)

    def test_same_level_figures_cluster_independently_at_observed_gutter(self):
        items = self.items()
        self.assertEqual([i['number'] for i in items], ['5', '7'])
        left, right = map(absolute, items)
        self.assertLess(left.x1, 240)
        self.assertGreater(right.x0, 240)
        self.assertLessEqual(left.x0, 45)
        self.assertGreaterEqual(right.x1, 555)
        self.assertGreaterEqual(left.y1, 200)
        self.assertGreaterEqual(right.y1, 200)
        with pdf.open(self.path) as doc:
            gutter = isolation.two_column_gutter(doc[0], catalogue._text_blocks(doc[0]))
            self.assertAlmostEqual(gutter[0], 230, delta=1)
            self.assertAlmostEqual(gutter[1], 250, delta=1)

    def test_repeated_header_is_removed_before_label_absorption(self):
        items = self.items()
        with pdf.open(self.path) as doc:
            raw = catalogue.m1_parse._absorb_labels(
                doc[0], catalogue.m1_parse._figure_regions_grid(doc[0]))
            self.assertLess(min(r[1] for r in raw), 65)
        for item in items:
            self.assertGreaterEqual(absolute(item).y0, 74)

    def test_independent_captions_scope_row_without_two_column_body(self):
        # A single-column paper can place two plots side by side. Header-only
        # cleanup must not merge their source primitives into one verified box.
        fixture(self.path)
        with patch.object(isolation, 'two_column_gutter', return_value=None):
            items = catalogue.catalogue(self.path, {}, page_no=1)
        left, right = map(absolute, items)
        self.assertLess(left.x1, right.x0)
        self.assertLessEqual(left.x0, 45)
        self.assertGreaterEqual(right.x1, 555)

    def test_nonrepeated_panel_title_is_retained(self):
        items = self.items(repeat=False)
        self.assertLess(absolute(items[1]).y0, 65)

    def test_full_width_caption_keeps_spanning_multipart_figure(self):
        items = self.items(spanning=True, multipart=True)
        self.assertEqual(len(items), 1)
        box = absolute(items[0])
        self.assertLessEqual(box.x0, 45)
        self.assertGreaterEqual(box.x1, 555)
        self.assertGreaterEqual(box.y0, 74)

    def test_native_spanning_graphic_with_short_left_caption(self):
        items = self.items(spanning=True, short=True)
        self.assertEqual(len(items), 1)
        self.assertGreaterEqual(absolute(items[0]).x1, 550)
        self.assertLessEqual(absolute(items[0]).x0, 50)

    def test_single_column_multipart_figure_is_not_cut_in_half(self):
        items = self.items(columns=False, header=False)
        with pdf.open(self.path) as doc:
            self.assertIsNone(isolation.two_column_gutter(doc[0], catalogue._text_blocks(doc[0])))
        self.assertEqual(len(items), 1)
        self.assertGreaterEqual(absolute(items[0]).x1, 555)

    def test_short_labels_alone_do_not_establish_columns(self):
        with pdf.open() as doc:
            page = doc.new_page(width=600, height=800)
            for y in (100, 130, 160, 190):
                page.insert_text((45, y), 'Left label')
                page.insert_text((250, y), 'Right label')
            self.assertIsNone(isolation.two_column_gutter(page, catalogue._text_blocks(page)))

    def test_legacy_crosscolumn_regions_are_replaced_without_mutating_parse(self):
        native = self.items()
        parsed = {'paras': [{'kind': 'caption', 'page': 1, 'text': i['caption'],
                             'rects': [{'page': 1, 'bbox': [45, 210, 555, 230]}],
                             'figure_rects': [{'page': 1, 'bbox': [45, 50, 555, 235]}]}
                            for i in native]}
        before = copy.deepcopy(parsed)
        items = catalogue.catalogue(self.path, parsed, page_no=1)
        self.assertEqual(parsed, before)
        self.assertEqual([i['idx'] for i in items], [0, 1])
        self.assertLess(absolute(items[0]).x1, 240)
        self.assertGreater(absolute(items[1]).x0, 240)

    def test_indexed_explanation_refines_stale_auto_crop_but_preserves_manual(self):
        item = self.items()[0]
        response = dict(reading='Read', observations='Observed', claim='Claim', limits='Unknown', sources=[])
        for manual in (False, True):
            with self.subTest(manual=manual), \
                 patch.object(figure.llm, 'vision_config', return_value={'key': 'fake', 'model': 'fake'}), \
                 patch.object(figure, 'request_explanation', return_value=(response, {}, 1)), \
                 patch.object(figure.figure_check, 'complete', return_value=(response, {'kept': True}, {})), \
                 patch.object(figure.m1_parse.pymupdf.Page, 'get_pixmap', autospec=True,
                              wraps=None) as render:
                render.return_value.tobytes.return_value = b'fake-image'
                bounds = [0, 0, 1, .35]
                result = figure.explain(self.path, {}, {'page': 1, 'bounds': bounds,
                    'manual': manual, 'context': {'item_id': item['id']}})
                clip = render.call_args.kwargs['clip']
                if manual:
                    self.assertEqual(result['record']['bounds'], bounds)
                    self.assertEqual(clip.x1, 600)
                else:
                    self.assertLess(result['record']['bounds'][2], .4)
                    self.assertLess(clip.x1, 240)
                    self.assertGreater(clip.y0, 65)


WORLD_MODELS = Path(__file__).resolve().parents[1] / 'papers/imported/World Models.pdf'


@unittest.skipUnless(WORLD_MODELS.is_file(), 'Optional local World Models PDF unavailable')
class LocalWorldModels(unittest.TestCase):
    def test_page_three_figures_five_and_seven_are_separate_without_header(self):
        before = WORLD_MODELS.stat()
        items = catalogue.catalogue(WORLD_MODELS, {}, page_no=3)
        figures = {i['number']: i for i in items}
        self.assertEqual(set(figures), {'5', '6', '7', '8'})
        with pdf.open(WORLD_MODELS) as doc:
            page = doc[2]
            boxes = {n: pdf.Rect([v * (page.rect.width if k % 2 == 0 else page.rect.height)
                                 for k, v in enumerate(figures[n]['regions'][0]['bounds'])])
                     for n in ('5', '7')}
            self.assertLess(boxes['5'].x1, 299)
            self.assertGreater(boxes['7'].x0, 299)
            for box in boxes.values():
                self.assertGreater(box.y0, 60)
                self.assertNotIn('World Models', page.get_textbox(box))
            self.assertIn('Encoder', page.get_textbox(boxes['5']))
            self.assertGreater(boxes['7'].height, 100)
        after = WORLD_MODELS.stat()
        self.assertEqual((before.st_size, before.st_mtime_ns), (after.st_size, after.st_mtime_ns))


if __name__ == '__main__':
    unittest.main()
