// ========= 主圖「查無資料」 overlay =========
function showNoDataOverlay(message) {
  const container = document.getElementById('chart');
  if (!container) return;

  if (!container.style.position || container.style.position === 'static') {
    container.style.position = 'relative';
  }

  let node = document.getElementById('noDataMsg');
  if (!node) {
    node = document.createElement('div');
    node.id = 'noDataMsg';
    container.appendChild(node);
  }
  node.textContent = message || '查無此股票或目前無資料';
}

function clearNoDataOverlay() {
  const node = document.getElementById('noDataMsg');
  if (node) node.remove();
}

// ========= 主類別 =========
class StockChart {
  constructor() {
    // 單一圖
    this.chart = null;
    this.volumeChart = null;
    this.candlestickSeries = null;
    this.volumeSeries = null;

    // 比較圖
    this.compareChart = null;
    this.compareSeries = {}; // symbol -> lineSeries

    this.currentSymbol = '1101.TW';
    this.currentTimeframe = '3M';
    this.indicators = {};

    // 觀察清單
    this.watchlist = new Set();

    // HUD 快取
    this.closeAt = new Map(); // ts(sec) -> close
    this.volAt = new Map();   // ts(sec) -> volume

    this.init();
  }

  // -------- 初始化 --------
  init() {
    if (typeof LightweightCharts === 'undefined') {
      console.error('LightweightCharts 未載入');
      return;
    }
    this.createCharts();
    this.createCompareChart();
    this.setupEventListeners();

    // 預設把 currentSymbol 加入 watchlist
    this.watchlist.add(this.currentSymbol);
    this.renderSymbolTabs();

    // 初次載入
    setTimeout(() => this.loadStockData(), 300);
  }

  createCharts() {
    const chartContainer = document.getElementById('chart');
    const volumeContainer = document.getElementById('volumeChart');

    this.chart = LightweightCharts.createChart(chartContainer, {
      width: chartContainer.clientWidth || 800,
      height: chartContainer.clientHeight || 400,
      layout: { background: { color: '#10141b' }, textColor: '#e7edf6' },
      grid: { vertLines: { color: '#202733' }, horzLines: { color: '#202733' } },
      rightPriceScale: { borderColor: '#2a313c' },
      timeScale: { borderColor: '#2a313c', timeVisible: true, secondsVisible: false },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });

    this.candlestickSeries = this.chart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderUpColor: '#22c55e',
      borderDownColor: '#ef4444',
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });

    this.volumeChart = LightweightCharts.createChart(volumeContainer, {
      width: volumeContainer.clientWidth || 800,
      height: volumeContainer.clientHeight || 150,
      layout: { background: { color: '#0f141b' }, textColor: '#dfe6f3' },
      grid: { vertLines: { color: '#202733' }, horzLines: { color: '#202733' } },
      rightPriceScale: { borderColor: '#2a313c' },
      timeScale: { borderColor: '#2a313c', visible: false },
    });

    this.volumeSeries = this.volumeChart.addHistogramSeries({
      color: '#26a69a',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    this.volumeChart.priceScale('').applyOptions({
      scaleMargins: { top: 0.2, bottom: 0 },
    });

    // 單一圖時間軸同步
    const sync = (src, dst) => {
      src.timeScale().subscribeVisibleTimeRangeChange(() => {
        const r = src.timeScale().getVisibleRange();
        if (r) dst.timeScale().setVisibleRange(r);
      });
    };
    sync(this.chart, this.volumeChart);
    sync(this.volumeChart, this.chart);

    // 十字線 HUD
    const onMove = (param) => this.updateCrosshairHUD(param);
    this.chart.subscribeCrosshairMove(onMove);
    this.volumeChart.subscribeCrosshairMove(onMove);

    // RWD
    window.addEventListener('resize', () => {
      this.chart.applyOptions({
        width: chartContainer.clientWidth,
        height: chartContainer.clientHeight,
      });
      this.volumeChart.applyOptions({
        width: volumeContainer.clientWidth,
        height: volumeContainer.clientHeight,
      });
      const cmp = document.getElementById('compareChart');
      if (this.compareChart && cmp) {
        this.compareChart.applyOptions({
          width: cmp.clientWidth,
          height: cmp.clientHeight,
        });
      }
    });
  }

  createCompareChart() {
    const cmp = document.getElementById('compareChart');
    this.compareChart = LightweightCharts.createChart(cmp, {
      width: cmp.clientWidth || 800,
      height: cmp.clientHeight || 320,
      layout: { background: { color: '#10141b' }, textColor: '#e7edf6' },
      grid: { vertLines: { color: '#202733' }, horzLines: { color: '#202733' } },
      rightPriceScale: { borderColor: '#2a313c' },
      timeScale: { borderColor: '#2a313c', timeVisible: true, secondsVisible: false },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
  }

  // -------- UI 綁定 --------
  setupEventListeners() {
    const loadBtn = document.getElementById('loadBtn');
    loadBtn &&
      loadBtn.addEventListener('click', () => {
        const val = document.getElementById('stockSymbol').value;
        this.currentSymbol = this.normalizeSymbol(val);
        if (!this.currentSymbol) return;
        this.watchlist.add(this.currentSymbol);
        this.renderSymbolTabs();
        this.loadStockData();
      });

    const symInput = document.getElementById('stockSymbol');
    symInput &&
      symInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          this.currentSymbol = this.normalizeSymbol(e.target.value);
          if (!this.currentSymbol) return;
          this.watchlist.add(this.currentSymbol);
          this.renderSymbolTabs();
          this.loadStockData();
        }
      });

    const tf = document.getElementById('timeframe');
    tf &&
      tf.addEventListener('change', (e) => {
        this.currentTimeframe = e.target.value;
        // 只有沒勾自訂日期時才跟著 timeframe
        const useCustom = document.getElementById('useCustom')?.checked;
        if (!useCustom) {
          this.loadStockData();
          const tabCompare = document.getElementById('tabCompare');
          if (tabCompare && tabCompare.classList.contains('active')) {
            this.loadCompareChart();
          }
        }
      });

    // 自訂日期：勾選或修改時立即重新載入
    const useCustom = document.getElementById('useCustom');
    const startDate = document.getElementById('startDate');
    const endDate = document.getElementById('endDate');

    const reloadIfReady = () => {
      const s = startDate.value;
      const e = endDate.value;
      if (!useCustom.checked || !s || !e) return;
      this.loadStockData();
      const tabCompare = document.getElementById('tabCompare');
      if (tabCompare && tabCompare.classList.contains('active')) {
        this.loadCompareChart();
      }
    };

    useCustom &&
      useCustom.addEventListener('change', () => {
        // 勾自訂時，不再自動依 timeframe 改變
        reloadIfReady();
      });
    startDate && startDate.addEventListener('change', reloadIfReady);
    endDate && endDate.addEventListener('change', reloadIfReady);

    // 指標
    document
      .querySelectorAll('.indicator-checkbox')
      .forEach((cb) => cb.addEventListener('change', () => this.loadStockData()));

    const fitBtn = document.getElementById('fitContent');
    fitBtn &&
      fitBtn.addEventListener('click', () => {
        this.chart.timeScale().fitContent();
        this.volumeChart.timeScale().fitContent();
      });

    const resetBtn = document.getElementById('resetZoom');
    resetBtn &&
      resetBtn.addEventListener('click', () => {
        this.chart.timeScale().resetTimeScale();
        this.volumeChart.timeScale().resetTimeScale();
      });

    // 觀察清單加入
    const addBtn = document.getElementById('watchAddBtn');
    const addInput = document.getElementById('watchAddInput');
    const doAdd = () => {
      const val = this.normalizeSymbol(addInput.value);
      if (!val) return;
      this.watchlist.add(val);
      this.renderSymbolTabs();
      addInput.value = '';
      this.setStatus(`已加入觀察清單：${val}`);
    };
    addBtn && addBtn.addEventListener('click', doAdd);
    addInput &&
      addInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') doAdd();
      });

    // 分頁 tab
    const tabSingle = document.getElementById('tabSingle');
    const tabCompare = document.getElementById('tabCompare');
    const paneSingle = document.getElementById('mainChartPane');
    const paneCompare = document.getElementById('comparePane');

    tabSingle &&
      tabSingle.addEventListener('click', () => {
        tabSingle.classList.add('active');
        tabCompare.classList.remove('active');
        paneSingle.classList.remove('hidden');
        paneCompare.classList.add('hidden');
      });

    tabCompare &&
      tabCompare.addEventListener('click', () => {
        tabCompare.classList.add('active');
        tabSingle.classList.remove('active');
        paneCompare.classList.remove('hidden');
        paneSingle.classList.add('hidden');
        this.loadCompareChart();
      });
  }

  // -------- 觀察清單 tab --------
  renderSymbolTabs() {
    const container = document.getElementById('symbolTabs');
    if (!container) return;
    container.innerHTML = '';

    if (!this.watchlist.size) return;

    this.watchlist.forEach((sym) => {
      const chip = document.createElement('button');
      chip.className = 'chip' + (sym === this.currentSymbol ? ' active' : '');
      chip.title = '切換到 ' + sym;

      const label = document.createElement('span');
      label.textContent = sym;

      const close = document.createElement('span');
      close.className = 'chip-close';
      close.textContent = '✕';
      close.title = '從觀察清單移除';

      // 點 tab：切換股票
      chip.addEventListener('click', () => {
        this.currentSymbol = sym;
        const input = document.getElementById('stockSymbol');
        if (input) input.value = sym;
        this.renderSymbolTabs();
        this.loadStockData();
      });

      // 點叉叉：刪除，不要觸發切換事件
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteSymbol(sym);
      });

      chip.appendChild(label);
      chip.appendChild(close);
      container.appendChild(chip);
    });
  }

  deleteSymbol(sym) {
    this.watchlist.delete(sym);

    const tabCompare = document.getElementById('tabCompare');
    const isCompare = tabCompare && tabCompare.classList.contains('active');

    if (this.currentSymbol === sym) {
      if (this.watchlist.size) {
        const next = Array.from(this.watchlist)[0];
        this.currentSymbol = next;
        const input = document.getElementById('stockSymbol');
        if (input) input.value = next;
        this.renderSymbolTabs();
        this.loadStockData();
      } else {
        this.currentSymbol = '';
        this.renderSymbolTabs();

        if (this.candlestickSeries) this.candlestickSeries.setData([]);
        if (this.volumeSeries) this.volumeSeries.setData([]);
        this.clearIndicators();
        this.closeAt.clear();
        this.volAt.clear();
        this.renderHUD(null, null, null, true);
        showNoDataOverlay('尚未選擇股票');
        this.setStatus('請輸入股票代碼並載入');
      }
    } else {
      this.renderSymbolTabs();
    }

    if (isCompare) {
      this.loadCompareChart();
    }
  }

  // -------- 共用工具 --------
  setStatus(msg) {
    const el = document.getElementById('status');
    if (el) el.textContent = msg;
  }

  normalizeSymbol(raw) {
    let s = (raw || '').trim().toUpperCase();
    if (!s) return '';
    if (/^\d{4}$/.test(s)) {
      s = s + '.TW';
    }
    return s;
  }

  getTimeframeDays() {
    const map = { '1D': 1, '5D': 5, '1M': 30, '3M': 90, '6M': 180, '1Y': 365, '2Y': 730 };
    return map[this.currentTimeframe] || 90;
  }

  getDateRange() {
    const days = this.getTimeframeDays();
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - days);
    const fmt = (d) => d.toISOString().slice(0, 10);
    return { startISO: fmt(start), endISO: fmt(end) };
  }

  isoToTs(s) {
    return Math.floor(new Date(s).getTime() / 1000);
  }

  clearIndicators() {
    Object.keys(this.indicators).forEach((k) => {
      try {
        this.chart.removeSeries(this.indicators[k]);
      } catch (e) {}
    });
    this.indicators = {};
  }

  // -------- 單一圖：載入資料 --------
  async loadStockData() {
    try {
      if (!this.candlestickSeries || !this.volumeSeries) {
        console.error('系列尚未初始化');
        return;
      }

      const symbol = this.normalizeSymbol(this.currentSymbol) || '1101.TW';
      this.currentSymbol = symbol;
      const symInput = document.getElementById('stockSymbol');
      if (symInput) symInput.value = symbol;
      this.watchlist.add(symbol);
      this.renderSymbolTabs();

      // 讀取日期區間
      const useCustom = document.getElementById('useCustom')?.checked;
      const sdInput = document.getElementById('startDate');
      const edInput = document.getElementById('endDate');
      let startISO, endISO;

      if (useCustom) {
        startISO = sdInput.value;
        endISO = edInput.value;
        if (!startISO || !endISO) {
          this.setStatus('請輸入完整自訂日期區間');
          showNoDataOverlay('請輸入完整自訂日期區間');
          return;
        }
      } else {
        const r = this.getDateRange();
        startISO = r.startISO;
        endISO = r.endISO;
        // 把 timeframe 推算結果同步顯示在日期輸入框（方便使用者）
        if (sdInput && !sdInput.value) sdInput.value = startISO;
        if (edInput && !edInput.value) edInput.value = endISO;
      }

      this.setStatus(`載入 ${symbol}（${useCustom ? '自訂區間' : this.currentTimeframe}）…`);

      clearNoDataOverlay();

      const url = `/api/prices?symbol=${encodeURIComponent(
        symbol
      )}&start=${startISO}&end=${endISO}`;

      const res = await fetch(url);
      const js = await res.json();
      if (!res.ok) throw new Error(js.error || 'API /api/prices 失敗');

      const items = js.items || [];

      if (!items.length) {
        this.candlestickSeries.setData([]);
        this.volumeSeries.setData([]);
        this.clearIndicators();
        this.closeAt.clear();
        this.volAt.clear();
        this.renderHUD(null, null, null, true);
        showNoDataOverlay(`查無此股票或目前無資料：${symbol}`);
        this.setStatus(`查無此股票或目前無資料：${symbol}`);
        return;
      }

      const candles = items.map((d) => ({
        time: this.isoToTs(d.time),
        open: +d.open,
        high: +d.high,
        low: +d.low,
        close: +d.close,
      }));

      const volumes = items.map((d) => ({
        time: this.isoToTs(d.time),
        value: +(d.volume || 0),
        color: +d.close >= +d.open ? '#22c55e' : '#ef4444',
      }));

      this.candlestickSeries.setData(candles);
      this.volumeSeries.setData(volumes);

      this.chart.timeScale().fitContent();
      this.volumeChart.timeScale().fitContent();

      // HUD 快取
      this.closeAt.clear();
      this.volAt.clear();
      candles.forEach((d) => this.closeAt.set(Number(d.time), +d.close));
      volumes.forEach((d) => this.volAt.set(Number(d.time), +d.value));

      // 指標
      await this.loadIndicators(symbol, startISO, endISO);

      // HUD 顯示最後一根
      const last = candles[candles.length - 1];
      if (last) {
        this.renderHUD(last.time, last, this.volAt.get(Number(last.time)));
      }

      this.setStatus(`完成：${symbol}（${candles.length} 筆）`);
    } catch (err) {
      console.error(err);
      this.setStatus('載入失敗：' + err.message);
      showNoDataOverlay('載入失敗：' + err.message);
    }
  }

  async loadIndicators(symbol, startISO, endISO) {
    const needSMA = [];
    const needEMA = [];
    if (document.getElementById('sma20').checked) needSMA.push(20);
    if (document.getElementById('sma50').checked) needSMA.push(50);
    if (document.getElementById('ema12').checked) needEMA.push(12);
    if (document.getElementById('ema26').checked) needEMA.push(26);
    const useBB = document.getElementById('bollinger').checked ? 20 : 0;

    const url =
      `/api/indicators?symbol=${encodeURIComponent(
        symbol
      )}&start=${startISO}&end=${endISO}` +
      `&sma=${needSMA.join(',')}&ema=${needEMA.join(',')}&bb=${useBB}&k=2`;

    const res = await fetch(url);
    const js = await res.json();
    if (!res.ok) throw new Error(js.error || 'API /api/indicators 失敗');

    this.clearIndicators();

    const toLine = (arr) =>
      (arr || [])
        .filter((x) => x.value != null)
        .map((x) => ({
          time: this.isoToTs(x.time),
          value: +x.value,
        }));

    // SMA
    if (js.sma) {
      if (js.sma['20']) {
        const s = this.chart.addLineSeries({ lineWidth: 2, color: '#3b82f6' });
        s.setData(toLine(js.sma['20']));
        this.indicators.sma20 = s;
      }
      if (js.sma['50']) {
        const s = this.chart.addLineSeries({ lineWidth: 2, color: '#f59e0b' });
        s.setData(toLine(js.sma['50']));
        this.indicators.sma50 = s;
      }
    }

    // EMA
    if (js.ema) {
      if (js.ema['12']) {
        const s = this.chart.addLineSeries({ lineWidth: 2, color: '#a855f7' });
        s.setData(toLine(js.ema['12']));
        this.indicators.ema12 = s;
      }
      if (js.ema['26']) {
        const s = this.chart.addLineSeries({ lineWidth: 2, color: '#10b981' });
        s.setData(toLine(js.ema['26']));
        this.indicators.ema26 = s;
      }
    }

    // 布林帶
    if (js.bb) {
      const upper = this.chart.addLineSeries({ lineWidth: 1, color: '#94a3b8' });
      const middle = this.chart.addLineSeries({ lineWidth: 2, color: '#cbd5e1' });
      const lower = this.chart.addLineSeries({ lineWidth: 1, color: '#94a3b8' });
      upper.setData(toLine(js.bb.upper));
      middle.setData(toLine(js.bb.middle));
      lower.setData(toLine(js.bb.lower));
      this.indicators.bbUpper = upper;
      this.indicators.bbMiddle = middle;
      this.indicators.bbLower = lower;
    }
  }

  // -------- 比較圖：多股票收盤價正規化 --------
  async loadCompareChart() {
    if (!this.compareChart) return;

    Object.values(this.compareSeries).forEach((s) => {
      try {
        this.compareChart.removeSeries(s);
      } catch (e) {}
    });
    this.compareSeries = {};

    if (!this.watchlist.size) {
      this.setStatus('比較圖：請先加入觀察清單股票');
      return;
    }

    const useCustom = document.getElementById('useCustom')?.checked;
    const sdInput = document.getElementById('startDate');
    const edInput = document.getElementById('endDate');
    let startISO, endISO;

    if (useCustom && sdInput.value && edInput.value) {
      startISO = sdInput.value;
      endISO = edInput.value;
    } else {
      const r = this.getDateRange();
      startISO = r.startISO;
      endISO = r.endISO;
    }

    const colors = ['#22c55e', '#3b82f6', '#f97316', '#e11d48', '#a855f7', '#14b8a6'];
    let idx = 0;
    let anyData = false;

    for (const sym of this.watchlist) {
      try {
        const url = `/api/prices?symbol=${encodeURIComponent(
          sym
        )}&start=${startISO}&end=${endISO}`;
        const res = await fetch(url);
        const js = await res.json();
        if (!res.ok) throw new Error(js.error || 'API 失敗');

        const items = js.items || [];
        if (!items.length) {
          console.warn('比較圖：', sym, '無資料');
          continue;
        }

        const firstClose = +items[0].close || 0;
        if (!firstClose) continue;

        const lineData = items.map((d) => ({
          time: this.isoToTs(d.time),
          value: (+d.close / firstClose) * 100.0,
        }));

        const series = this.compareChart.addLineSeries({
          lineWidth: 2,
          color: colors[idx % colors.length],
          title: sym,
        });
        series.setData(lineData);
        this.compareSeries[sym] = series;
        idx += 1;
        anyData = true;
      } catch (e) {
        console.error('載入比較圖資料失敗：', sym, e);
      }
    }

    if (!anyData) {
      this.setStatus('比較圖：目前觀察清單中股票皆無資料');
    } else {
      this.setStatus('比較圖：以各股票區間第一天收盤價 = 100 顯示相對走勢');
    }
  }

  // -------- HUD --------
  updateCrosshairHUD(param) {
    if (!param || param.time == null) {
      this.renderHUD(null, null, null, true);
      return;
    }
    const ts = Number(param.time);
    let kline = null;
    if (param.seriesData && typeof param.seriesData.get === 'function') {
      kline = param.seriesData.get(this.candlestickSeries) || null;
    }

    const ohlc = kline
      ? { open: kline.open, high: kline.high, low: kline.low, close: kline.close }
      : { open: undefined, high: undefined, low: undefined, close: this.closeAt.get(ts) };

    const vol = this.volAt.get(ts);
    this.renderHUD(ts, ohlc, vol);
  }

  renderHUD(ts, ohlc, volume, clear = false) {
    const fmtDate = (t) => {
      if (!t && t !== 0) return '—';
      const d = new Date(t * 1000);
      return d.toISOString().slice(0, 10);
    };
    const p = (x) => (x == null || isNaN(x) ? '—' : Number(x).toFixed(2));
    const v = (n) => {
      if (n == null || isNaN(n)) return '—';
      const num = Number(n);
      if (num >= 1e8) return (num / 1e8).toFixed(2) + ' 億';
      if (num >= 1e4) return (num / 1e4).toFixed(2) + ' 萬';
      return String(num);
    };

    if (clear) {
      this._setText('crosshairTime', '—');
      this._setText('crosshairOpen', '—');
      this._setText('crosshairHigh', '—');
      this._setText('crosshairLow', '—');
      this._setText('crosshairPrice', '—');
      this._setText('crosshairVolume', '—');
      return;
    }

    this._setText('crosshairTime', fmtDate(ts));
    this._setText('crosshairOpen', p(ohlc?.open));
    this._setText('crosshairHigh', p(ohlc?.high));
    this._setText('crosshairLow', p(ohlc?.low));
    this._setText('crosshairPrice', p(ohlc?.close));
    this._setText('crosshairVolume', v(volume));
  }

  _setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }
}

// -------- 啟動 --------
document.addEventListener('DOMContentLoaded', () => {
  window.stockChart = new StockChart();
});
