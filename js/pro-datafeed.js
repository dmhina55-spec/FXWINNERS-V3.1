/* klinecharts Pro datafeed over the existing FXWINNERS sources:
 * OANDA v20 REST (token/proxy saved on the home page) and Binance REST for BITCOIN. */
(function (root) {
  const SYMBOLS = [
    ['EURUSD', 5], ['GBPUSD', 5], ['USDJPY', 3], ['USDCHF', 5], ['AUDUSD', 5], ['USDCAD', 5], ['NZDUSD', 5],
    ['GOLD', 3], ['SILVER', 5], ['US OIL', 3], ['S&P 500', 1], ['NASDAQ', 1], ['US30', 1], ['BITCOIN', 2],
  ].map(([ticker, pricePrecision]) => ({
    ticker, shortName: ticker, name: ticker, pricePrecision,
    volumePrecision: ticker === 'BITCOIN' ? 3 : 0,
    exchange: ticker === 'BITCOIN' ? 'BINANCE' : 'OANDA', market: ticker === 'BITCOIN' ? 'crypto' : 'oanda',
  }));

  const PERIODS = [
    ['M1', 1, 'minute', '1m', 60], ['M5', 5, 'minute', '5m', 300], ['M15', 15, 'minute', '15m', 900],
    ['M30', 30, 'minute', '30m', 1800], ['H1', 1, 'hour', '1H', 3600], ['H4', 4, 'hour', '4H', 14400],
    ['D', 1, 'day', 'D', 86400], ['W', 1, 'week', 'W', 604800],
  ].map(([tf, multiplier, timespan, text, seconds]) => ({ tf, multiplier, timespan, text, seconds }));

  const OANDA = {
    EURUSD: 'EUR_USD', GBPUSD: 'GBP_USD', USDJPY: 'USD_JPY', USDCHF: 'USD_CHF', AUDUSD: 'AUD_USD', USDCAD: 'USD_CAD',
    NZDUSD: 'NZD_USD', GOLD: 'XAU_USD', SILVER: 'XAG_USD', 'US OIL': 'WTICO_USD', 'S&P 500': 'SPX500_USD',
    NASDAQ: 'NAS100_USD', US30: 'US30_USD',
  };
  const stored = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const periodOf = (p) => PERIODS.find((q) => q.text === p.text) || PERIODS[2];

  class FXWDatafeed {
    constructor({ onStatus = () => {}, onReset = () => {} } = {}) {
      this.onStatus = onStatus;
      this.onReset = onReset;
      this.fresh = true;   // next history call is the first page of a symbol/timeframe
      this.oldest = null;  // oldest loaded bar, ms
      this.stop = null;
      this.run = 0;
    }

    async searchSymbols(search = '') {
      const q = String(search).trim().toUpperCase();
      return SYMBOLS.filter((s) => s.ticker.includes(q));
    }

    async binance(tf, before, limit = 1000) {
      const interval = { M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '1h', H4: '4h', D: '1d', W: '1w' }[tf];
      const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=${interval}&limit=${limit}${before ? '&endTime=' + (before - 1) : ''}`);
      if (!r.ok) throw Error('Binance HTTP ' + r.status);
      return (await r.json()).map((k) => ({ timestamp: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
    }

    async oanda(ticker, tf, before, count = 1000) {
      const token = stored('token');
      if (!token) throw Error('No OANDA token: save it on the Home page under Data & Cloud');
      const base = (stored('proxy') || stored('env') || 'https://api-fxpractice.oanda.com').replace(/\/$/, '');
      const to = before ? '&to=' + new Date(before).toISOString() : '';
      const r = await fetch(`${base}/v3/instruments/${OANDA[ticker]}/candles?price=M&granularity=${tf}&count=${count}${to}`, {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (!r.ok) throw Error('OANDA HTTP ' + r.status);
      return (await r.json()).candles.map((c) => ({
        timestamp: Date.parse(c.time), open: +c.mid.o, high: +c.mid.h, low: +c.mid.l, close: +c.mid.c, volume: +c.volume,
      }));
    }

    load(symbol, tf, before, count) {
      return symbol.ticker === 'BITCOIN' ? this.binance(tf, before, count) : this.oanda(symbol.ticker, tf, before, count);
    }

    // Pro's from/to are ignored: they are wrong for weeks, and markets with weekends need a bar count.
    async getHistoryKLineData(symbol, period) {
      const first = this.fresh;
      this.fresh = false;
      if (first) { this.oldest = null; this.onStatus('Loading candles…'); }
      const run = this.run, tf = periodOf(period).tf, before = first ? undefined : this.oldest;
      // Never reject: Pro would stay stuck in its loading state.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          let bars = await this.load(symbol, tf, before);
          if (run !== this.run) return [];
          if (before) bars = bars.filter((b) => b.timestamp < before);
          if (bars.length) this.oldest = bars[0].timestamp;
          this.onStatus(`${symbol.ticker} ${period.text} · ${symbol.exchange} live`);
          return bars;
        } catch (e) {
          if (attempt === 2) this.onStatus(e.message + ' (pick the timeframe again to retry)', true);
          else await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1)));
        }
      }
      return [];
    }

    // Both sources are polled every 3 s, as the classic terminal does.
    subscribe(symbol, period, callback) {
      this.close();
      const run = this.run, { tf } = periodOf(period);
      let busy = false;
      const timer = setInterval(async () => {
        if (busy || document.hidden) return;
        busy = true;
        try {
          const bars = await this.load(symbol, tf, null, 4);
          if (run === this.run) bars.slice(-2).forEach(callback);
        } catch (e) {
          if (run === this.run) this.onStatus('Live feed: ' + e.message, true);
        }
        busy = false;
      }, 3000);
      this.stop = () => clearInterval(timer);
    }

    close() { if (this.stop) this.stop(); this.stop = null; }

    unsubscribe() {
      this.run++;
      this.close();
      this.fresh = true;
      this.onReset();
    }

    destroy() { this.run++; this.close(); }
  }

  root.FXWDatafeed = FXWDatafeed;
  root.FXW_SYMBOLS = SYMBOLS;
  root.FXW_PERIODS = PERIODS;
})(window);
