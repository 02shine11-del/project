<script>
class StockChart {
  constructor() {
    this.chart = null;
    this.volumeChart = null;
    this.indicatorChart = null;
    this.candlestickSeries = null;
    this.volumeSeries = null;

    this.currentSymbol = 'AAPL';
    this.currentTimeframe = '1Y';
    this.indicators = {};
    this.drawings = [];
    this.currentTool = null;
    this.isDrawing = false;
    this.drawingStart = null;

    // 供 HUD 快取
    this.closeAt = new Map();  // key: 秒級 timestamp, val: close
    this.volAt   = new Map();  // key: 秒級 timestamp, val: volume

    this.init();
  }

  init() {
    if (typeof LightweightCharts === 'undefined') {
      console.error('TradingView Lightweight Charts 庫未載入');
      return;
    }
    this.createCharts();
    this.setupEventListeners();

    // 初次載入
    setTimeout(() => this.loadStockData(), 500);
  }

  createCharts() {
    const chartContainer  = document.getElementById('chart');
    const volumeContainer = document.getElementById('volumeChart');

    // 主 K 線圖
    this.chart = LightweightCharts.createChart(chartContainer, {
      width : chartContainer.clientWidth  || 800,
      height: chartContainer.clientHeight || 400,
      layout: { background: { color: '#1a1a1a' }, textColor: '#ffffff' },
      grid  : { vertLines: { color: '#2d2d2d' }, horzLines: { color: '#2d2d2d' } },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#404040' },
      timeScale: { borderColor: '#404040', timeVisible: true, secondsVisible: false },
    });

    // 量能圖
    this.volumeChart = LightweightCharts.createChart(volumeContainer, {
      width : volumeContainer.clientWidth  || 800,
      height: volumeContainer.clientHeight || 150,
      layout: { background: { color: '#1a1a1a' }, textColor: '#ffffff' },
      grid  : { vertLines: { color: '#2d2d2d' }, horzLines: { color: '#2d2d2d' } },
      rightPriceScale: { borderColor: '#404040' },
      timeScale: { borderColor: '#404040', visible: false },
    });

    // 系列
    this.candlestickSeries = this.chart.addCandlestickSeries({
      upColor: '#27ae60', downColor: '#e74c3c',
      borderUpColor: '#27ae60', borderDownColor: '#e74c3c',
      wickUpColor: '#27ae60', wickDownColor: '#e74c3c',
    });

    this.volumeSeries = this.volumeChart.addHistogramSeries({
      color: '#26a69a',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });

    // 同步時間軸
    this.chart.timeScale().subscribeVisibleTimeRangeChange(() => {
      const r = this.chart.timeScale().getVisibleRange();
      if (r) this.volumeChart.timeScale().setVisibleRange(r);
    });
    this.volumeChart.timeScale().subscribeVisibleTimeRangeChange(() => {
      const r = this.volumeChart.timeScale().getVisibleRange();
      if (r) this.chart.timeScale().setVisibleRange(r);
    });

    // 十字線 → HUD
    this.chart.subscribeCrosshairMove((param) => this.updateCrosshairHUD(param));

    // RWD
    this.resizeCharts();
    window.addEventListener('resize', () => this.resizeCharts());
  }

  resizeCharts() {
    const chartContainer = document.querySelector('.chart-container');
    const containerWidth  = chartContainer.clientWidth;
    const containerHeight = chartContainer.clientHeight;

    const volumeHeight = 150;
    const chartHeight  = Math.max(160, containerHeight - volumeHeight);

    this.chart.applyOptions({ width: containerWidth, height: chartHeight });
    this.volumeChart.applyOptions({ width: containerWidth, height: volumeHeight });
  }

  setupEventListeners() {
    // 載入
    const loadBtn = document.getElementById('loadBtn');
    if (loadBtn) loadBtn.addEventListener('click', () => {
      const symbol = document.getElementById('stockSymbol').value.toUpperCase();
      if (symbol) { this.currentSymbol = symbol; this.loadStockData(); }
    });

    // 代碼 Enter
    const symInput = document.getElementById('stockSymbol');
    if (symInput) symInput.addEventListener('keypress', e => {
      if (e.key === 'Enter') {
        const symbol = e.target.value.toUpperCase();
        if (symbol) { this.currentSymbol = symbol; this.loadStockData(); }
      }
    });

    // 週期
    const tf = document.getElementById('timeframe');
    if (tf) tf.addEventListener('change', e => {
      this.currentTimeframe = e.target.value;
      this.loadStockData();
    });

    // 指標
    document.querySelectorAll('.indicator-checkbox').forEach(cb => {
      cb.addEventListener('change', e => this.toggleIndicator(e.target.id, e.target.checked));
    });

    // 縮放
    const zi = document.getElementById('zoomIn');
    const zo = document.getElementById('zoomOut');
    const rz = document.getElementById('resetZoom');
    const fc = document.getElementById('fitContent');
    zi && zi.addEventListener('click', () => this.zoomIn());
    zo && zo.addEventListener('click', () => this.zoomOut());
    rz && rz.addEventListener('click', () => this.resetZoom());
    fc && fc.addEventListener('click', () => this.fitContent());

    // 繪圖工具（保留）
    const tools = ['trendLine','horizontalLine','verticalLine','rectangle','clearDrawings'];
    tools.forEach(id=>{
      const el = document.getElementById(id);
      if (!el) return;
      if (id==='clearDrawings') el.addEventListener('click',()=>this.clearDrawings());
      else el.addEventListener('click',()=>this.setDrawingTool(id));
    });

    const chartDom = document.getElementById('chart');
    chartDom && chartDom.addEventListener('click', e => this.handleChartClick(e));
  }

  // ========= 資料載入 =========
  async loadStockData() {
    try {
      if (!this.candlestickSeries || !this.volumeSeries) {
        console.error('圖表系列未初始化');
        return;
      }

      // 目前用假資料；接 API 時替換
      const data = this.generateMockData();

      // 設定圖資料
      this.candlestickSeries.setData(data.candlestick);
      this.volumeSeries.setData(data.volume);

      // 更新快取給 HUD 用
      this.closeAt.clear();
      this.volAt.clear();
      data.candlestick.forEach(d => this.closeAt.set(Number(d.time), +d.close));
      data.volume.forEach(d => this.volAt.set(Number(d.time), +d.value));

      // 首屏 HUD：顯示最後一根
      if (data.candlestick.length) {
        const last = data.candlestick[data.candlestick.length-1];
        this.renderHUD(last.time, {
          open:last.open, high:last.high, low:last.low, close:last.close
        }, this.volAt.get(Number(last.time)));
      }

      // 頁面其他資訊
      this.updateStockInfo(data.candlestick);

      // 指標
      this.updateIndicators(data.candlestick);

      // 視圖
      this.chart.timeScale().fitContent();
      this.volumeChart.timeScale().fitContent();

    } catch (err) {
      console.error('載入股票數據失敗:', err);
      console.error(err.stack);
    }
  }

  // 假資料（UNIX 秒 timestamp）
  generateMockData() {
    const days = Math.min(this.getTimeframeDays(), 100);
    const candlestick = [];
    const volume = [];
    let basePrice = 150 + Math.random() * 100;
    const now = new Date();

    for (let i=0;i<days;i++){
      const date = new Date(now);
      date.setDate(date.getDate() - (days - i - 1));
      const ts = Math.floor(date.getTime()/1000);

      const vol = 0.02;
      const open = basePrice;
      const change = (Math.random()-0.5)*basePrice*vol;
      const close = open + change;
      const high = Math.max(open, close) + Math.random()*basePrice*vol*0.5;
      const low  = Math.min(open, close) - Math.random()*basePrice*vol*0.5;

      candlestick.push({
        time: ts,
        open:+open.toFixed(2), high:+high.toFixed(2),
        low:+low.toFixed(2), close:+close.toFixed(2),
      });
      volume.push({
        time: ts,
        value: Math.floor(Math.random()*10000000)+1000000,
        color: close>open ? '#27ae60' : '#e74c3c',
      });

      basePrice = close;
    }
    return { candlestick, volume };
  }

  getTimeframeDays(){
    const m = {'1D':1,'5D':5,'1M':30,'3M':90,'6M':180,'1Y':365,'2Y':730};
    return m[this.currentTimeframe] || 365;
  }

  // ========= HUD =========
  updateCrosshairHUD(param){
    // 滑出圖面
    if (!param || param.time == null) {
      this.renderHUD(null,null,null,true);
      return;
    }

    // 從 seriesData 讀取本根 K 值；較新版本使用 seriesData
    const kline = param.seriesData?.get(this.candlestickSeries);
    const ts = Number(param.time);

    // 從快取抓成交量
    const vol = this.volAt.get(ts);

    // 若 kline 沒回（極少數情況），用快取 close 補
    const payload = kline ? {
      open : kline.open,
      high : kline.high,
      low  : kline.low,
      close: kline.close,
    } : {
      open : undefined,
      high : undefined,
      low  : undefined,
      close: this.closeAt.get(ts),
    };

    this.renderHUD(ts, payload, vol);
  }

  // 實作 HUD：若頁面沒有 <div id="hud">，就退回更新 crosshairTime/Price/Volume 三處
  renderHUD(ts, ohlc, volume, clear=false){
    const hud = document.getElementById('hud');

    const fmtDate = (t)=>{
      if (!t && t!==0) return '—';
      const d = new Date(t*1000);
      return d.toISOString().slice(0,10);
    };
    const p = (x)=> (x==null ? '—' : Number(x).toFixed(2));
    const v = (n)=>{
      if (n==null) return '—';
      if (n>=1e8) return (n/1e8).toFixed(2)+' 億';
      if (n>=1e4) return (n/1e4).toFixed(2)+' 萬';
      return String(n);
    };

    if (hud){
      if (clear){
        hud.textContent = '—';
        return;
      }
      hud.innerHTML = `
        <span class="dim">時間：</span><span class="val">${fmtDate(ts)}</span>
        <span class="dim">開：</span><span class="val">${p(ohlc?.open)}</span>
        <span class="dim">高：</span><span class="val">${p(ohlc?.high)}</span>
        <span class="dim">低：</span><span class="val">${p(ohlc?.low)}</span>
        <span class="dim">收：</span><span class="val">${p(ohlc?.close)}</span>
        <span class="dim">量：</span><span class="val">${v(volume)}</span>
      `;
      return;
    }

    // 後備：維持你原本的三個欄位
    if (clear){
      this._setText('crosshairTime','--');
      this._setText('crosshairPrice','--');
      this._setText('crosshairVolume','--');
      return;
    }
    this._setText('crosshairTime', fmtDate(ts));
    this._setText('crosshairPrice', ohlc?.close==null ? '--' : `$${p(ohlc.close)}`);
    this._setText('crosshairVolume', volume==null ? '--' : v(volume));
  }

  _setText(id, text){
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  // ========= 其他 UI =========
  updateStockInfo(data){
    if (!data?.length) return;
    const latest = data[data.length-1];
    const prev   = data[data.length-2];
    const cur = latest.close;
    const chg = prev ? cur - prev.close : 0;
    const pct = prev ? (chg/prev.close)*100 : 0;

    this._setText('currentPrice', `$${cur.toFixed(2)}`);
    this._setText('priceChange', `${chg>=0?'+':''}${chg.toFixed(2)}`);
    this._setText('percentChange', `(${pct>=0?'+':''}${pct.toFixed(2)}%)`);

    const cc = chg>=0 ? 'positive' : 'negative';
    const pc = document.getElementById('priceChange');
    const pp = document.getElementById('percentChange');
    if (pc) pc.className = cc;
    if (pp) pp.className = cc;
  }

  setDrawingTool(tool){
    document.querySelectorAll('.tool-btn').forEach(b=>b.classList.remove('active'));
    if (this.currentTool===tool) this.currentTool=null;
    else { this.currentTool=tool; const el=document.getElementById(tool); el&&el.classList.add('active'); }
  }
  handleChartClick(e){ if (!this.currentTool) return; /* 可擴充 */ }
  clearDrawings(){ this.drawings = []; }

  toggleIndicator(id, enabled){ enabled ? this.addIndicator(id) : this.removeIndicator(id); }

  addIndicator(id){
    const data = this.candlestickSeries.data();
    if (!data?.length) return;
    switch(id){
      case 'sma20':
        this.indicators.sma20 = this.chart.addLineSeries({ color:'#2196F3', lineWidth:2 });
        this.indicators.sma20.setData(this.calculateSMA(data,20));
        break;
      case 'sma50':
        this.indicators.sma50 = this.chart.addLineSeries({ color:'#FF9800', lineWidth:2 });
        this.indicators.sma50.setData(this.calculateSMA(data,50));
        break;
      case 'ema12':
        this.indicators.ema12 = this.chart.addLineSeries({ color:'#9C27B0', lineWidth:2 });
        this.indicators.ema12.setData(this.calculateEMA(data,12));
        break;
      case 'ema26':
        this.indicators.ema26 = this.chart.addLineSeries({ color:'#E91E63', lineWidth:2 });
        this.indicators.ema26.setData(this.calculateEMA(data,26));
        break;
      case 'bollinger':
        const bb = this.calculateBollingerBands(data,20,2);
        this.indicators.bollingerUpper  = this.chart.addLineSeries({ color:'#607D8B', lineWidth:1 });
        this.indicators.bollingerLower  = this.chart.addLineSeries({ color:'#607D8B', lineWidth:1 });
        this.indicators.bollingerMiddle = this.chart.addLineSeries({ color:'#607D8B', lineWidth:2 });
        this.indicators.bollingerUpper.setData(bb.upper);
        this.indicators.bollingerLower.setData(bb.lower);
        this.indicators.bollingerMiddle.setData(bb.middle);
        break;
    }
  }

  removeIndicator(id){
    const rm = (k)=>{ if (this.indicators[k]) { this.chart.removeSeries(this.indicators[k]); delete this.indicators[k]; } };
    switch(id){
      case 'sma20': rm('sma20'); break;
      case 'sma50': rm('sma50'); break;
      case 'ema12': rm('ema12'); break;
      case 'ema26': rm('ema26'); break;
      case 'bollinger':
        ['bollingerUpper','bollingerLower','bollingerMiddle'].forEach(rm);
        break;
    }
  }

  updateIndicators(data){
    document.querySelectorAll('.indicator-checkbox:checked').forEach(cb=>{
      this.removeIndicator(cb.id);
      this.addIndicator(cb.id);
    });
  }

  calculateSMA(data, n){
    const out = [];
    let sum = 0;
    for (let i=0;i<data.length;i++){
      sum += data[i].close;
      if (i>=n) sum -= data[i-n].close;
      if (i>=n-1) out.push({ time:data[i].time, value: sum/n });
    }
    return out;
  }

  calculateEMA(data, n){
    const out = [];
    const k = 2/(n+1);
    let ema = data[0].close;
    out.push({ time:data[0].time, value: ema });
    for (let i=1;i<data.length;i++){
      ema = (data[i].close-ema)*k + ema;
      out.push({ time:data[i].time, value: ema });
    }
    return out;
  }

  calculateBollingerBands(data, n, stdK){
    const sma = this.calculateSMA(data, n);
    const upper=[], lower=[], middle=[];
    for (let i=0;i<sma.length;i++){
      const idx = i + n - 1;
      let s2 = 0;
      for (let j=0;j<n;j++){
        const diff = data[idx-j].close - sma[i].value;
        s2 += diff*diff;
      }
      const std = Math.sqrt(s2/n);
      middle.push({ time:sma[i].time, value: sma[i].value });
      upper.push({ time:sma[i].time, value: sma[i].value + stdK*std });
      lower.push({ time:sma[i].time, value: sma[i].value - stdK*std });
    }
    return { upper, lower, middle };
  }

  zoomIn(){
    const ts = this.chart.timeScale();
    const r = ts.getVisibleRange();
    if (!r) return;
    const dur = r.to - r.from, c = (r.from+r.to)/2;
    ts.setVisibleRange({ from: c - dur*0.8/2, to: c + dur*0.8/2 });
  }
  zoomOut(){
    const ts = this.chart.timeScale();
    const r = ts.getVisibleRange();
    if (!r) return;
    const dur = r.to - r.from, c = (r.from+r.to)/2;
    ts.setVisibleRange({ from: c - dur*1.25/2, to: c + dur*1.25/2 });
  }
  resetZoom(){ this.chart.timeScale().resetTimeScale(); this.volumeChart.timeScale().resetTimeScale(); }
  fitContent(){ this.chart.timeScale().fitContent(); this.volumeChart.timeScale().fitContent(); }
}

// 初始化
document.addEventListener('DOMContentLoaded', () => {
  const stockChart = new StockChart();

  const loadBtn = document.getElementById('loadBtn');
  loadBtn && loadBtn.addEventListener('click', () => stockChart.loadStockData());

  const timeframe = document.getElementById('timeframe');
  timeframe && timeframe.addEventListener('change', () => stockChart.loadStockData());

  setTimeout(() => stockChart.loadStockData(), 1000);
});
</script>
