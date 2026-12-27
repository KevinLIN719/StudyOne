import re
from statistics import median

import m1_parse

Rect = m1_parse.pymupdf.Rect


def two_column_gutter(page, blocks):
    """Require repeated, vertically paired text edges, not a page midpoint.

    Short plot labels and captions alone cannot establish a document layout.
    Full-width lines may coexist with columns (headings and spanning figures).
    """
    width = page.rect.width
    def substantial(line):
        text = ''.join(s['text'] for s in line['spans']).strip()
        return len(text) + len(re.findall(r'[\u4e00-\u9fff]', text)) >= 40

    lines = [Rect(line['bbox']) for block in blocks for line in block['lines']
             if substantial(line)
             and .23 * width <= Rect(line['bbox']).width <= .60 * width]
    pairs = [(a, b) for a in lines for b in lines
             if 8 <= b.x0 - a.x1 <= .12 * width
             and a.x0 < .4 * width and b.x1 > .6 * width]
    for a, b in pairs:
        aligned = [(l, r) for l, r in pairs
                   if abs(l.x1 - a.x1) <= 8 and abs(r.x0 - b.x0) <= 8]
        # Separate rows prevent one caption/label pair from voting repeatedly.
        if (len({round(l.y0 / 16) for l, _ in aligned}) >= 3
                and len({round(r.y0 / 16) for _, r in aligned}) >= 3
                and min(max(l.y0 for l, _ in aligned), max(r.y0 for _, r in aligned))
                    - max(min(l.y0 for l, _ in aligned), min(r.y0 for _, r in aligned)) >= 64):
            left = median(l.x1 for l, _ in aligned)
            right = median(r.x0 for _, r in aligned)
            crossing = [r for r in lines if r.x0 < left - 12 and r.x1 > right + 12]
            if len(crossing) < min(len({tuple(l) for l, _ in aligned}),
                                   len({tuple(r) for _, r in aligned})):
                return left, right
    return None


def running_headers(page, blocks):
    """Recognize repeated margin text using neighboring pages, read-only."""
    def key(text):
        return re.sub(r'\d+|\s+', '', text).casefold()

    candidates = []
    for block in blocks:
        for line in block['lines']:
            box = Rect(line['bbox'])
            text = ''.join(s['text'] for s in line['spans']).strip()
            if text and len(text) <= 100 and (box.y1 < page.rect.height * .10
                                              or box.y0 > page.rect.height * .92):
                candidates.append((box, key(text)))
    if not candidates or page.parent is None:
        return []
    found = []
    for n in range(max(0, page.number - 2), min(len(page.parent), page.number + 3)):
        if n == page.number:
            continue
        for block in page.parent[n].get_text('dict').get('blocks', []):
            for line in block.get('lines', []):
                box = Rect(line['bbox'])
                text = key(''.join(s['text'] for s in line['spans']).strip())
                for candidate, value in candidates:
                    if (value and value == text and abs(box.y0 - candidate.y0) < 5
                            and abs(box.x0 - candidate.x0) < 12):
                        found.append(candidate)
    return found


class FigurePage:
    """A geometry-only view; no clipping of crossing source primitives."""
    def __init__(self, page, lane, headers):
        self.page, self.lane, self.headers = page, lane, headers

    def __getattr__(self, name):
        return getattr(self.page, name)

    def accepts(self, box):
        r = Rect(box)
        return (self.lane[0] <= r.x0 and r.x1 <= self.lane[1]
                and not any((r & h).get_area() >= r.get_area() * .8
                            for h in self.headers if r.get_area() > 0))

    def get_drawings(self):
        return [d for d in self.page.get_drawings() if self.accepts(d['rect'])]

    def get_image_info(self):
        return [i for i in self.page.get_image_info() if self.accepts(i['bbox'])]

    def get_text(self, kind='text', **kwargs):
        result = self.page.get_text(kind, **kwargs)
        if kind == 'blocks':
            return [b for b in result if self.accepts(b[:4])]
        if kind == 'dict':
            blocks = []
            for block in result['blocks']:
                lines = [l for l in block.get('lines', []) if self.accepts(l['bbox'])]
                if lines:
                    box = Rect(lines[0]['bbox'])
                    for line in lines[1:]:
                        box |= Rect(line['bbox'])
                    blocks.append({**block, 'lines': lines, 'bbox': list(box)})
            return {**result, 'blocks': blocks}
        return result


def figure_page(page, caption, captions, blocks):
    gutter = two_column_gutter(page, blocks)
    if gutter is None:
        # Single-column papers can still have two independently captioned plots
        # on one row. Their caption gap scopes this row, not the whole document.
        cap = Rect(caption['bbox'])
        for other in captions:
            if other is caption or not re.match(r'^\s*(?:Fig(?:ure)?\.?|图)\s*\d', other['text'], re.I):
                continue
            peer = Rect(other['bbox'])
            if abs(cap.y0 - peer.y0) > max(8, min(cap.height, peer.height) * .5):
                continue
            left, right = sorted((cap, peer), key=lambda r: r.x0)
            if (8 <= right.x0 - left.x1 <= page.rect.width * .30
                    and max(left.width, right.width) <= page.rect.width * .55):
                # Short captions do not reveal the actual plot widths. Prefer
                # nearby separate native image/path edges when available.
                graphics = [Rect(i['bbox']) for i in page.get_image_info()]
                graphics += [Rect(d['rect']) for d in page.get_drawings()]
                graphics = [r for r in graphics if r.width >= 20 and r.height >= 15
                            and 0 <= cap.y0 - r.y1 <= 80]
                lhs = [r.x1 for r in graphics if r.x0 <= left.x0 + 8 and r.x1 < right.x0]
                rhs = [r.x0 for r in graphics if r.x1 >= right.x1 - 8 and r.x0 > left.x1]
                gutter = (max([left.x1, *lhs]), min([right.x0, *rhs]))
                if gutter[1] - gutter[0] < 8:
                    gutter = None
                break
    headers = running_headers(page, blocks)
    lane = (0, page.rect.width)
    if gutter:
        cap = Rect(caption['bbox'])
        left, right = gutter
        middle = (left + right) / 2
        spanning = cap.x0 < left - 4 and cap.x1 > right + 4
        # A native graphic crossing the gutter is positive spanning evidence.
        # Nearby independent captions take precedence over a shared background.
        for box in ([i['bbox'] for i in page.get_image_info()]
                    + [d['rect'] for d in page.get_drawings()]):
            r = Rect(box)
            gap = max(cap.y0 - r.y1, r.y0 - cap.y1, 0)
            if (r.x0 < left - 20 and r.x1 > right + 20 and r.height > 25
                    and r.height < page.rect.height * .8 and gap <= 40
                    and not any(c is not caption and
                                max(Rect(c['bbox']).y0-r.y1, r.y0-Rect(c['bbox']).y1, 0) <= gap + 10
                                for c in captions)):
                spanning = True
        if not spanning:
            if cap.x1 <= right + 4:
                lane = (0, middle)
            elif cap.x0 >= left - 4:
                lane = (middle, page.rect.width)
    if lane == (0, page.rect.width) and not headers:
        return page, False
    return FigurePage(page, lane, headers), lane != (0, page.rect.width)


def tiles(images, cap):
    nearby = sorted(
        (
            r
            for r in images
            if 2 <= cap.y0 - r.y1 <= 20
            and r.height >= 16
            and r.x0 >= cap.x0 - 6
            and r.x1 <= cap.x1 + 6
        ),
        key=lambda r: r.x0,
    )
    if not nearby:
        return None
    box = Rect(nearby[0])
    for r in nearby[1:]:
        if (
            abs(box.y0 - r.y0) > 2
            or abs(box.y1 - r.y1) > 2
            or not -1 <= r.x0 - box.x1 <= 8
        ):
            return None
        box |= r
    if box.width >= cap.width * 0.85 and abs(box.x0 + box.x1 - cap.x0 - cap.x1) < 12:
        return box


def vector_strip(page, caption, others, blocks):
    cap = Rect(caption["bbox"])
    left, right = (page.lane if isinstance(page, FigurePage) else (0, page.rect.width))
    floor = max(
        [cap.y0 - 245, 0]
        + [c.y1 for c in others if c.y1 < cap.y0 and c.x1 > left and c.x0 < right]
    )
    paths = sorted(
        (
            o["rect"]
            for o in page.get_drawings()
            if o.get("fill") != (1.0, 1.0, 1.0)
            and floor <= o["rect"].y0 <= o["rect"].y1 < cap.y0
            and left <= o["rect"].x0 <= o["rect"].x1 <= right
        ),
        key=lambda r: -r.y1,
    )
    if not paths or not 3 <= cap.y0 - paths[0].y1 <= 32:
        return None
    cluster = []
    top = paths[0].y1
    for r in paths:
        if top - r.y1 > 34:
            break
        cluster.append(r)
        top = min(top, r.y0)
    if len(cluster) < 10 or top - floor < 5:
        return None
    body = Rect(
        min(r.x0 for r in cluster), top, max(r.x1 for r in cluster), cluster[0].y1
    )
    if (
        body.height < 45
        or body.width < (right - left) * 0.5
        or body.width < cap.width * 0.7
    ):
        return None
    if min(abs(body.x0 + body.x1 - cap.x0 - cap.x1),
           abs(body.x0 + body.x1 - left - right)) > 32:
        return None
    # Repeated vertical dividers below a horizontal rule identify a tabular figure.
    vertical = [r for r in cluster if r.height >= 8 and r.width < 1]
    grid = (
        len(vertical) >= 6
        and len({round(r.x0) for r in vertical}) >= 2
        and any(r.width > body.width * 0.9 for r in cluster)
    )
    stacked = (
        len(cluster) > 100
        and len({round(r.y0) for r in cluster if r.width > body.width * 0.75}) >= 6
    )
    if (
        not grid
        and not stacked
        and sum(r.width > 10 and r.height > 10 for r in cluster) < 3
    ):
        return None
    labels = []
    for block in blocks:
        for line in block["lines"]:
            for span in line["spans"]:
                rect = Rect(span["bbox"])
                if (
                    not span["text"].strip()
                    or rect.y0 >= cap.y0
                    or rect.y1 < top - 3
                    or rect.x1 <= left
                    or rect.x0 >= right
                ):
                    continue
                if (
                    span["size"] > caption["size"] * (1.01 if grid else 0.98)
                    or len(span["text"]) > 32
                    or rect.x0 < body.x0 - 14
                    or rect.x1 > body.x1 + 14
                    or rect.y1 >= cap.y0
                ):
                    return None
                labels.append(rect)
    if len(labels) < 3:
        return None
    for r in labels:
        body |= r
    if (
        cap.y0 - body.y1 < 3
        or cap.y0 - body.y1 > 18
        or any((body & r).get_area() > 1 for r in others)
    ):
        return None
    if any((Rect(i["bbox"]) & body).get_area() > 1 for i in page.get_image_info()):
        return None
    return list(body)


def recover(page, caption, captions, boxes, blocks):
    # The scoped grid has already removed crossing neighbors. Still recognize
    # tightly bounded image tiles/vector strips instead of keeping the caption.
    result = clustered(page, caption, captions,
                       [] if isinstance(page, FigurePage) else boxes, blocks)
    if result or boxes and not isinstance(page, FigurePage):
        return result
    return vector_strip(
        page, caption, [Rect(c["bbox"]) for c in captions if c is not caption], blocks
    )


def clustered(page, caption, captions, boxes, blocks):
    cap = Rect(caption["bbox"])
    others = [Rect(c["bbox"]) for c in captions if c is not caption]
    crossed = any(
        (Rect(b) & cap).get_area() > 1 and Rect(b).y1 > cap.y1 + 12 for b in boxes
    )
    if boxes and not crossed:
        return None
    floor = max(
        (c.y1 for c in others if c.y1 < cap.y0 and c.x1 > cap.x0 and c.x0 < cap.x1),
        default=0,
    )
    images = [Rect(i["bbox"]) for i in page.get_image_info()]
    body = tiles(images, cap)
    if body:
        if boxes and not any(Rect(b).width > 1.5 * cap.width for b in boxes):
            return None
        if any(
            r.y1 <= body.y0 + 1
            and body.y0 - r.y1 < 16
            and r.x0 < body.x1
            and r.x1 > body.x0
            for r in images
        ):
            return None
    elif any(
        0 < max(r.y0 - cap.y1, cap.y0 - r.y1) < 145 and r.x0 < cap.x1 and r.x1 > cap.x0
        for r in others
    ):
        # Only consider the short, bounded strip above this caption. Oversized
        # white page backgrounds can cross multiple charts and are not evidence.
        floor = max(floor, cap.y0 - 130)
        paths = [
            o["rect"]
            for o in page.get_drawings()
            if o.get("fill") != (1.0, 1.0, 1.0)
            and floor <= o["rect"].y0 <= o["rect"].y1 < cap.y0
            and cap.x0 - 6 <= o["rect"].x0
            and o["rect"].x1 <= cap.x1 + 6
        ]
        if len(paths) < 8:
            return None
        body = Rect(
            min(r.x0 for r in paths),
            min(r.y0 for r in paths),
            max(r.x1 for r in paths),
            max(r.y1 for r in paths),
        )
        if (
            body.width < cap.width * 0.8
            or body.height < 30
            or body.y0 - floor < 4
            or not 2 <= cap.y0 - body.y1 <= 22
        ):
            return None
        for r in images:
            if (r & body).get_area() and (r.y0 < body.y0 - 5 or r.y1 > body.y1 + 5):
                return None
        for b in blocks:
            r = Rect(b["bbox"])
            if (
                cap.x0 - 6 <= r.x0
                and r.x1 <= cap.x1 + 6
                and floor <= r.y0
                and r.y1 < cap.y0
                and r.y1 >= body.y0 - 8
                and r.y0 <= body.y1 + 8
            ):
                if (
                    max(s["size"] for line in b["lines"] for s in line["spans"])
                    > caption["size"] * 1.1
                ):
                    return None
                body |= r
    else:
        return None
    if body.y0 < floor or any((body & r).get_area() > 1 for r in others):
        return None
    for block in blocks:
        r = Rect(block["bbox"])
        if min(r.x1, body.x1) <= max(r.x0, body.x0):
            continue
        if body.y1 <= r.y0 and r.y1 <= cap.y0:
            return None
        if (r & body).get_area() > 1 and any(
            len(s["text"].strip()) > 30 and s["size"] > caption["size"] * 1.05
            for line in block["lines"]
            for s in line["spans"]
        ):
            return None
    return list(body)
