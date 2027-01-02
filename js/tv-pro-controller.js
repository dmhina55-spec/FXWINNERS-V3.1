/* TradingView-style gestures for a klinecharts 9.8.x instance.
 * Usage: const c = FXWTVController.attach(chart, widgetElement); c.reset(); c.destroy();
 * Price scaling uses the library's internal y-axis object, so keep klinecharts pinned to 9.8.12. */
(function (root) {
  const ZOOM_SENSITIVITY = 0.0015;   // Desktop wheel/trackpad exponential curve
  const PINCH_SENSITIVITY = 1.0;     // Mobile 2-finger pinch ratio multiplier
  const INERTIA_FRICTION = 0.92;     // Mobile flick momentum decay
  const CROSSHAIR_HOLD_MS = 350;     // Long-press duration to summon draggable crosshair
  const HOLD_TOLERANCE = 10, TAP_MS = 220, TAP_PX = 8, DOUBLE_TAP_MS = 300, Y_STRETCH = 0.004;
  const MIN_SPACE = 1, MAX_SPACE = 49.99; // klinecharts rejects anything outside 1..50

  function attach(chart, host) {
    const ac = new AbortController();
    const on = (el, type, fn) => el.addEventListener(type, fn, { capture: true, passive: false, signal: ac.signal });
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    // Breathing room: 10% of pane height on top, 8% below (gap values are ratios of the data range).
    chart.setPaneOptions({ id: 'candle_pane', gap: { top: 0.10 / 0.82, bottom: 0.08 / 0.82 }, axisOptions: { scrollZoomEnabled: false } });
    chart.setBarSpace(6);

    /* ---------- geometry ---------- */
    const rect = (pane, pos) => { const el = chart.getDom(pane, pos); return el ? el.getBoundingClientRect() : null; };
    const inside = (r, x, y) => r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    const paneIds = () => chart.getAllDrawPanes().map((p) => p.getId()).filter((id) => id !== 'x_axis_pane');
    function hit(x, y) {
      for (const id of paneIds()) {
        if (inside(rect(id, 'main'), x, y)) return { pane: id, area: 'main' };
        if (inside(rect(id, 'yAxis'), x, y)) return { pane: id, area: 'yAxis' };
      }
      return null;
    }

    /* ---------- price scale ---------- */
    const yAxis = () => chart.getDrawPaneById('candle_pane').getAxisComponent();
    const isAuto = () => yAxis().getAutoCalcTickFlag();
    const repaint = () => chart.adjustPaneViewport(false, true, true, true);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fxw-auto';
    button.textContent = 'A';
    button.title = 'Auto price scale';
    host.appendChild(button);
    const sync = () => { const a = isAuto(); button.classList.toggle('active', a); button.setAttribute('aria-pressed', String(a)); };

    function setAuto() { yAxis().setAutoCalcTickFlag(true); repaint(); sync(); }
    function setRange(from, to) {
      if (!(to > from) || !Number.isFinite(to - from)) return;
      const axis = yAxis();
      const realFrom = axis.convertToRealValue(from), realTo = axis.convertToRealValue(to);
      axis.setRange({ from, to, range: to - from, realFrom, realTo, realRange: realTo - realFrom });
      repaint(); sync();
    }
    function stretch(factor) {
      const { from, to } = yAxis().getRange();
      const mid = (from + to) / 2, half = ((to - from) / 2) * factor;
      setRange(mid - half, mid + half);
    }
    function panPrice(dy) {
      const r = rect('candle_pane', 'main');
      if (!r || !r.height || isAuto()) return;
      const { from, to, range } = yAxis().getRange();
      const d = (dy * range) / r.height * (yAxis().isReverse() ? -1 : 1);
      setRange(from + d, to + d);
    }
    button.addEventListener('click', setAuto, { signal: ac.signal });
    ['touchstart', 'mousedown'].forEach((t) => button.addEventListener(t, (e) => e.stopPropagation(), { signal: ac.signal }));

    /* ---------- zoom ---------- */
    function zoomFactor(factor) { // klinecharts wants a multiplier: 1 = no change
      const bs = chart.getBarSpace();
      const next = clamp(bs * factor, MIN_SPACE, MAX_SPACE);
      return next === bs ? null : next / bs;
    }
    function zoomAt(factor, clientX, clientY) {
      const f = zoomFactor(factor), r = rect('candle_pane', 'main');
      if (f && r) chart.zoomAtCoordinate(f, { x: clientX - r.left, y: clientY - r.top });
    }
    function zoomLastBar(factor) {
      const f = zoomFactor(factor), data = chart.getDataList();
      if (f && data.length) chart.zoomAtTimestamp(f, data[data.length - 1].timestamp);
    }

    /* ---------- crosshair ---------- */
    let locked = false;
    const cross = { x: 0, y: 0 }; // client coordinates
    function showCross(x, y) {
      const panes = paneIds().map((id) => ({ id, r: rect(id, 'main') })).filter((p) => p.r);
      if (!panes.length) return;
      const first = panes[0].r, last = panes[panes.length - 1].r;
      cross.x = clamp(x, first.left, first.right - 1);
      cross.y = clamp(y, first.top, last.bottom - 1);
      const p = panes.find((q) => cross.y <= q.r.bottom) || panes[0];
      chart.executeAction('onCrosshairChange', { x: cross.x - p.r.left, y: Math.max(0, cross.y - p.r.top), paneId: p.id });
    }
    function hideCross() {
      locked = false;
      chart.executeAction('onCrosshairChange', { x: undefined, y: undefined });
    }

    /* ---------- kinetic glide ---------- */
    let frame = 0, clearTimer = 0;
    const stopGlide = () => { cancelAnimationFrame(frame); frame = 0; };
    function glide(v) {
      stopGlide();
      const step = () => {
        v *= INERTIA_FRICTION;
        if (Math.abs(v) < 0.2) { frame = 0; return; }
        chart.scrollByDistance(v);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }

    /* ---------- touch ---------- */
    const overlays = () => chart.getChartStore().getOverlayStore();
    // While a drawing is being placed, or one is selected, the library handles the touch itself.
    const editingDrawing = () => overlays().isDrawing() || Boolean(overlays().getClickInstanceInfo().instance);
    let g = null, pinch = null, holdTimer = 0, lastAxisTap = 0;
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = 0; };
    const dist = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);

    on(host, 'touchstart', (e) => {
      stopGlide(); cancelHold(); clearTimeout(clearTimer);
      const t = e.touches[0], h = hit(t.clientX, t.clientY);
      if (!h || (e.touches.length === 1 && editingDrawing())) { g = null; return; } // separators, drawings
      e.stopPropagation();

      if (e.touches.length >= 2) {
        const [a, b] = e.touches;
        pinch = { d: dist(a, b), vertical: Math.abs(b.clientY - a.clientY) > 2 * Math.abs(b.clientX - a.clientX) };
        g = null;
        e.preventDefault();
        return;
      }
      g = {
        ...h, id: t.identifier, x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, at: performance.now(),
        moved: 0, samples: [], mode: locked ? 'cross' : 'wait', cx: cross.x, cy: cross.y, wasLocked: locked,
      };
      if (!locked && h.area === 'main') {
        holdTimer = setTimeout(() => {
          if (!g || g.mode !== 'wait') return;
          g.mode = 'cross'; locked = true;
          showCross(g.x, g.y);
          g.cx = cross.x; g.cy = cross.y; g.x0 = g.x; g.y0 = g.y;
          navigator.vibrate?.(15);
        }, CROSSHAIR_HOLD_MS);
      }
    });

    on(host, 'touchmove', (e) => {
      if (pinch && e.touches.length >= 2) {
        e.preventDefault(); e.stopPropagation();
        const [a, b] = e.touches, d = dist(a, b);
        if (d > 0 && pinch.d > 0) {
          if (pinch.vertical) stretch(pinch.d / d);
          else zoomAt(1 + (d / pinch.d - 1) * PINCH_SENSITIVITY, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        }
        pinch.d = d;
        return;
      }
      if (!g) return;
      const t = Array.from(e.touches).find((x) => x.identifier === g.id);
      if (!t) return;
      e.preventDefault(); e.stopPropagation();
      const dx = t.clientX - g.x, dy = t.clientY - g.y;
      g.x = t.clientX; g.y = t.clientY;
      g.moved = Math.max(g.moved, Math.hypot(g.x - g.x0, g.y - g.y0));

      if (g.mode === 'cross') {
        if (g.moved >= TAP_PX) showCross(g.cx + g.x - g.x0, g.cy + g.y - g.y0);
        return;
      }
      if (g.area === 'yAxis') {
        g.mode = 'axis';
        if (g.pane === 'candle_pane') stretch(Math.exp(dy * Y_STRETCH));
        return;
      }
      if (g.mode === 'wait') {
        if (g.moved <= HOLD_TOLERANCE) return;
        cancelHold();
        g.mode = 'pan';
        chart.scrollByDistance(g.x - g.x0); // include the distance spent inside the tolerance
        if (g.pane === 'candle_pane') panPrice(g.y - g.y0);
      } else {
        chart.scrollByDistance(dx);
        if (g.pane === 'candle_pane') panPrice(dy);
      }
      const now = performance.now();
      g.samples.push({ x: g.x, t: now });
      while (g.samples.length > 2 && now - g.samples[0].t > 100) g.samples.shift();
    });

    function end(e) {
      cancelHold();
      if (pinch) {
        e.stopPropagation(); e.preventDefault();
        if (e.touches.length < 2) pinch = null;
        return;
      }
      if (!g || !Array.from(e.changedTouches).some((t) => t.identifier === g.id)) return;
      e.stopPropagation();
      const cur = g; g = null;
      const now = performance.now();
      const tap = e.type === 'touchend' && now - cur.at < TAP_MS && cur.moved < TAP_PX;

      if (cur.area === 'yAxis' && tap) {
        if (now - lastAxisTap < DOUBLE_TAP_MS) { e.preventDefault(); setAuto(); lastAxisTap = 0; } else lastAxisTap = now;
        return;
      }
      if (cur.mode === 'cross') {
        e.preventDefault(); // no emulated mouse events: the crosshair stays pinned
        if (cur.wasLocked && tap) hideCross();
        return;
      }
      if (cur.mode === 'pan') {
        e.preventDefault();
        const s = cur.samples;
        if (e.type === 'touchend' && s.length > 1 && now - s[s.length - 1].t < 80) {
          const a = s[0], b = s[s.length - 1];
          const vx = ((b.x - a.x) / Math.max(1, b.t - a.t)) * 16.7;
          if (Math.abs(vx) > 2) glide(vx);
        }
        return;
      }
      // A plain tap reaches the library as a click (indicator icons, drawing selection);
      // remove the hover crosshair it leaves behind.
      clearTimer = setTimeout(() => { if (!locked) hideCross(); }, 60);
    }
    on(host, 'touchend', end);
    on(host, 'touchcancel', end);
    on(host, 'contextmenu', (e) => { if (g || locked) { e.preventDefault(); e.stopPropagation(); } });
    // Stray mouse moves/leaves must not move a pinned crosshair.
    ['mousemove', 'mouseleave', 'mouseout'].forEach((type) => on(host, type, (e) => { if (locked) e.stopPropagation(); }));

    /* ---------- wheel ---------- */
    on(host, 'wheel', (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // horizontal trackpad swipe: library scrolls
      const h = hit(e.clientX, e.clientY);
      if (!h) return;
      e.preventDefault(); e.stopPropagation();
      stopGlide();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      const factor = Math.exp(-delta * ZOOM_SENSITIVITY);
      if (h.area === 'yAxis') { if (h.pane === 'candle_pane') stretch(1 / factor); return; }
      if (e.ctrlKey || e.metaKey) zoomAt(factor, e.clientX, e.clientY);
      else zoomLastBar(factor);
    });

    /* ---------- mouse: price-axis stretch and vertical pan ---------- */
    let m = null;
    on(host, 'mousedown', (e) => {
      stopGlide();
      const h = e.button === 0 && hit(e.clientX, e.clientY);
      if (h && h.pane === 'candle_pane') m = { area: h.area, y: e.clientY };
    });
    on(window, 'mousemove', (e) => {
      if (!m) return;
      if (!(e.buttons & 1)) { m = null; return; }
      const dy = e.clientY - m.y;
      m.y = e.clientY;
      if (!dy) return;
      if (m.area === 'yAxis') stretch(Math.exp(dy * Y_STRETCH));
      else if (!overlays().isDrawing() && !overlays().getPressedInstanceInfo().instance) panPrice(dy);
    });
    on(window, 'mouseup', () => { m = null; });
    on(host, 'dblclick', (e) => { const h = hit(e.clientX, e.clientY); if (h && h.area === 'yAxis') setAuto(); });

    // Theme or setting changes reset the library to auto scale; keep the button truthful.
    const poll = setInterval(sync, 400);
    sync();

    return {
      reset() { stopGlide(); cancelHold(); g = pinch = m = null; hideCross(); setAuto(); },
      destroy() { stopGlide(); cancelHold(); clearTimeout(clearTimer); clearInterval(poll); ac.abort(); button.remove(); },
    };
  }

  root.FXWTVController = { attach };
})(window);
