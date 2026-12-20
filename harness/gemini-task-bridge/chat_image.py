"""Chat-mode image generation in Gemini.app, driven only through Accessibility.

Flow (Accessibility with foreground checks, no clipboard):
new chat -> Chat mode -> Attach -> "Create image" -> attach all reference files through
one open panel (tucked into a screen corner) -> set the prompt -> pick an aspect ratio -> submit -> wait for image
cards -> card menu "Save image..." -> save panel into Downloads -> caller moves files.

Python 3.9+ standard library only.
"""
from __future__ import annotations

import contextlib
import ctypes
from pathlib import Path
import re
import time
from typing import Any, Callable, Iterable, Iterator

IMAGE_TOOL_TITLES = ("生成图片", "Create image", "Create images", "Create an image")
FILE_ITEM_TITLES = ("文件", "Files", "File", "Upload files")
ATTACH_DESCS = ("附加", "Attach", "Add files and tools")
REMOVE_TOOL_DESCS = ("移除工具", "Remove tool")
ASPECT_DESCS = ("图片宽高比", "Image aspect ratio", "Aspect ratio")
SAVE_IMAGE_PREFIXES = ("保存图片", "Save image", "Save Image")
DOWNLOADS_LABELS = ("下载", "Downloads")
SIDEBAR_DESCS = ("边栏", "Sidebar")
OPEN_TITLES = ("打开", "Open")
ATTACHMENT_PREVIEW_DESCS = ("Preview attachment", "预览附件")
CHAT_MODE_ID = "chat-input-mode-ask"
CARD_PREFIX = "tab_stop_rich_image_card_"
# A focused card's identifier grows suffixes, e.g. "..._card_0-tab_stop_rich_image_primary_edit-...".
CARD_ID_RE = re.compile(r"^tab_stop_rich_image_card_(\d+)(?:-|$)")
# Gemini can finish the text of a reply well before the image card shows up (seen >16 s while the
# window is covered). Only call a reply "text only" after it has stood still this long.
TEXT_ONLY_IDLE_S = 60.0
ASPECTS = ("1:1", "9:16", "3:4", "4:3", "16:9")
DOWNLOADS = Path.home() / "Downloads"


class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class _MultiSelectRefused(Exception):
    pass


def _cf_array(cf: Any, items: list[int]) -> int:
    """CFArray of AX elements (caller releases)."""
    cf.CFArrayCreate.restype = ctypes.c_void_p
    cf.CFArrayCreate.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.c_long, ctypes.c_void_p]
    callbacks = ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeArrayCallBacks"))
    values = (ctypes.c_void_p * len(items))(*items)
    return cf.CFArrayCreate(None, values, len(items), callbacks)


class ImageJobError(Exception):
    """A failed step. str(exc) is a short code such as ``image_tool_not_found``."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail


def _wait(fn: Callable[[], Any], timeout: float, step: float = 0.25) -> Any:
    deadline = time.monotonic() + timeout
    while True:
        value = fn()
        if value or time.monotonic() >= deadline:
            return value
        time.sleep(step)


class ChatImageDriver:
    """Uses a MacOSAXBridge instance (``br``) for raw AX calls."""

    def __init__(self, br: Any, pid: int, log: Callable[[str], None] | None = None) -> None:
        self.br = br
        self.pid = pid
        self.log = log or (lambda _msg: None)
        self.prompt_head = ""
        self.prompt_lines: set[str] = set()

    # ---------- small AX helpers ----------
    def _s(self, el: int, attr: str) -> str:
        return self.br._get_str(el, attr)

    def _app(self) -> int:
        return self.br._app_el(self.pid, 3.0)

    def _release(self, *els: int | None) -> None:
        for el in els:
            if el:
                self.br.cf.CFRelease(el)

    def _find(self, root: int, pred: Callable[[int, str], bool], depth: int = 40,
              nodes: int = 6000, skip_menubar: bool = False) -> int | None:
        """First matching descendant (retained). Walks the whole tree, optionally skipping the menu bar."""
        br, found = self.br, [None]
        arr_tid = br.cf.CFArrayGetTypeID()
        count = [0]

        def rec(el: int, d: int) -> bool:
            if d > depth or count[0] >= nodes:
                return False
            count[0] += 1
            role = self._s(el, "AXRole")
            if skip_menubar and role == "AXMenuBar":
                return False
            if pred(el, role):
                br.cf.CFRetain(el)
                found[0] = el
                return True
            ch = br._copy_attr(el, "AXChildren")
            if not ch:
                return False
            try:
                if br.cf.CFGetTypeID(ch) != arr_tid:
                    return False
                for i in range(min(int(br.cf.CFArrayGetCount(ch)), 300)):
                    if rec(int(br.cf.CFArrayGetValueAtIndex(ch, i)), d + 1):
                        return True
            finally:
                br.cf.CFRelease(ch)
            return False

        rec(root, 0)
        return found[0]

    def _all(self, root: int, pred: Callable[[int, str], bool], depth: int = 40, nodes: int = 6000) -> list[int]:
        """All matching descendants (retained), in tree order."""
        out: list[int] = []

        def visit(el: int, role: str) -> bool:
            if pred(el, role):
                self.br.cf.CFRetain(el)
                out.append(el)
            return False

        self._find(root, visit, depth=depth, nodes=nodes, skip_menubar=True)
        return out

    def _require_background(self) -> None:
        if self.br.is_frontmost(self.pid):
            raise ImageJobError("gemini_in_use")

    def _press(self, el: int, action: str = "AXPress") -> None:
        self._require_background()
        if self.br.perform_action(el, action) != 0:
            raise ImageJobError("ax_press_failed", action)

    def _button(self, root: int, descs: Iterable[str]) -> int | None:
        names = tuple(descs)
        return self._find(root, lambda el, r: r == "AXButton" and (
            self._s(el, "AXDescription").strip() in names or self._s(el, "AXTitle").strip() in names),
            skip_menubar=True)

    def _menu_item(self, app: int, titles: Iterable[str], prefix: bool = False) -> int | None:
        names = tuple(titles)

        def match(el: int, r: str) -> bool:
            if r != "AXMenuItem":
                return False
            t = self._s(el, "AXTitle").strip()
            return t.startswith(names) if prefix else t in names

        return self._find(app, match, skip_menubar=True)

    def _menu_host(self, trigger: int) -> int | None:
        """Gemini puts an open SwiftUI menu on the trigger's nearest hosting view."""
        parent = self.br._copy_attr(trigger, "AXParent")
        for _ in range(8):
            if not parent:
                return None
            if self._s(parent, "AXSubrole") == "AXHostingView":
                return parent
            old = parent
            parent = self.br._copy_attr(old, "AXParent")
            self._release(old)
        self._release(parent)
        return None

    def _local_menu_item(self, host: int, titles: tuple[str, ...], prefix: bool) -> int | None:
        # The menu is usually the last child. Walking the whole chat here can keep
        # an always-on-top menu over another app for several seconds.
        children = self._children(host)
        try:
            for menu in reversed(children):
                if self._s(menu, "AXRole") != "AXMenu":
                    continue
                items = self._children(menu)
                try:
                    for item in items:
                        if self._s(item, "AXRole") != "AXMenuItem":
                            continue
                        title = self._s(item, "AXTitle").strip()
                        matches = title.startswith(titles) if prefix else title in titles
                        if matches:
                            self.br.cf.CFRetain(item)
                            return item
                finally:
                    self._release(*items)
        finally:
            self._release(*children)
        return None

    def _choose_menu(self, app: int, trigger: int, titles: tuple[str, ...], error: str,
                     *, context: bool = False) -> None:
        self._require_background()
        host = self._menu_host(trigger)
        try:
            for attempt in range(2):
                if host:
                    item = self._local_menu_item(host, titles, context)
                else:
                    item = self._menu_item(app, titles, prefix=context)
                if item and attempt == 0:
                    self._release(item)
                    raise ImageJobError("gemini_in_use")
                if not item:
                    self._require_background()
                    if context:
                        # AXShowMenu can block until the menu closes. Only shorten the
                        # timeout on this card, then confirm by finding the menu item.
                        timeout = self.br.ax.AXUIElementSetMessagingTimeout
                        timeout(trigger, 0.005)
                        try:
                            self.br.perform_action(trigger, "AXShowMenu")
                        finally:
                            timeout(trigger, 0.0)
                    else:
                        self._press(trigger)
                    if host:
                        item = _wait(lambda: self._local_menu_item(host, titles, context), 0.25, 0.005)
                    if not item:
                        item = _wait(lambda: self._menu_item(app, titles, prefix=context), 3 + 2 * attempt)
                if item:
                    try:
                        self._press(item)
                    finally:
                        self._release(item)
                    return
            raise ImageJobError(error, titles[0])
        finally:
            self._release(host)

    def _window(self, app: int, ident: str) -> int | None:
        return self._find(app, lambda el, r: r == "AXWindow" and self._s(el, "AXIdentifier") == ident, depth=1)

    def _main(self, app: int) -> int:
        win = self.br._find_main_window(app)
        if not win:
            raise ImageJobError("no_main_window")
        return win

    def _rows(self, outline: int) -> list[int]:
        return self._children(outline, "AXRows")

    def _children(self, el: int, attr: str = "AXChildren") -> list[int]:
        cf = self.br.cf
        ref = self.br._copy_attr(el, attr)
        if not ref:
            return []
        try:
            if cf.CFGetTypeID(ref) != cf.CFArrayGetTypeID():
                return []
            rows = [int(cf.CFArrayGetValueAtIndex(ref, i)) for i in range(int(cf.CFArrayGetCount(ref)))]
            for r in rows:
                cf.CFRetain(r)
            return rows
        finally:
            cf.CFRelease(ref)

    def _row_texts(self, row: int) -> list[str]:
        return self.br._collect_texts(row, max_depth=4)

    def _select_row(self, outline: int, text: str) -> bool:
        rows = self._rows(outline)
        try:
            for r in rows:
                if text in self._row_texts(r):
                    self._require_background()
                    return self.br.ax.AXUIElementSetAttributeValue(r, self.br._attr("AXSelected"), self.br._k_true) == 0
            return False
        finally:
            self._release(*rows)

    def _outline(self, root: int, *names: str) -> int | None:
        return self._find(root, lambda el, r: r == "AXOutline" and (
            self._s(el, "AXDescription") in names or self._s(el, "AXIdentifier") in names))

    def _cancel_panel(self, panel: int) -> None:
        if self.br.is_frontmost(self.pid):
            return
        btn = self._find(panel, lambda el, r: self._s(el, "AXIdentifier") == "CancelButton")
        if btn:
            try:
                if not self.br.is_frontmost(self.pid):
                    self.br.perform_action(btn, "AXPress")
            finally:
                self._release(btn)

    @contextlib.contextmanager
    def _file_panel(self, app: int, ident: str, trigger: Callable[[], None]) -> Iterator[int]:
        """Only move, edit or cancel the specific panel opened by this operation."""
        self._require_background()
        if self._window_present(app, "open-panel") or self._window_present(app, "save-panel"):
            raise ImageJobError("gemini_in_use")
        was_hidden = self.br.is_hidden(self.pid)
        trigger()
        panel = _wait(lambda: self._window(app, ident), 10, 0.01)
        if not panel:
            raise ImageJobError("file_panel_not_opened" if ident == "open-panel" else "save_panel_not_opened")
        try:
            self._require_background()
            self._tuck(app, panel)
            yield panel
        except Exception:
            self._cancel_panel(panel)
            raise
        finally:
            self._release(panel)
            self._restore_hidden(app, was_hidden, ident)

    def _restore_hidden(self, app: int, was_hidden: bool, ident: str) -> None:
        # AppKit can unhide Gemini when presenting a file panel. Hiding the
        # panel itself removes its controls from AX and can leave it stuck.
        if not was_hidden or self.br.is_frontmost(self.pid) or self.br.is_hidden(self.pid):
            return
        if _wait(lambda: not self._window_present(app, ident), 1.0, 0.05):
            if not self.br.is_frontmost(self.pid):
                self.br.set_hidden(self.pid, True)

    def _count(self, root: int, pred: Callable[[int, str], bool]) -> int:
        els = self._all(root, pred)
        self._release(*els)
        return len(els)

    def _card_indices(self, root: int) -> list[int]:
        found: set[int] = set()

        def visit(el: int, _r: str) -> bool:
            m = CARD_ID_RE.match(self._s(el, "AXIdentifier"))
            if m:
                found.add(int(m.group(1)))
            return False

        self._find(root, visit, skip_menubar=True)
        return sorted(found)

    def _card_index(self, el: int) -> int | None:
        m = CARD_ID_RE.match(self._s(el, "AXIdentifier"))
        return int(m.group(1)) if m else None

    def _attachment_names(self, win: int) -> list[str]:
        """File names of the composer's attachments, in display order (the name is the chip's AXHelp)."""
        els = self._all(win, lambda el, r: r == "AXButton" and self._s(el, "AXDescription") in ATTACHMENT_PREVIEW_DESCS)
        try:
            return [self._s(el, "AXHelp") for el in els]
        finally:
            self._release(*els)

    def _attachment_count(self, win: int) -> int:
        return len(self._attachment_names(win))

    def _clear_composer(self) -> None:
        """Drop leftover attachments: "New chat" on an empty chat keeps its draft, but leaving
        for another conversation and coming back to a new chat discards it."""
        convs = []
        try:
            convs = [c.get("title") for c in (self.br.list_conversations(self.pid).get("conversations") or [])]
        except Exception:
            pass
        for title in [t for t in convs if t][:3]:
            ok, _ = self.br.open_conversation(self.pid, title, timeout_s=5.0)
            if ok:
                break
        if not self.br.press_new_chat(self.pid, timeout_s=4.0):
            raise ImageJobError("new_chat_failed")
        time.sleep(0.8)

    # ---------- steps ----------
    def start(self) -> None:
        self._require_background()
        ok, _ = self.br.ensure_main_window_silent(self.pid)
        if not ok:
            raise ImageJobError("no_main_window")
        if not self.br.press_new_chat(self.pid, timeout_s=4.0):
            raise ImageJobError("new_chat_failed")
        app = self._app()
        try:
            win = self._main(app)
            try:
                left = _wait(lambda: self._attachment_names(win), 1.0)
                if left:
                    self.log(f"clearing leftover attachments: {left}")
                    self._release(win)
                    win = 0
                    self._clear_composer()
                    win = self._main(app)
                    if self._attachment_names(win):
                        raise ImageJobError("composer_not_clean", ", ".join(self._attachment_names(win)))
                mode = _wait(lambda: self._find(win, lambda el, r: self._s(el, "AXIdentifier") == CHAT_MODE_ID), 4)
                if mode:
                    try:
                        if not self.br._get_bool(mode, "AXSelected", False):
                            self._press(mode)
                    finally:
                        self._release(mode)
                if not self._has_image_tool(win):
                    self._choose_attach_item(app, win, IMAGE_TOOL_TITLES)
                    if not _wait(lambda: self._has_image_tool(win), 5):
                        raise ImageJobError("image_tool_not_found")
            finally:
                if win:
                    self._release(win)
        finally:
            self._release(app)

    def _has_image_tool(self, win: int) -> bool:
        el = self._button(win, REMOVE_TOOL_DESCS)
        self._release(el)
        return el is not None

    def _choose_attach_item(self, app: int, win: int, titles: tuple[str, ...]) -> None:
        attach = self._button(win, ATTACH_DESCS)
        if not attach:
            raise ImageJobError("attach_button_not_found")
        try:
            self._choose_menu(app, attach, titles, "attach_menu_item_not_found")
        finally:
            self._release(attach)

    def attach(self, staged: Path) -> None:
        self.attach_files([staged])

    def attach_refs(self, staged: list[Path]) -> None:
        """Attach every reference, in the given order, with as few file panels as possible."""
        want = [f.name for f in staged]
        if not want:
            return
        self.attach_files(staged)
        have = self._current_attachments()
        if have == want:
            return
        # Multi-selection came in another order (or partly): start clean, one panel per file.
        self.log(f"attachment order {have} != {want}; attaching one by one")
        self._clear_composer()
        self.start()
        for f in staged:
            self.attach_files([f])
        have = self._current_attachments()
        if have != want:
            raise ImageJobError("attachment_order_mismatch", f"expected {want}, got {have}")

    def _current_attachments(self) -> list[str]:
        app = self._app()
        try:
            win = self._main(app)
            try:
                return self._attachment_names(win)
            finally:
                self._release(win)
        finally:
            self._release(app)

    def attach_files(self, staged: list[Path]) -> None:
        """Attach files that sit directly in ~/Downloads through ONE open panel.

        Selecting every file at once means the system file panel shows up once per job
        instead of once per reference image. Falls back to one panel per file if the
        multi-selection is refused."""
        if not staged:
            return
        app = self._app()
        try:
            win = self._main(app)
            try:
                before = self._attachment_count(win)

                def open_files() -> None:
                    self._choose_attach_item(app, win, FILE_ITEM_TITLES)

                with self._file_panel(app, "open-panel", open_files) as panel:
                    side = self._outline(panel, *SIDEBAR_DESCS)
                    if not side:
                        raise ImageJobError("file_panel_sidebar_not_found")
                    try:
                        if not any(self._select_row(side, label) for label in DOWNLOADS_LABELS):
                            raise ImageJobError("file_panel_downloads_not_found")
                    finally:
                        self._release(side)
                    names = [f.name for f in staged]

                    def pick() -> bool:
                        lv = self._outline(panel, "ListView", "列表视图", "list view")
                        if not lv:
                            return False
                        try:
                            return self._select_rows(lv, names)
                        finally:
                            self._release(lv)

                    if not _wait(pick, 8, 0.4):
                        if len(staged) > 1:
                            raise _MultiSelectRefused()
                        raise ImageJobError("file_panel_file_not_found", staged[0].name)
                    time.sleep(0.4)
                    open_btn = self._find(panel, lambda el, r: r == "AXButton" and (
                        self._s(el, "AXIdentifier") == "OKButton" or self._s(el, "AXTitle") in OPEN_TITLES))
                    if not open_btn or not _wait(lambda: self.br._get_bool(open_btn, "AXEnabled", False), 3):
                        self._release(open_btn)
                        raise ImageJobError("file_panel_open_disabled")
                    try:
                        self._press(open_btn)
                    finally:
                        self._release(open_btn)
                want = before + len(staged)
                if not _wait(lambda: self._attachment_count(win) >= want, 20 + 5 * len(staged), 0.5):
                    raise ImageJobError("ref_attach_failed", ", ".join(f.name for f in staged))
            finally:
                self._release(win)
        except _MultiSelectRefused:
            if not _wait(lambda: not self._window_present(app, "open-panel"), 3):
                raise ImageJobError("file_panel_not_closed")
            for f in staged:
                self.attach_files([f])
        finally:
            self._release(app)

    def _tuck(self, app: int, panel: int) -> None:
        """Push a file panel into the bottom-left corner. macOS keeps a ~40 pt sliver on screen,
        but the panel no longer covers the user's work. Not remembered for the next panel."""
        try:
            ax = self.br.ax
            ax.AXValueCreate.restype = ctypes.c_void_p
            ax.AXValueCreate.argtypes = [ctypes.c_int, ctypes.c_void_p]
            pt = _CGPoint(-100000.0, 100000.0)
            val = ax.AXValueCreate(1, ctypes.byref(pt))  # kAXValueCGPointType
            if val:
                try:
                    # AppKit animates AXPosition when enhanced accessibility is
                    # enabled. Restore Gemini's own flag even if the panel vanishes.
                    attr = self.br._attr("AXEnhancedUserInterface")
                    enhanced = self.br._get_bool(app, "AXEnhancedUserInterface")
                    try:
                        if enhanced:
                            ax.AXUIElementSetAttributeValue(app, attr, self.br._k_false)
                        ax.AXUIElementSetAttributeValue(panel, self.br._attr("AXPosition"), val)
                    finally:
                        if enhanced:
                            ax.AXUIElementSetAttributeValue(app, attr, self.br._k_true)
                finally:
                    self.br.cf.CFRelease(val)
        except Exception:
            pass  # cosmetic only

    def _window_present(self, app: int, ident: str) -> bool:
        w = self._window(app, ident)
        self._release(w)
        return w is not None

    def _select_rows(self, outline: int, names: list[str]) -> bool:
        """Select exactly the rows whose texts contain each name; True if all were found and selected."""
        rows = self._rows(outline)
        try:
            chosen = []
            for name in names:
                hit = next((r for r in rows if name in self._row_texts(r)), None)
                if hit is None:
                    return False
                chosen.append(hit)
            self._require_background()
            if len(chosen) == 1:
                return self.br.ax.AXUIElementSetAttributeValue(chosen[0], self.br._attr("AXSelected"), self.br._k_true) == 0
            arr = _cf_array(self.br.cf, chosen)
            try:
                if self.br.ax.AXUIElementSetAttributeValue(outline, self.br._attr("AXSelectedRows"), arr) != 0:
                    return False
            finally:
                self.br.cf.CFRelease(arr)
            sel = self.br._copy_attr(outline, "AXSelectedRows")
            if not sel:
                return False
            try:
                return int(self.br.cf.CFArrayGetCount(sel)) == len(chosen)
            finally:
                self.br.cf.CFRelease(sel)
        finally:
            self._release(*rows)

    def submit(self, prompt: str, aspect: str | None, upload_wait: float = 90.0,
               expected_attachments: list[str] | None = None) -> None:
        self.prompt_head = prompt.strip().splitlines()[0][:24]
        self.prompt_lines = {ln.strip() for ln in prompt.splitlines() if ln.strip()}
        app = self._app()
        try:
            win = self._main(app)
            try:
                ta = self.br._find_composer(win)
                if not ta:
                    raise ImageJobError("composer_not_found")
                try:
                    self._require_background()
                    if self._s(ta, "AXValue").strip():
                        raise ImageJobError("gemini_in_use")
                    cf_text = self.br._cfstr(prompt)
                    try:
                        err = self.br.ax.AXUIElementSetAttributeValue(ta, self.br._attr("AXValue"), cf_text)
                    finally:
                        self.br.cf.CFRelease(cf_text)
                    if err != 0 or not self._s(ta, "AXValue").startswith(prompt[:32]):
                        raise ImageJobError("prompt_set_failed")
                finally:
                    self._release(ta)
                if aspect:
                    self._set_aspect(app, win, aspect)
                send = _wait(lambda: self._find(win, self.br._is_send_button, depth=20), upload_wait, 0.5)
                if not send:
                    raise ImageJobError("send_button_disabled")
                if expected_attachments is not None:
                    have = self._attachment_names(win)
                    if have != expected_attachments:
                        # Never send someone else's leftover file along with this job.
                        self._release(send)
                        raise ImageJobError("attachment_count_mismatch",
                                            f"expected {expected_attachments}, composer has {have}")
                try:
                    # Upload can take up to 90 s. Never submit a changed draft.
                    current = self.br._find_composer(win)
                    try:
                        if not current or self._s(current, "AXValue") != prompt:
                            raise ImageJobError("gemini_in_use")
                    finally:
                        self._release(current)
                    self._press(send)
                finally:
                    self._release(send)

                def started() -> bool:
                    if self.br._has_stop_button(win):
                        return True
                    ta2 = self.br._find_composer(win)
                    try:
                        return bool(ta2) and not self._s(ta2, "AXValue").strip()
                    finally:
                        self._release(ta2)

                if not _wait(started, 6, 0.2):
                    raise ImageJobError("submit_unconfirmed")
            finally:
                self._release(win)
        finally:
            self._release(app)

    def _set_aspect(self, app: int, win: int, aspect: str) -> None:
        btn = _wait(lambda: self._button(win, ASPECT_DESCS), 4)
        if not btn:
            raise ImageJobError("aspect_button_not_found")
        try:
            self._choose_menu(app, btn, (aspect,), "aspect_not_available")
            time.sleep(0.5)
        finally:
            self._release(btn)

    def wait_cards(self, timeout: float) -> tuple[list[int], str]:
        """Wait for generation to end. Returns (image card indices, reply text)."""
        app = self._app()
        try:
            win = self._main(app)
            try:
                deadline = time.monotonic() + timeout
                last: list[int] = []
                stable = 0
                idle_reply, idle_since = None, 0.0
                paused = False
                last_title = None
                while time.monotonic() < deadline:
                    if self.br.is_frontmost(self.pid):
                        paused = True
                        last, stable, idle_reply = [], 0, None
                        time.sleep(1.0)
                        continue
                    title = self.title()
                    if paused and (not last_title or title != last_title):
                        raise ImageJobError("gemini_in_use")
                    last_title, paused = title, False
                    busy = self.br._has_stop_button(win)
                    cards = self._card_indices(win)
                    if not busy and cards:
                        stable = stable + 1 if cards == last else 0
                        if stable >= 2:
                            return cards, self.reply_text()
                    elif not busy:
                        # No image yet. Only give up once Gemini has written a reply and it has
                        # stood still for TEXT_ONLY_IDLE_S; an empty reply means it is still working.
                        reply = self.reply_text()
                        if not reply or reply != idle_reply:
                            idle_reply, idle_since = reply, time.monotonic()
                        elif time.monotonic() - idle_since >= TEXT_ONLY_IDLE_S:
                            return [], reply
                    else:
                        idle_reply = None
                    last = cards
                    time.sleep(2.0)
                if paused:
                    raise ImageJobError("gemini_in_use")
                raise ImageJobError("image_wait_timeout", self.reply_text())
            finally:
                self._release(win)
        finally:
            self._release(app)

    def reply_text(self) -> str:
        try:
            res = self.br.poll_conversation(self.pid)
        except Exception:
            return ""
        lines = [ln for ln in (res.get("text") or "").splitlines()
                 if ln.strip() and ln.strip() not in REMOVE_TOOL_DESCS + ATTACHMENT_PREVIEW_DESCS]
        if self.prompt_head:
            for i in range(len(lines) - 1, -1, -1):  # keep only what follows the last copy of our prompt
                if lines[i].startswith(self.prompt_head):
                    lines = lines[i + 1:]
                    break
        lines = [ln for ln in lines if ln.strip() not in self.prompt_lines]  # our own message
        return "\n".join(lines)[-2000:]

    def save_card(self, index: int, stem: str) -> Path:
        """Save image card ``index`` as ~/Downloads/<stem>.<ext>; returns the saved path."""
        target = DOWNLOADS / stem
        app = self._app()
        try:
            def open_save() -> None:
                win = self._main(app)
                try:
                    card = self._find(win, lambda el, r: self._card_index(el) == index, skip_menubar=True)
                    if not card:
                        raise ImageJobError("image_card_not_found", str(index))
                    try:
                        self._choose_menu(app, card, SAVE_IMAGE_PREFIXES, "save_menu_not_found", context=True)
                    finally:
                        self._release(card)
                finally:
                    self._release(win)

            with self._file_panel(app, "save-panel", open_save) as panel:
                self._save_location_downloads(app, panel)
                field = self._find(panel, lambda el, r: self._s(el, "AXIdentifier") == "saveAsNameTextField")
                if not field:
                    raise ImageJobError("save_name_field_not_found")
                try:
                    suffix = Path(self._s(field, "AXValue")).suffix.lower()
                    name = stem + (suffix if suffix in (".jpeg", ".jpg", ".png", ".webp", ".gif") else ".jpeg")
                    target = DOWNLOADS / name
                    self._require_background()
                    cf_name = self.br._cfstr(name)
                    try:
                        self.br.ax.AXUIElementSetAttributeValue(field, self.br._attr("AXValue"), cf_name)
                    finally:
                        self.br.cf.CFRelease(cf_name)
                    if self._s(field, "AXValue") != name:
                        raise ImageJobError("save_name_set_failed")
                finally:
                    self._release(field)
                ok = self._find(panel, lambda el, r: self._s(el, "AXIdentifier") == "OKButton")
                if not ok:
                    raise ImageJobError("save_button_not_found")
                try:
                    self._press(ok)
                finally:
                    self._release(ok)

            def landed() -> bool:
                try:
                    s1 = target.stat().st_size
                    time.sleep(0.4)
                    return s1 > 0 and target.stat().st_size == s1
                except OSError:
                    return False

            if not _wait(landed, 30, 0.5):
                raise ImageJobError("saved_file_not_found", target.name)
            return target
        finally:
            self._release(app)

    def _save_location_downloads(self, app: int, panel: int) -> None:
        where = self._find(panel, lambda el, r: self._s(el, "AXIdentifier") == "where popup")
        if not where:
            raise ImageJobError("save_location_popup_not_found")
        try:
            if self._s(where, "AXValue") in DOWNLOADS_LABELS:
                return
            side = self._outline(panel, *SIDEBAR_DESCS)
            if side:
                try:
                    any(self._select_row(side, label) for label in DOWNLOADS_LABELS)
                finally:
                    self._release(side)
                if _wait(lambda: self._s(where, "AXValue") in DOWNLOADS_LABELS, 3):
                    return
            self._press(where)
            item = _wait(lambda: self._find(where, lambda el, r: r == "AXMenuItem" and
                                            self._s(el, "AXTitle") in DOWNLOADS_LABELS), 3)
            if item:
                try:
                    self._press(item)
                finally:
                    self._release(item)
            if not _wait(lambda: self._s(where, "AXValue") in DOWNLOADS_LABELS, 3):
                self.br.perform_action(where, "AXCancel")
                raise ImageJobError("save_location_not_downloads", self._s(where, "AXValue"))
        finally:
            self._release(where)

    def title(self) -> str:
        return self.br.get_window_title(self.pid) or ""


def run_job(br: Any, pid: int, *, prompt: str, staged_refs: list[Path], aspect: str | None,
            wait_s: float, name_prefix: str, log: Callable[[str], None] | None = None) -> dict[str, Any]:
    """Run one image job. Saved files land in ~/Downloads as ``<name_prefix>-<i>.<ext>``."""
    drv = ChatImageDriver(br, pid, log)
    t0 = time.monotonic()
    drv.start()
    drv.attach_refs(list(staged_refs))
    drv.submit(prompt, aspect, expected_attachments=[f.name for f in staged_refs])
    try:
        cards, reply = drv.wait_cards(wait_s)
    except ImageJobError as exc:
        if exc.code != "gemini_in_use":
            exc.detail = f"[Gemini chat: {drv.title()}] {exc.detail}".strip()
        raise
    title = drv.title()
    if not cards:
        raise ImageJobError("no_image_generated", f"[Gemini chat: {title}] {reply}".strip())
    saved = [str(drv.save_card(i, f"{name_prefix}-{n + 1}")) for n, i in enumerate(cards)]
    return {"saved": saved, "chatTitle": title, "reply": reply, "seconds": round(time.monotonic() - t0, 1)}
