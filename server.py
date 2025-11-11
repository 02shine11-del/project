#!/usr/bin/env python3
import http.server
import socketserver
import os
import sys
import json
import psycopg2
from urllib.parse import urlparse, parse_qs
from datetime import datetime
import webbrowser  # ← 新增：啟動時自動開瀏覽器（可關）

# =========================
# DB 連線設定（可用環境變數覆寫）
# =========================
DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
DB_PORT = int(os.getenv("DB_PORT", "5433"))          # 你的 DB port
DB_NAME = os.getenv("DB_NAME", "mytest")             # 你的 DB 名稱
DB_USER = os.getenv("DB_USER", "postgres")           # 你的 DB 使用者
DB_PASS = os.getenv("DB_PASS", "")                   # 如有密碼請設環境變數

# 表與欄位（預設用你實際 DB 結構，可用環境變數覆寫）
DB_TABLE    = os.getenv("DB_TABLE",   "public.stock_price")
COL_SYMBOL  = os.getenv("COL_SYMBOL", "code")
COL_DATE    = os.getenv("COL_DATE",   "date")
COL_OPEN    = os.getenv("COL_OPEN",   "open")
COL_HIGH    = os.getenv("COL_HIGH",   "high")
COL_LOW     = os.getenv("COL_LOW",    "low")
COL_CLOSE   = os.getenv("COL_CLOSE",  "close")
COL_VOLUME  = os.getenv("COL_VOLUME", "volume")

# 服務設定
PORT = int(os.getenv("PORT", "12000"))
STATIC_ROOT = os.getcwd()                          # 以目前資料夾當靜態根目錄
AUTO_OPEN_BROWSER = os.getenv("AUTO_OPEN_BROWSER", "1") == "1"  # 預設自動開瀏覽器

# =========================
# DB / JSON utilities
# =========================
def db_connect():
    return psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASS
    )

def json_response(handler, payload, status=200):
    data = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "*")
    handler.send_header("X-Frame-Options", "ALLOWALL")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)

# ========= 指標計算 =========
def _sma(values, window):
    if window <= 0:
        return []
    out, running_sum = [], 0.0
    for i, v in enumerate(values):
        running_sum += v
        if i >= window:
            running_sum -= values[i - window]
        out.append(running_sum / window if i >= window - 1 else None)
    return out

def _ema(values, window):
    if window <= 0:
        return []
    out, k = [], 2 / (window + 1)
    ema_prev = None
    for v in values:
        ema_prev = v if ema_prev is None else (v - ema_prev) * k + ema_prev
        out.append(ema_prev)
    # 前 window-1 筆補 None（和 SMA/BB 對齊）
    for i in range(window - 1):
        if i < len(out):
            out[i] = None
    return out

def _bbands(values, window, k=2.0):
    from collections import deque
    sma = _sma(values, window)
    upper, lower = [], []
    q, ssum, ssum2 = deque(), 0.0, 0.0
    for v in values:
        q.append(v)
        ssum += v
        ssum2 += v * v
        if len(q) > window:
            old = q.popleft()
            ssum -= old
            ssum2 -= old * old
        if len(q) == window:
            mean = ssum / window
            var = max(ssum2 / window - mean * mean, 0.0)
            std = var ** 0.5
            upper.append(mean + k * std)
            lower.append(mean - k * std)
        else:
            upper.append(None)
            lower.append(None)
    return sma, upper, lower

def _get_prices(conn, symbol, start, end):
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT {COL_DATE}::date AS d, {COL_OPEN}, {COL_HIGH}, {COL_LOW}, {COL_CLOSE}, {COL_VOLUME}
            FROM {DB_TABLE}
            WHERE {COL_SYMBOL}=%s AND {COL_DATE} BETWEEN %s AND %s
            ORDER BY {COL_DATE} ASC
            """,
            (symbol, start, end),
        )
        rows = cur.fetchall()
    items = []
    for d, o, h, l, c, v in rows:
        items.append(
            {
                "time": d.strftime("%Y-%m-%d"),
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": float(v) if v is not None else None,
            }
        )
    return items

# =========================
# HTTP Handler
# =========================
class CORSHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        # 綁定 DB 連線在 handler 上，避免每次重連
        self.db_conn = kwargs.pop("db_conn")
        super().__init__(*args, directory=STATIC_ROOT, **kwargs)

    # CORS
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("X-Frame-Options", "ALLOWALL")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        # ---- 新增：把 / 和 /index(.html) 導到 simple.html ----
        if path in ("/", "/index", "/index.html"):
            self.path = "/simple.html"
            return http.server.SimpleHTTPRequestHandler.do_GET(self)

        # ---- API ----
        if path == "/api/health":
            return json_response(self, {"ok": True, "time": datetime.now().isoformat()})

        elif path == "/api/symbols":
            try:
                with self.db_conn.cursor() as cur:
                    cur.execute(
                        f"SELECT DISTINCT {COL_SYMBOL} FROM {DB_TABLE} ORDER BY {COL_SYMBOL} ASC LIMIT 5000"
                    )
                    syms = [r[0] for r in cur.fetchall()]
                return json_response(self, {"symbols": syms, "count": len(syms)})
            except Exception as e:
                return json_response(self, {"error": str(e)}, 500)

        elif path == "/api/prices":
            try:
                qs = parse_qs(parsed.query)
                symbol = qs.get("symbol", [""])[0].strip()
                start = qs.get("start", [""])[0]
                end = qs.get("end", [""])[0]
                if not symbol or not start or not end:
                    return json_response(self, {"error": "missing symbol/start/end"}, 400)
                items = _get_prices(self.db_conn, symbol, start, end)
                return json_response(self, {"symbol": symbol, "count": len(items), "items": items})
            except Exception as e:
                return json_response(self, {"error": str(e)}, 500)

        elif path == "/api/indicators":
            try:
                qs = parse_qs(parsed.query)
                symbol = qs.get("symbol", [""])[0].strip()
                start = qs.get("start", [""])[0]
                end = qs.get("end", [""])[0]
                sma_q = qs.get("sma", [""])[0]  # e.g. "20,50"
                ema_q = qs.get("ema", [""])[0]  # e.g. "12,26"
                bb_w = int(qs.get("bb", ["0"])[0])  # e.g. 20 (0 表示不要)
                bb_k = float(qs.get("k", ["2"])[0])

                sma_windows = [int(x) for x in sma_q.split(",") if x.strip().isdigit()] if sma_q else []
                ema_windows = [int(x) for x in ema_q.split(",") if x.strip().isdigit()] if ema_q else []

                if not symbol or not start or not end:
                    return json_response(self, {"error": "missing symbol/start/end"}, 400)

                items = _get_prices(self.db_conn, symbol, start, end)
                closes = [it["close"] for it in items]
                times = [it["time"] for it in items]

                out = {"symbol": symbol, "count": len(items), "times": times, "sma": {}, "ema": {}}

                for w in sma_windows:
                    out["sma"][str(w)] = [{"time": t, "value": v} for t, v in zip(times, _sma(closes, w))]
                for w in ema_windows:
                    out["ema"][str(w)] = [{"time": t, "value": v} for t, v in zip(times, _ema(closes, w))]

                if bb_w > 0:
                    mid, up, lo = _bbands(closes, bb_w, bb_k)
                    out["bb"] = {
                        "window": bb_w,
                        "k": bb_k,
                        "middle": [{"time": t, "value": v} for t, v in zip(times, mid)],
                        "upper": [{"time": t, "value": v} for t, v in zip(times, up)],
                        "lower": [{"time": t, "value": v} for t, v in zip(times, lo)],
                    }

                return json_response(self, out)
            except Exception as e:
                return json_response(self, {"error": str(e)}, 500)

        # 其餘走靜態檔
        return super().do_GET()

# =========================
# Main
# =========================
if __name__ == "__main__":
    os.chdir(STATIC_ROOT)

    try:
        conn = db_connect()
    except Exception as e:
        print("❌ 無法連線資料庫：", e)
        sys.exit(1)

    Handler = lambda *args, **kwargs: CORSHTTPRequestHandler(*args, db_conn=conn, **kwargs)

    with socketserver.TCPServer(("0.0.0.0", PORT), Handler) as httpd:
        print(f"🚀 伺服器啟動：http://localhost:{PORT}")
        print(f"📁 靜態檔根目錄：{STATIC_ROOT}")
        print(f"🗄️  DB: {DB_NAME}@{DB_HOST}:{DB_PORT}/{DB_USER}   表：{DB_TABLE}")
        print(f"🧩 欄位：symbol={COL_SYMBOL}  date={COL_DATE}  open={COL_OPEN}  high={COL_HIGH}  low={COL_LOW}  close={COL_CLOSE}  volume={COL_VOLUME}")
        print(f"🔎 健康檢查： http://localhost:{PORT}/api/health")
        print(f"🔗 首頁： http://localhost:{PORT}/simple.html")

        # 自動開瀏覽器（可用環境變數關閉）
        if AUTO_OPEN_BROWSER:
            try:
                webbrowser.open(f"http://localhost:{PORT}/simple.html")
            except Exception:
                pass

        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n👋 服務器已停止")
            sys.exit(0)
