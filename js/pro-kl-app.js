/* Boots klinecharts Pro for pro.html. window.fxwPro.destroy() releases everything. */
(function () {
  const $ = (id) => document.getElementById(id);
  const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const status = (text, bad) => { $('msg').textContent = text; $('msg').classList.toggle('bad', Boolean(bad)); };

  function boot() {
    const lib = window.klinecharts, Pro = window.klinechartspro;
    if (!lib || !Pro) { status('Chart library failed to load. Check your connection or open the Classic terminal.', true); return; }

    const ac = new AbortController();
    const host = $('chart');
    let saved = {};
    try { saved = JSON.parse(read('fxw_pro_kl')) || {}; } catch (e) {}
    const symbol = window.FXW_SYMBOLS.find((s) => s.ticker === saved.sym) || window.FXW_SYMBOLS.find((s) => s.ticker === 'BITCOIN');
    const period = window.FXW_PERIODS.find((p) => p.text === saved.tf) || window.FXW_PERIODS[2];
    const theme = read('fxw_theme') === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;

    let controller = null;
    const datafeed = new window.FXWDatafeed({ onStatus: status, onReset: () => controller && controller.reset() });

    // KLineChartPro does not expose its core chart, so capture it as it is created.
    let chart = null;
    const init = lib.init;
    lib.init = (...args) => (chart = init(...args));
    let pro;
    try {
      pro = new Pro.KLineChartPro({
        container: host, symbol, period, periods: window.FXW_PERIODS, datafeed, theme,
        locale: 'en-US', timezone: 'Africa/Dar_es_Salaam', watermark: 'FXWINNERS',
        drawingBarVisible: window.innerWidth > 700,
        mainIndicators: ['MA'], subIndicators: symbol.ticker === 'BITCOIN' ? ['VOL'] : [],
      });
    } finally { lib.init = init; }

    const widget = host.querySelector('.klinecharts-pro-widget');
    if (chart && widget) controller = window.FXWTVController.attach(chart, widget);
    else status('Gesture controls could not attach to the chart.', true);

    const remember = () => write('fxw_pro_kl', JSON.stringify({ sym: pro.getSymbol().ticker, tf: pro.getPeriod().text }));
    addEventListener('pagehide', remember, { signal: ac.signal });
    document.addEventListener('visibilitychange', remember, { signal: ac.signal });
    addEventListener('storage', (e) => {
      if (e.key !== 'fxw_theme' || (e.newValue !== 'light' && e.newValue !== 'dark')) return;
      document.documentElement.dataset.theme = e.newValue;
      pro.setTheme(e.newValue);
    }, { signal: ac.signal });

    window.fxwPro = {
      pro, chart, datafeed,
      destroy() {
        remember();
        ac.abort();
        controller?.destroy();
        datafeed.destroy();
        if (widget) lib.dispose(widget);
        host.innerHTML = '';
        window.fxwPro = null;
      },
    };
  }

  boot();
})();
