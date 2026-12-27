#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read the real Claude Desktop window on :99 through Linux AT-SPI accessibility tree.

Everything runs inside WSL and reads only the already-rendered UI tree:
no extra network request to claude.ai, no OCR, no clipboard.

Commands (all print one JSON object):
  x99-a11y.py snapshot
  x99-a11y.py messages [--uuid UUID] [--title TITLE] [--wait 8]
"""
import os
import sys
import json
import time
import re
import hashlib
import importlib.util

UID = os.getuid()
os.environ.setdefault("DISPLAY", ":99")
os.environ.setdefault("XDG_RUNTIME_DIR", f"/run/user/{UID}")
os.environ.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path=/run/user/{UID}/bus")

import gi  # noqa: E402
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402


def _safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default


def role_of(acc):
    return (_safe(lambda: acc.get_role_name(), "") or "").lower()


def name_of(acc):
    return _safe(lambda: acc.get_name(), "") or ""


def kids_of(acc):
    return _safe(lambda: acc.get_child_count(), 0) or 0


def child_at(acc, idx):
    return _safe(lambda: acc.get_child_at_index(idx))


def normalize_text(s):
    return " ".join((s or "").split())


def strip_title(title):
    s = (title or "").strip()
    for suffix in (
        " — Claude Code", " - Claude Code", " — claude code", " - claude code",
        " — Claude", " - Claude", " — claude", " - claude",
    ):
        if s.endswith(suffix):
            return s[: -len(suffix)].strip()
    return s


def title_matches(expected, actual):
    e = normalize_text(strip_title(expected))
    a = normalize_text(strip_title(actual))
    if not e or not a:
        return False
    if a == e:
        return True
    ae = e.rstrip("….").strip()
    aa = a.rstrip("….").strip()
    if aa.startswith(ae) or ae.startswith(aa):
        return min(len(aa), len(ae)) >= max(8, int(min(len(ae), 40) * 0.6))
    return False


def find_claude_app(timeout=3.0):
    deadline = time.time() + timeout
    while True:
        desktop = Atspi.get_desktop(0)
        if desktop:
            for i in range(kids_of(desktop)):
                app = child_at(desktop, i)
                if not app:
                    continue
                nm = name_of(app).lower()
                if nm in ("claude-desktop", "claude"):
                    return app
        if time.time() >= deadline:
            return None
        time.sleep(0.25)


def find_main_frame(app):
    frames = []
    for i in range(kids_of(app)):
        fr = child_at(app, i)
        if fr and role_of(fr) == "frame":
            frames.append(fr)
    # Prefer the visible Claude frame (has a non-empty name / web document)
    for fr in frames:
        nm = name_of(fr)
        if "— Claude" in nm or " - Claude" in nm:
            return fr
    for fr in frames:
        if name_of(fr):
            return fr
    return frames[0] if frames else None


def iter_nodes(root, max_nodes=6000):
    stack = [root]
    seen = 0
    while stack:
        node = stack.pop()
        if not node:
            continue
        seen += 1
        if seen > max_nodes:
            return
        yield node
        n = kids_of(node)
        for i in range(n - 1, -1, -1):
            c = child_at(node, i)
            if c:
                stack.append(c)


def find_landmark(root, name):
    for node in iter_nodes(root, 3000):
        if role_of(node) == "landmark" and name_of(node) == name:
            return node
    return None


def find_document_title(frame):
    """返回当前会话标题；页面里可能同时存在根文档（标题仅 "Claude"）和具体会话文档，
    应优先取带具体标题的 document web 节点，避免误用根文档的通用名。"""
    candidates = []
    for node in iter_nodes(frame, 3000):
        if role_of(node) == "document web":
            nm = (name_of(node) or "").strip()
            if nm and "claude" in nm.lower():
                candidates.append(nm)
    for nm in candidates:
        specific = strip_title(nm)
        if specific and specific.lower() != "claude":
            return nm
    frame_name = (name_of(frame) or "").strip()
    if frame_name and "claude" in frame_name.lower():
        specific = strip_title(frame_name)
        if specific and specific.lower() != "claude":
            return frame_name
    return candidates[0] if candidates else ""


SIDEBAR_NAV_SKIP = {
    "new", "new chat", "search", "projects", "your library", "plugins", "view all",
    "get apps and extensions", "claude", "recents", "recent", "pinned", "settings",
    "help", "what's new", "upgrade", "sign in",
}


def _sidebar_roots(frame):
    """Yield (root, require_list_item) for both the Sidebar and Navigation landmarks.

    Older Claude Desktop builds nested conversation links under a list item inside
    the "Sidebar" landmark. Newer builds render the same links directly under a
    "Navigation" landmark (no list items), so support both shapes.
    """
    roots = []
    sidebar = find_landmark(frame, "Sidebar")
    if sidebar:
        roots.append((sidebar, True))
    navigation = find_landmark(frame, "Navigation")
    if navigation and navigation != sidebar:
        roots.append((navigation, False))
    return roots


def collect_sidebar_links(frame):
    links = []
    for root, require_list_item in _sidebar_roots(frame):
        seen = set()

        def walk(node, in_item=not require_list_item):
            role = role_of(node)
            if require_list_item and role == "list item":
                in_item = True
            if in_item and role == "link":
                nm = normalize_text(name_of(node))
                if nm and nm.lower() not in SIDEBAR_NAV_SKIP and nm not in seen:
                    seen.add(nm)
                    if nm not in links:
                        links.append(nm)
                return
            for i in range(kids_of(node)):
                c = child_at(node, i)
                if c:
                    walk(c, in_item)

        walk(root, not require_list_item)
    return links


def collect_sidebar_targets(frame):
    """Return visible Sidebar conversation links with their current screen rects.

    The sidebar itself can scroll or change height, so callers should click the
    element's current AT-SPI rect instead of a fixed RECENTS_Y0/DY layout.
    """
    targets = []
    seen = set()
    for root, require_list_item in _sidebar_roots(frame):

        def walk(node, in_item=not require_list_item):
            role = role_of(node)
            if require_list_item and role == "list item":
                in_item = True
            if in_item and role == "link":
                nm = normalize_text(name_of(node))
                if nm and nm.lower() not in SIDEBAR_NAV_SKIP and nm not in seen:
                    rect = _node_visible_rect(node)
                    if rect:
                        seen.add(nm)
                        targets.append({"name": nm, "rect": rect})
                return
            for i in range(kids_of(node)):
                c = child_at(node, i)
                if c:
                    walk(c, in_item)

        walk(root, not require_list_item)
    return targets


def find_sidebar_target(frame, title):
    """Match a conversation title against visible Sidebar link targets."""
    want = normalize_text(strip_title(title))
    if not want:
        return None
    targets = collect_sidebar_targets(frame)
    want_cf = want.casefold()
    for t in targets:
        if normalize_text(t["name"]).casefold() == want_cf:
            return t
    matches = [t for t in targets if title_matches(want, t["name"])]
    if matches:
        matches.sort(key=lambda t: abs(len(normalize_text(t["name"])) - len(want)))
        return matches[0]
    return None



def find_control_rect(kind, value=None):
    """Return screen rect (and checked state) for live Claude Desktop controls."""
    app = find_claude_app(1.5)
    if not app:
        return None
    frame = find_main_frame(app) or app
    if kind == "new":
        for node in iter_nodes(frame, 2500):
            if role_of(node) in ("link", "push button") and normalize_text(name_of(node)).lower() == "new":
                rect = _node_visible_rect(node)
                if rect:
                    return {"name": "New", "rect": rect}
        return None
    if kind == "mode":
        want = "claude" if str(value).lower() in ("chat", "claude") else "code"
        for node in iter_nodes(frame, 2000):
            if role_of(node) == "radio button" and normalize_text(name_of(node)).lower() == want:
                rect = _node_visible_rect(node)
                if rect:
                    checked = bool(_safe(lambda: node.get_state_set().contains(Atspi.StateType.CHECKED), False))
                    return {"name": want, "mode": "chat" if want == "claude" else "code", "rect": rect, "checked": checked}
        return None
    return None


def find_sidebar_target_by_title(title):
    """Find a visible Sidebar conversation link using the live Claude frame."""
    app = find_claude_app(1.5)
    if not app:
        return None
    frame = find_main_frame(app) or app
    return find_sidebar_target(frame, title)


def synth_uuid(name):
    return "a11y-" + hashlib.sha1(name.encode("utf-8", "replace")).hexdigest()[:16]


def get_local_status_module():
    try:
        spec = importlib.util.spec_from_file_location("claude_web_api", "/usr/local/bin/claude-web-api.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception:
        return None


def cmd_snapshot():
    app = find_claude_app(3.0)
    if not app:
        return {"ok": False, "online": False, "error": "claude-desktop not exposed in AT-SPI tree"}
    frame = find_main_frame(app)
    if not frame:
        return {"ok": False, "online": False, "error": "Claude main frame not found"}
    names = collect_sidebar_links(frame)
    cwa = get_local_status_module()
    local = cwa.cmd_local() if cwa else {"desktop": {}, "services": {}, "quota": {}}
    convs = []
    for nm in names:
        convs.append({
            "uuid": synth_uuid(nm),
            "name": nm,
            "created_at": None,
            "updated_at": None,
            "last_read_at": None,
            "model": None,
            "is_starred": False,
            "is_temporary": False,
            "project_uuid": None,
            "current_leaf_message_uuid": None,
        })
    return {
        "ok": True,
        "online": True,
        "localOnly": True,
        "a11y": True,
        "ts": int(time.time() * 1000),
        "desktop": local.get("desktop", {}),
        "services": local.get("services", {}),
        "quota": local.get("quota", {}),
        "account": None,
        "org": None,
        "conversations": convs,
    }


def link_uri_of(acc):
    try:
        hl = acc.get_hyperlink()
        if hl is None:
            return ""
        if hl.get_n_anchors() <= 0:
            return ""
        return (hl.get_uri(0) or "").strip()
    except Exception:
        return ""


def _node_plain_text(acc):
    t = name_of(acc)
    if not t:
        t = _safe(lambda: Atspi.Text.get_text(acc, 0, Atspi.Text.get_character_count(acc)), "") or ""
    return (t or "").replace("\ufffc", "")


def leaf_text(acc):
    role = role_of(acc)
    if role == "image":
        alt = normalize_text(name_of(acc) or "")
        if not alt:
            try:
                alt = normalize_text(Atspi.Image.get_image_description(acc) or "")
            except Exception:
                alt = ""
        return f"[图片: {alt}]" if alt else "[图片]"
    if role == "panel":
        lname = normalize_text(name_of(acc)).lower()
        if panel_is_code_block(acc, lname):
            code_txt = extract_panel_code_text(acc)
            if code_txt.strip():
                lang = panel_code_language(acc)
                return "\n\n```" + lang + "\n" + code_txt + "\n```\n\n"
    if role == "link":
        uri = link_uri_of(acc)
        if kids_of(acc) == 0:
            txt = _node_plain_text(acc)
        else:
            parts = []
            for i in range(kids_of(acc)):
                c = child_at(acc, i)
                if c:
                    parts.append(leaf_text(c))
            txt = "".join(parts)
        txt = (txt or "").strip()
        if txt and uri and re.match(r"^(https?://|mailto:)", uri, re.I):
            if not (txt.startswith("[") and "](" in txt):
                return f"[{txt}]({uri})"
        return txt
    if kids_of(acc) == 0:
        return _node_plain_text(acc)
    parts = []
    for i in range(kids_of(acc)):
        c = child_at(acc, i)
        if c:
            parts.append(leaf_text(c))
    return "".join(parts)


def code_text(acc):
    lines = []

    def walk(node):
        if kids_of(node) == 0:
            t = name_of(node)
            if not t:
                t = _safe(lambda: Atspi.Text.get_text(node, 0, Atspi.Text.get_character_count(node)), "") or ""
            t = (t or "").replace("\ufffc", "")
            if t:
                lines.append(t)
            return
        for i in range(kids_of(node)):
            c = child_at(node, i)
            if c:
                walk(c)

    walk(acc)
    return "\n".join(lines).strip("\n")


def extract_articles(frame):
    articles = []

    def walk(node):
        if role_of(node) == "article":
            nm = name_of(node)
            if re.match(r"^Message\s+\d+(?:\s+of\s+\d+)?\b", nm, re.I):
                articles.append(node)
            return
        for i in range(kids_of(node)):
            c = child_at(node, i)
            if c:
                walk(c)

    walk(frame)
    return articles


def full_node_text(acc):
    try:
        cnt = Atspi.Text.get_character_count(acc)
        if cnt and cnt > 0:
            raw = Atspi.Text.get_text(acc, 0, cnt) or ""
            return raw.replace("\ufffc", "")
    except Exception:
        pass
    return ""


def panel_is_code_block(panel, lname):
    # Real Claude code blocks are panels named "<language> code" / "code block"
    # and contain a "Copy to clipboard" button. Do not confuse notice panels
    # such as "Claude Code is built into this app" with code blocks.
    if lname in ("code", "code block") or lname.endswith(" code"):
        return True
    for sub in iter_nodes(panel, 160):
        if role_of(sub) in ("push button", "toggle button"):
            if "copy" in (name_of(sub) or "").lower():
                return True
    return False


def panel_code_language(panel):
    lname = normalize_text(name_of(panel) or "")
    low = lname.lower()
    if low.endswith(" code"):
        lang = lname[:-5].strip()
        if lang and lang.lower() not in ("code", "block", "code block"):
            return lang.lower()
    if low in ("code", "code block"):
        for i in range(kids_of(panel)):
            c = child_at(panel, i)
            if not c or role_of(c) not in ("static", "text", "label"):
                continue
            t = normalize_text(name_of(c) or "")
            if t and len(t) <= 24 and "\n" not in t and re.match(r"^[A-Za-z0-9_+#.\- ]+$", t):
                return t.lower()
    return ""


def extract_panel_code_text(panel):
    # Claude renders code blocks as a panel named e.g. "markdown code" with:
    # [push button "Copy to clipboard"], [status bar], [static "<language>"], [static <code text>]
    direct = []
    for i in range(kids_of(panel)):
        c = child_at(panel, i)
        if not c:
            continue
        if role_of(c) not in ("static", "text", "label"):
            continue
        t = full_node_text(c)
        if not t:
            t = name_of(c) or ""
        t = (t or "").replace("\ufffc", "")
        if not t.strip():
            continue
        direct.append({"kids": kids_of(c), "text": t.rstrip("\n")})
    if len(direct) >= 2:
        first = direct[0]
        ft = first["text"].strip()
        if first["kids"] == 0 and "\n" not in ft and len(ft) <= 24 and re.match(r"^[A-Za-z0-9_+#.\- ]+$", ft):
            direct = direct[1:]
    if direct:
        return max(direct, key=lambda x: len(x["text"]))["text"]
    best = ""
    for n in iter_nodes(panel, 400):
        if role_of(n) in ("static", "text", "label"):
            t = full_node_text(n) or name_of(n) or ""
            t = t.replace("\ufffc", "")
            if len(t.strip()) > len(best.strip()):
                best = t
    return best.rstrip("\n")


def extract_blocks_from_article(article):
    blocks = []

    def collect(node):
        role = role_of(node)
        if role == "heading":
            nm = name_of(node)
            if nm.startswith("You said:") or nm.startswith("Claude responded:"):
                return
            txt = normalize_text(leaf_text(node))
            if txt:
                blocks.append(("h", txt))
            return
        if role == "paragraph":
            txt = leaf_text(node).strip()
            if txt:
                blocks.append(("p", txt))
            return
        if role == "list":
            items = []
            for i in range(kids_of(node)):
                it = child_at(node, i)
                if not it or role_of(it) != "list item":
                    continue
                txt = leaf_text(it).strip()
                txt = re.sub(r"^[•·]\s*", "", txt).strip()
                if txt:
                    items.append(txt)
            if items:
                blocks.append(("list", items))
            return
        if role in ("blockquote", "quote"):
            txt = leaf_text(node).strip()
            if txt:
                blocks.append(("quote", txt))
            return
        if role in ("code", "pre"):
            txt = code_text(node)
            if txt:
                blocks.append(("code", txt))
            return
        if role == "table":
            rows = []
            for i in range(kids_of(node)):
                ch = child_at(node, i)
                if not ch:
                    continue
                r = role_of(ch)
                if r in ("table row", "row"):
                    cells = []
                    for j in range(kids_of(ch)):
                        cell = child_at(ch, j)
                        if cell:
                            txt = re.sub(r"\s+", " ", normalize_text(leaf_text(cell))).strip()
                            cells.append(txt.replace("|", "\\|"))
                    if any(cells):
                        rows.append("| " + " | ".join(cells) + " |")
                        # GFM 表格必须有表头分隔行；AT-SPI 行结构里没有，这里自动补上。
                        if len(rows) == 1:
                            rows.append("| " + " | ".join(["---"] * max(1, len(cells))) + " |")
            if rows:
                blocks.append(("table", rows))
            return
        if role == "panel":
            lname = normalize_text(name_of(node)).lower()
            if panel_is_code_block(node, lname):
                code_txt = extract_panel_code_text(node)
                if code_txt.strip():
                    blocks.append(("code", {"lang": panel_code_language(node), "text": code_txt}))
                    return
            # Panels are mostly collapsed thinking/tool wrappers. Only descend if they
            # actually contain a real content block.
            has_content = False
            for sub in iter_nodes(node, 400):
                if role_of(sub) in ("paragraph", "list", "heading", "code", "table", "blockquote"):
                    if role_of(sub) == "heading":
                        nm = name_of(sub)
                        if nm.startswith("You said:") or nm.startswith("Claude responded:"):
                            continue
                    has_content = True
                    break
            if not has_content:
                return
        for i in range(kids_of(node)):
            c = child_at(node, i)
            if c:
                collect(c)

    collect(article)
    return blocks


def blocks_to_markdown(blocks):
    chunks = []
    for kind, val in blocks:
        if kind == "p":
            chunks.append(val)
        elif kind == "h":
            chunks.append("### " + val)
        elif kind == "quote":
            chunks.append("\n".join("> " + line for line in val.splitlines()))
        elif kind == "code":
            if isinstance(val, dict):
                lang = str(val.get("lang") or "").strip()
                code_body = str(val.get("text") or "")
            else:
                lang = ""
                code_body = str(val or "")
            chunks.append("```" + lang + "\n" + code_body + "\n```")
        elif kind == "table":
            chunks.append("\n".join(val))
        elif kind == "list":
            lines = []
            for item in val:
                if re.match(r"^\d+\.\s+", item):
                    lines.append(item)
                else:
                    lines.append("- " + item)
            chunks.append("\n".join(lines))
    return "\n\n".join(chunks).strip()


def article_is_user(article):
    for node in iter_nodes(article, 800):
        if role_of(node) == "heading":
            nm = name_of(node)
            if nm.startswith("You said:"):
                return True
            if nm.startswith("Claude responded:"):
                return False
    return None


def _collect_code_tab_sibling_blocks(art):
    parent = None
    try:
        parent = art.get_parent()
    except Exception:
        return []
    if not parent:
        return []
    total = kids_of(parent)
    start = -1
    for i in range(total):
        c = child_at(parent, i)
        if c == art:
            start = i
            break
    if start < 0:
        return []
    extra = []
    for i in range(start + 1, total):
        sib = child_at(parent, i)
        if not sib:
            continue
        if role_of(sib) == "article":
            break
        # Skip tool-call rows and timestamp footers that wrap status bars.
        has_status = any(role_of(sub) == "status bar" for sub in iter_nodes(sib, 200))
        if has_status:
            continue
        sib_blocks = extract_blocks_from_article(sib)
        if sib_blocks:
            extra.extend(sib_blocks)
    return extra



def extract_active_folder(frame):
    if not frame:
        return None
    for node in iter_nodes(frame, 1800):
        role = role_of(node)
        nm = (name_of(node) or "").strip()
        if role == "push button" and nm.startswith("Folder:"):
            val = nm[7:].strip()
            if val:
                return val
    for node in iter_nodes(frame, 1800):
        role = role_of(node)
        nm = (name_of(node) or "").strip()
        if role == "static" and nm.startswith("Started in "):
            val = nm[11:].strip()
            if val:
                return val
    return None


def extract_active_model(frame):
    if not frame:
        return None
    for node in iter_nodes(frame, 1800):
        role = role_of(node)
        nm = (name_of(node) or "").strip()
        if role == "push button" and nm.startswith("Model:"):
            val = nm[6:].strip()
            if val:
                return val
    return None



def extract_permission_mode(frame):
    if not frame:
        return None
    for node in iter_nodes(frame, 2000):
        role = role_of(node)
        nm = (name_of(node) or "").strip()
        if role == "push button" and nm.startswith("Permission mode:"):
            val = nm[len("Permission mode:"):].strip()
            if val:
                return val
    return None


def extract_account_label(frame):
    if not frame:
        return None
    skip_prefixes = ("Folder:", "Model:", "Permission mode:", "More options", "Filter", "Search", "Menu", "Hide", "Back", "Forward", "Use ", "New ", "Close", "Minimize", "Maximize", "Restore", "Turn ", "Dictate", "Add ", "Pinned", "Recents", "Project")
    for node in iter_nodes(frame, 4000):
        role = role_of(node)
        nm = normalize_text(name_of(node))
        if role == "push button" and nm and not nm.startswith(skip_prefixes):
            if nm.rsplit(" ", 1)[-1] in ("Pro", "Max", "Team", "Enterprise", "Free"):
                return nm
    return None


def extract_sidebar_history(frame):
    if not frame:
        return {"pinned": [], "recents": []}
    nav = None
    for node in iter_nodes(frame, 2500):
        r = role_of(node)
        nm = (name_of(node) or "").strip()
        if (r == "landmark" and nm in ("Sidebar", "Navigation")) or (r == "heading" and nm == "Navigation"):
            nav = node.get_parent() if r == "heading" else node
            if nav:
                break
    root = nav or frame
    pinned, recents = [], []
    section = None
    nav_skip = {"new", "projects", "your library", "plugins", "view all", "get apps and extensions", "search", "claude"}
    for node in iter_nodes(root, 2500):
        r = role_of(node)
        nm = normalize_text(name_of(node))
        if not nm:
            continue
        if r == "heading":
            low = nm.lower()
            if low == "pinned":
                section = "pinned"
            elif low == "recents":
                section = "recents"
            elif low not in ("navigation", "claude"):
                section = None
            continue
        if r == "link" and section in ("pinned", "recents"):
            if nm.lower() in nav_skip:
                continue
            target = pinned if section == "pinned" else recents
            if nm not in target and nm not in pinned and nm not in recents:
                target.append(nm)
    return {"pinned": pinned[:30], "recents": recents[:40]}


def extract_messages(frame, conv_uuid):
    articles = extract_articles(frame)
    messages = []
    base = conv_uuid or "active"
    for idx, art in enumerate(articles):
        is_user = article_is_user(art)
        blocks = extract_blocks_from_article(art)
        if is_user is False and not re.search(r"\bof\s+\d+", name_of(art), re.I):
            blocks = blocks + _collect_code_tab_sibling_blocks(art)
        md = blocks_to_markdown(blocks)
        if is_user is None:
            is_user = idx % 2 == 0
        messages.append({
            "uuid": f"{base}-m{idx}",
            "role": "user" if is_user else "assistant",
            "sender": "human" if is_user else "assistant",
            "text": md,
            "created_at": None,
            "index": idx,
        })
    return messages


def cmd_messages(conv_uuid=None, expected_title=None, wait_sec=8.0):
    deadline = time.time() + max(1.0, wait_sec)
    last_sig = None
    stable_since = 0.0
    actual_title = ""
    while True:
        app = find_claude_app(0.6)
        frame = find_main_frame(app) if app else None
        if frame:
            doc_title = find_document_title(frame)
            actual_title = strip_title(doc_title)
            title_ok = (not expected_title) or title_matches(expected_title, doc_title) or title_matches(expected_title, actual_title)
            if title_ok:
                msgs = extract_messages(frame, conv_uuid)
                sig = json.dumps([m["role"] + ":" + m["text"] for m in msgs], ensure_ascii=False)
                if msgs:
                    if sig == last_sig:
                        if time.time() - stable_since >= 0.35:
                            return {
                                "ok": True,
                                "a11y": True,
                                "uuid": conv_uuid,
                                "name": actual_title,
                                "folder": extract_active_folder(frame),
                                "model": extract_active_model(frame),
                                "permission_mode": extract_permission_mode(frame),
                                "account": extract_account_label(frame),
                                "sidebar": extract_sidebar_history(frame),
                                "messages": msgs,
                                "message_count": len(msgs),
                            }
                    else:
                        last_sig = sig
                        stable_since = time.time()
                else:
                    # Conversation may legitimately be empty (New session). Wait briefly
                    # for content to appear, then return empty list.
                    if time.time() > deadline - max(0.0, wait_sec - 2.0):
                        return {
                            "ok": True,
                            "a11y": True,
                            "uuid": conv_uuid,
                            "name": actual_title,
                            "folder": extract_active_folder(frame),
                            "model": extract_active_model(frame),
                            "permission_mode": extract_permission_mode(frame),
                            "account": extract_account_label(frame),
                            "sidebar": extract_sidebar_history(frame),
                            "messages": [],
                            "message_count": 0,
                        }
        if time.time() >= deadline:
            if actual_title:
                return {
                    "ok": False,
                    "a11y": True,
                    "error": f"AT-SPI 当前会话标题不匹配：期望 {expected_title!r}，实际 {actual_title!r}",
                    "actual_title": actual_title,
                    "uuid": conv_uuid,
                    "messages": [],
                }
            return {"ok": False, "a11y": True, "error": "AT-SPI 无法读取 Claude 无障碍树", "uuid": conv_uuid, "messages": []}
        time.sleep(0.25)


def cmd_watch(conv_uuid=None, expected_title=None, timeout_sec=180.0, baseline_count=None):
    """Event-triggered watcher: emit live partial reply lines while Claude streams,
    then one final changed event after the text has been stable for ~1.2s."""
    from gi.repository import GLib

    def read_once():
        app = find_claude_app(0.3)
        frame = find_main_frame(app) if app else None
        if not frame:
            return None
        doc_title = find_document_title(frame)
        actual_title = strip_title(doc_title)
        if expected_title and not (title_matches(expected_title, doc_title) or title_matches(expected_title, actual_title)):
            return None
        msgs = extract_messages(frame, conv_uuid)
        asst = tuple(m["text"] for m in msgs if m.get("role") == "assistant")
        return {
            "name": actual_title,
            "folder": extract_active_folder(frame),
            "model": extract_active_model(frame),
            "permission_mode": extract_permission_mode(frame),
            "account": extract_account_label(frame),
            "sidebar": extract_sidebar_history(frame),
            "messages": msgs,
            "assistant_sig": asst,
        }

    def last_assistant_info(msgs):
        for i in range(len(msgs) - 1, -1, -1):
            if msgs[i].get("role") == "assistant":
                return i, (msgs[i].get("text") or "")
        return -1, ""

    def emit(obj):
        try:
            print(json.dumps(obj, ensure_ascii=False), flush=True)
        except Exception:
            pass

    base_info = read_once()
    initial_asst = tuple(base_info["assistant_sig"]) if base_info else ()
    # If a new assistant reply already exists when watch starts (fast reply completed
    # before Python/AT-SPI finished attaching), treat it as diff from the server's
    # pre-send baseline instead of silently swallowing it.
    already_new = baseline_count is not None and len(initial_asst) > max(0, int(baseline_count))
    baseline = initial_asst[:max(0, int(baseline_count))] if already_new else initial_asst
    state = {"done": False, "last_sig": baseline, "last_emit_text": None,
             "last_change_at": time.time() if already_new else 0.0,
             "active": bool(already_new), "checking": False, "scheduled": False}
    loop = GLib.MainLoop()
    result = {}

    def finish(res):
        if state["done"]:
            return False
        state["done"] = True
        result.update(res)
        loop.quit()
        return False

    def schedule_tick(delay_ms):
        if state["done"] or state["scheduled"]:
            return
        state["scheduled"] = True

        def run():
            state["scheduled"] = False
            tick()
            return False

        GLib.timeout_add(max(0, int(delay_ms)), run)

    def tick():
        if state["done"] or state["checking"]:
            return
        state["checking"] = True
        try:
            info = read_once()
        finally:
            state["checking"] = False
        if state["done"] or not info:
            return
        asst = info["assistant_sig"]
        now = time.time()
        if asst != state["last_sig"]:
            state["last_sig"] = asst
            # Ignore transient empty/partial tree while the app re-renders; a real new
            # reply keeps all previous assistants and adds a non-empty last one.
            is_new = asst != baseline and len(asst) >= len(baseline) and any(asst)
            if is_new:
                state["active"] = True
                state["last_change_at"] = now
                idx, text = last_assistant_info(info["messages"])
                if text and text != state["last_emit_text"]:
                    state["last_emit_text"] = text
                    emit({
                        "ok": True, "a11y": True, "partial": True, "changed": False,
                        "uuid": conv_uuid, "name": info["name"],
                        "folder": info.get("folder"), "model": info.get("model"), "permission_mode": info.get("permission_mode"), "account": info.get("account"), "sidebar": info.get("sidebar"),
                        "message_count": len(info["messages"]),
                        "last_assistant_index": idx, "assistant_text": text,
                        "messages": info["messages"], "ts": now,
                    })
        if state["active"]:
            if asst != baseline:
                quiet = now - state["last_change_at"]
                if quiet >= 1.15:
                    idx, text = last_assistant_info(info["messages"])
                    finish({
                        "ok": True, "a11y": True, "changed": True, "final": True,
                        "uuid": conv_uuid, "name": info["name"],
                        "folder": info.get("folder"), "model": info.get("model"), "permission_mode": info.get("permission_mode"), "account": info.get("account"), "sidebar": info.get("sidebar"),
                        "message_count": len(info["messages"]),
                        "last_assistant_index": idx, "assistant_text": text,
                        "messages": info["messages"], "ts": now,
                    })
                    return
                schedule_tick(320)
            else:
                # Temporary tree revert during re-render; keep polling until it settles or times out
                schedule_tick(450)

    def on_event(_ev):
        if state["done"]:
            return
        schedule_tick(160 if state["active"] else 260)

    if already_new:
        schedule_tick(0)
    listener = Atspi.EventListener.new(on_event)
    for evt in ("object:children-changed", "object:text-changed", "object:property-change", "object:state-changed"):
        try:
            listener.register(evt)
        except Exception:
            pass

    def poll_fallback():
        if state["done"]:
            return False
        if not state["active"]:
            schedule_tick(0)
        return True

    GLib.timeout_add(2500, poll_fallback)
    GLib.timeout_add(int(max(1.0, timeout_sec) * 1000), lambda: finish({
        "ok": False,
        "a11y": True,
        "changed": False,
        "error": "timeout",
        "uuid": conv_uuid,
    }))
    loop.run()
    return result


def _node_visible_rect(acc):
    try:
        st = acc.get_state_set()
        if not (st.contains(Atspi.StateType.SHOWING) and st.contains(Atspi.StateType.VISIBLE)):
            return None
        e = acc.get_extents(Atspi.CoordType.SCREEN)
        r = [int(e.x), int(e.y), int(e.width), int(e.height)]
        return r if r[2] > 0 and r[3] > 0 else None
    except Exception:
        return None


def _is_focused(acc):
    try:
        return bool(acc.get_state_set().contains(Atspi.StateType.FOCUSED))
    except Exception:
        return False


COMPOSER_SKIP_NAMES = ("search", "rename", "filter", "find", "command")
COMPOSER_BUTTON_HINTS = (
    "send", "voice", "dictat", "mic", "speech", "audio", "record",
    "submit", "stop", "attach", "add ", "use ", "talk", "model:", "permission mode:",
)


def _is_editable(acc):
    try:
        return bool(acc.get_state_set().contains(Atspi.StateType.EDITABLE))
    except Exception:
        return False


def _scan_composer(frame):
    """Return (entry_acc, entry_rect, entry_focused, menu_rect, button_rects) for the composer."""
    frame_rect = _node_visible_rect(frame)
    sidebar_cutoff = 0
    if frame_rect and frame_rect[2] >= 900:
        sidebar_cutoff = frame_rect[0] + int(frame_rect[2] * 0.17)

    candidates = []
    menus = []
    buttons = []
    for n in iter_nodes(frame, 6000):
        role = role_of(n)
        if role not in ("entry", "menu", "push button", "toggle button"):
            continue
        rect = _node_visible_rect(n)
        if not rect:
            continue
        if role == "entry":
            nm = (name_of(n) or "").strip().lower()
            if nm in COMPOSER_SKIP_NAMES or nm.startswith("search"):
                continue
            if sidebar_cutoff and rect[0] + rect[2] < sidebar_cutoff + 80:
                continue
            named_match = (
                nm == "prompt"
                or "write your prompt" in nm
                or "reply" in nm
                or "message" in nm
                or "describe" in nm
                or "ask a question" in nm
                or "how can i help" in nm
                or "task" in nm
                or "talk to" in nm
            )
            editable = _is_editable(n)
            if named_match or (editable and rect[2] >= 180):
                score = (100 if named_match else 0) + (50 if editable else 0) + min(rect[2], 1200) / 100.0 + rect[1] / 5000.0
                candidates.append((score, n, rect, _is_focused(n)))
        elif role == "menu":
            menus.append(rect)
        else:
            nm = (name_of(n) or "").strip().lower()
            if any(h in nm for h in COMPOSER_BUTTON_HINTS):
                buttons.append(rect)

    entry_acc = None
    entry = None
    entry_focused = False
    if candidates:
        candidates.sort(key=lambda item: item[0], reverse=True)
        _, entry_acc, entry, entry_focused = candidates[0]

    menu = None
    nearby_buttons = []
    if entry:
        ix, iy, iw, ih = entry
        for m in menus:
            mx, my, mw, mh = m
            # 弹层与输入框 / 输入容器相交即视为遮挡（如模型选择器）
            if not (mx + mw < ix - 30 or mx > ix + iw + 30 or my + mh < iy - 60 or my > iy + ih + 40):
                if menu is None or mw * mh > menu[2] * menu[3]:
                    menu = m
        for b in buttons:
            bx, by, bw, bh = b
            if not (bx + bw < ix - 20 or bx > ix + iw + 60 or by + bh < iy - 24 or by > iy + ih + 72):
                nearby_buttons.append(b)
    return entry_acc, entry, entry_focused, menu, nearby_buttons


def composer_info():
    """Locate the real Claude composer entry + any open menu/buttons near it (screen coords on :99)."""
    app = find_claude_app(1.5)
    if not app:
        return {"ok": False, "error": "Claude app not found"}
    frame = find_main_frame(app) or app
    _, entry, entry_focused, menu, buttons = _scan_composer(frame)
    return {"ok": True, "entry": entry, "focused": entry_focused, "menu": menu, "buttons": buttons}


def focus_composer(timeout=0.7):
    """Focus the real composer through its AT-SPI Component interface (no click).

    Claude Desktop stays untouched/native; this only asks the accessibility tree
    to focus its existing entry, then verifies the FOCUSED state.
    """
    app = find_claude_app(1.5)
    if not app:
        return {"ok": False, "error": "Claude app not found"}
    frame = find_main_frame(app) or app
    entry_acc, entry, focused, menu, buttons = _scan_composer(frame)
    if entry_acc is None:
        return {"ok": False, "error": "composer entry not found"}
    if menu:
        return {"ok": False, "error": "composer obscured by menu", "entry": entry, "menu": menu}
    if focused:
        return {"ok": True, "focused": True, "entry": entry, "buttons": buttons, "method": "a11y-focus"}
    grab_ok = _safe(lambda: entry_acc.grab_focus(), False)
    deadline = time.time() + max(0.1, float(timeout))
    while time.time() < deadline:
        if _is_focused(entry_acc):
            return {"ok": True, "focused": True, "entry": entry, "buttons": buttons, "method": "a11y-focus", "grab_focus": bool(grab_ok)}
        time.sleep(0.04)
    return {
        "ok": False,
        "focused": _is_focused(entry_acc),
        "entry": entry,
        "buttons": buttons,
        "method": "a11y-focus",
        "grab_focus": bool(grab_ok),
        "error": "composer did not take focus",
    }


def main(argv):
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: x99-a11y.py <snapshot|messages|watch|composer-rect> ..."}))
        return 1
    cmd = argv[1]

    def arg(name, default=None):
        if name in argv:
            i = argv.index(name)
            if i + 1 < len(argv):
                return argv[i + 1]
        return default

    try:
        if cmd == "snapshot":
            res = cmd_snapshot()
        elif cmd == "messages":
            res = cmd_messages(arg("--uuid", "active"), arg("--title"), float(arg("--wait", "8")))
        elif cmd == "composer-rect":
            res = composer_info()
        elif cmd == "watch":
            bc = arg("--baseline-count")
            res = cmd_watch(arg("--uuid", "active"), arg("--title"), float(arg("--timeout", "180")), int(bc) if bc is not None else None)
        else:
            res = {"ok": False, "error": f"unknown command: {cmd}"}
    except Exception as e:
        res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))