"""Minimal, escape-first Markdown subset for the canonical reports: headings,
paragraphs, lists, GFM tables, blockquotes, bold/italic/code and links.
Links are restricted to http(s), in-page anchors and same-session relative
files; no raw HTML passes through."""
import html
import re
from urllib.parse import quote, unquote

def _link(text, href, base):
    if href.startswith('#'):
        return f'<span class="md-anchor">{text}</span>'
    if re.match(r'^https?://', href):
        return f'<a href="{html.escape(href, quote=True)}" target="_blank" rel="noopener noreferrer">{text}</a>'
    raw = unquote(href)
    # base=None: the snapshot does not serve session-relative files, so
    # relative links render as plain text instead of dead or unsafe hrefs
    if base is None or '..' in raw.split('/') or raw.startswith('/') or ':' in raw:
        return text
    return f'<a href="{html.escape(base + quote(raw), quote=True)}" target="_blank" rel="noopener">{text}</a>'


def inline(s, base=''):
    s = html.escape(s, quote=False)
    codes = []

    def keep_code(m):
        codes.append(m.group(1))
        return f'\x00{len(codes) - 1}\x00'
    s = re.sub(r'`([^`]+)`', keep_code, s)
    s = re.sub(r'\[([^\]]+)\]\(([^)\s]+)\)', lambda m: _link(m.group(1), html.unescape(m.group(2)), base), s)
    s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])', r'<em>\1</em>', s)
    s = re.sub(r'\x00(\d+)\x00', lambda m: f'<code>{codes[int(m.group(1))]}</code>', s)
    return s


def render(md, base=''):
    out = []
    lines = md.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        m = re.match(r'^(#{1,6})\s+(.*)$', line)
        if m:
            level = min(len(m.group(1)) + 1, 6)
            out.append(f'<h{level}>{inline(m.group(2), base)}</h{level}>')
            i += 1
            continue
        if line.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s|:-]+\|?\s*$', lines[i + 1]):
            head = [c.strip() for c in line.strip().strip('|').split('|')]
            i += 2
            rows = []
            while i < len(lines) and lines[i].startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            t = ['<div class="table-wrap"><table><thead><tr>']
            t += [f'<th scope="col">{inline(c, base)}</th>' for c in head]
            t.append('</tr></thead><tbody>')
            for r in rows:
                t.append('<tr>' + ''.join(f'<td>{inline(c, base)}</td>' for c in r) + '</tr>')
            t.append('</tbody></table></div>')
            out.append(''.join(t))
            continue
        if line.startswith('>'):
            buf = []
            while i < len(lines) and lines[i].startswith('>'):
                buf.append(lines[i].lstrip('>').strip())
                i += 1
            out.append(f'<blockquote>{inline(" ".join(buf), base)}</blockquote>')
            continue
        if re.match(r'^\s*(?:[-*]|\d+\.)\s+', line):
            ordered = bool(re.match(r'^\s*\d+\.', line))
            items = []
            while i < len(lines) and re.match(r'^\s*(?:[-*]|\d+\.)\s+', lines[i]):
                items.append(re.sub(r'^\s*(?:[-*]|\d+\.)\s+', '', lines[i]))
                i += 1
                while i < len(lines) and lines[i].startswith('   ') and lines[i].strip():
                    items[-1] += ' ' + lines[i].strip()
                    i += 1
            tag = 'ol' if ordered else 'ul'
            out.append(f'<{tag}>' + ''.join(f'<li>{inline(x, base)}</li>' for x in items) + f'</{tag}>')
            continue
        if line.startswith('```'):
            i += 1
            buf = []
            while i < len(lines) and not lines[i].startswith('```'):
                buf.append(lines[i])
                i += 1
            i += 1
            out.append('<pre><code>' + html.escape('\n'.join(buf)) + '</code></pre>')
            continue
        buf = [line]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(r'^(#|\||>|\s*[-*]\s|\s*\d+\.\s|```)', lines[i]):
            buf.append(lines[i])
            i += 1
        out.append(f'<p>{inline(" ".join(buf), base)}</p>')
    return '\n'.join(out)
