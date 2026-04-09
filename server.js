const express = require("express");
const cors    = require("cors");
const fetch   = require("node-fetch");

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Keys (set these as Environment Variables on Render) ──────────
const FINNHUB_KEY = process.env.FINNHUB_KEY;
const AV_KEY      = process.env.AV_KEY;
const CLAUDE_KEY  = process.env.CLAUDE_KEY;

app.use(cors()); // allow all origins — fine for personal use
app.use(express.json());

// ── Health check ─────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({ status: "ok", message: "Forex Bias Engine backend running" });
});

// ── Alpha Vantage indicators ─────────────────────────────────────
app.get("/api/macro", async (req, res) => {
  const indicators = [
    { fn: "FEDERAL_FUNDS_RATE", label: "Fed Funds Rate",     currency: "USD", extra: "" },
    { fn: "CPI",                label: "US CPI",             currency: "USD", extra: "" },
    { fn: "UNEMPLOYMENT",       label: "US Unemployment",    currency: "USD", extra: "" },
    { fn: "REAL_GDP",           label: "US Real GDP",        currency: "USD", extra: "" },
    { fn: "INFLATION",          label: "US Inflation Rate",  currency: "USD", extra: "" },
    { fn: "TREASURY_YIELD",     label: "10Y Treasury Yield", currency: "USD", extra: "&maturity=10year" },
  ];

  const rows = [];
  for (const ind of indicators) {
    try {
      const url = `https://www.alphavantage.co/query?function=${ind.fn}&apikey=${AV_KEY}&datatype=json${ind.extra}`;
      const r   = await fetch(url);
      const d   = await r.json();
      const data = d.data || d.RealGDP || [];
      if (data.length >= 2) {
        const latest = parseFloat(data[0].value);
        const prev   = parseFloat(data[1].value);
        const chg    = (latest - prev).toFixed(3);
        rows.push(`[${ind.currency}] ${ind.label}: ${latest} | prev: ${prev} | Δ ${chg}`);
      } else {
        rows.push(`[${ind.currency}] ${ind.label}: data pending`);
      }
    } catch (e) {
      rows.push(`[${ind.currency}] ${ind.label}: unavailable`);
    }
  }
  res.json({ data: rows.join("\n") });
});

// ── Finnhub economic calendar ────────────────────────────────────
app.get("/api/calendar", async (req, res) => {
  try {
    const from = new Date(Date.now() - 7 * 86400000).toISOString().split("T")[0];
    const to   = new Date(Date.now() + 2 * 86400000).toISOString().split("T")[0];
    const url  = `https://finnhub.io/api/v1/calendar/economic?from=${from}&to=${to}&token=${FINNHUB_KEY}`;
    const r    = await fetch(url);
    const d    = await r.json();

    const events = (d.economicCalendar || [])
      .filter(e => e.impact === "high" || e.impact === "medium")
      .slice(0, 25)
      .map(e => {
        const actual   = e.actual   != null ? e.actual   : "pending";
        const estimate = e.estimate != null ? e.estimate : "N/A";
        const prev     = e.prev     != null ? e.prev     : "N/A";
        let beat = "";
        if (actual !== "pending" && estimate !== "N/A") {
          const a = parseFloat(actual), est = parseFloat(estimate);
          beat = a > est ? "→ BEAT" : a < est ? "→ MISS" : "→ IN-LINE";
        }
        return `[${(e.country||"?").toUpperCase()}] ${e.event} | actual: ${actual} | est: ${estimate} | prev: ${prev} ${beat}`;
      });

    res.json({ data: events.length ? events.join("\n") : "No high-impact events this week." });
  } catch (e) {
    res.json({ data: "Calendar unavailable." });
  }
});

// ── Finnhub news ─────────────────────────────────────────────────
app.get("/api/news", async (req, res) => {
  try {
    const url = `https://finnhub.io/api/v1/news?category=forex&token=${FINNHUB_KEY}`;
    const r   = await fetch(url);
    const d   = await r.json();
    const headlines = (Array.isArray(d) ? d : [])
      .slice(0, 15)
      .map(n => `• ${n.headline} [${n.source}]`);
    res.json({ data: headlines.length ? headlines.join("\n") : "No forex news available." });
  } catch (e) {
    res.json({ data: "News unavailable." });
  }
});

// ── Claude AI analysis ───────────────────────────────────────────
app.post("/api/analyze", async (req, res) => {
  const { combined } = req.body;
  if (!combined) return res.status(400).json({ error: "No data provided" });

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": CLAUDE_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1500,
        system: `You are a senior multi-asset macro strategist. Using live economic indicators, calendar releases (with actual vs forecast), and news, generate a comprehensive market bias across FX, metals, indices, and commodities.

Reasoning rules:
- Calendar BEAT forecast → bullish for that currency
- Calendar MISS forecast → bearish for that currency
- Fed hawkish/rate rising → USD bullish, Gold bearish, equities mixed
- Fed dovish/rate falling → USD bearish, Gold bullish, equities bullish
- Yield curve flat/inverted → recession risk, risk-off: Gold/JPY/USD up, equities down
- Risk-off → Gold up, Silver up, indices down, oil volatile, JPY/USD/CHF strong
- Risk-on → indices up, oil up, AUD/GBP/EUR strong
- High CPI → hawkish bias, USD strength
- Weak GDP → dovish, risk-off tilt
- Geopolitical tension → Gold/JPY spike, indices sell-off, oil spike
- Strong oil → CAD bullish
- Conflicting signals → reduce confidence score

Return ONLY valid JSON, no markdown fences, no commentary:
{
  "sentiment": "Risk-On|Risk-Off|Neutral",
  "strongest": "USD",
  "weakest": "GBP",
  "fx": {
    "EURUSD":"Bullish|Bearish|Neutral","GBPUSD":"Bullish|Bearish|Neutral",
    "USDJPY":"Bullish|Bearish|Neutral","USDCAD":"Bullish|Bearish|Neutral",
    "AUDUSD":"Bullish|Bearish|Neutral","USDCHF":"Bullish|Bearish|Neutral",
    "NZDUSD":"Bullish|Bearish|Neutral","GBPJPY":"Bullish|Bearish|Neutral",
    "EURJPY":"Bullish|Bearish|Neutral","EURGBP":"Bullish|Bearish|Neutral"
  },
  "metals": {
    "XAUUSD":"Bullish|Bearish|Neutral",
    "XAGUSD":"Bullish|Bearish|Neutral",
    "XPTUSD":"Bullish|Bearish|Neutral"
  },
  "indices": {
    "US30":"Bullish|Bearish|Neutral","SPX500":"Bullish|Bearish|Neutral",
    "NAS100":"Bullish|Bearish|Neutral","GER40":"Bullish|Bearish|Neutral",
    "UK100":"Bullish|Bearish|Neutral","FRA40":"Bullish|Bearish|Neutral",
    "JPN225":"Bullish|Bearish|Neutral"
  },
  "commodities": {
    "USOIL":"Bullish|Bearish|Neutral",
    "UKOIL":"Bullish|Bearish|Neutral",
    "NATGAS":"Bullish|Bearish|Neutral"
  },
  "narrative": "3-4 sentences covering key macro drivers across all asset classes",
  "confidence": 7,
  "invalidation": "One sentence: the specific data or event that would reverse this bias",
  "keyDrivers": ["driver 1","driver 2","driver 3","driver 4"]
}`,
        messages: [{ role: "user", content: `Generate a full multi-asset bias from this live data:\n\n${combined}` }]
      })
    });

    const data  = await response.json();
    const raw   = (data.content || []).map(b => b.text || "").join("");
    const clean = raw.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(clean);
    res.json(parsed);
  } catch (e) {
    res.status(500).json({ error: "AI analysis failed", detail: e.message });
  }
});

app.listen(PORT, () => console.log(`Forex Bias Backend running on port ${PORT}`));
