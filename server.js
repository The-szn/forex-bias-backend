const express = require("express");
const cors    = require("cors");
const fetch   = require("node-fetch");

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Keys (Environment Variables on Render) ───────────────────────
const FINNHUB_KEY = process.env.FINNHUB_KEY;

app.use(cors());
app.use(express.json());

// ── Health check ─────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({ status: "ok", message: "Forex Bias Expert System backend v2.0" });
});

// ── Country → Currency map ───────────────────────────────────────
const COUNTRY_CCY = {
  "us":"USD","united states":"USD",
  "eu":"EUR","euro zone":"EUR","eurozone":"EUR","germany":"EUR","france":"EUR","italy":"EUR","spain":"EUR",
  "gb":"GBP","uk":"GBP","united kingdom":"GBP",
  "jp":"JPY","japan":"JPY",
  "au":"AUD","australia":"AUD",
  "ca":"CAD","canada":"CAD",
  "ch":"CHF","switzerland":"CHF",
  "nz":"NZD","new zealand":"NZD",
};
const toCcy = c => c ? COUNTRY_CCY[c.toLowerCase()] || null : null;

// ── Rate decision detector ───────────────────────────────────────
const rateType = (name="", actual, previous) => {
  const n = name.toLowerCase();
  const isRate = n.includes("interest rate") || (n.includes("rate") && n.includes("decision"));
  if (!isRate) return "DATA";
  const a = parseFloat(actual), p = parseFloat(previous);
  if (!isNaN(a) && !isNaN(p)) return a > p ? "RATE_HIKE" : a < p ? "RATE_CUT" : "RATE_HOLD";
  return "RATE_HOLD";
};

// ── ROUTE: Structured calendar events ───────────────────────────
app.get("/api/expert/calendar", async (req, res) => {
  try {
    const from = new Date(Date.now() - 3*86400000).toISOString().split("T")[0];
    const to   = new Date(Date.now() + 1*86400000).toISOString().split("T")[0];
    const url  = `https://finnhub.io/api/v1/calendar/economic?from=${from}&to=${to}&token=${FINNHUB_KEY}`;
    const r    = await fetch(url);
    const d    = await r.json();

    const events = (d.economicCalendar || [])
      .filter(e => e.impact === "high" || e.impact === "medium")
      .map(e => {
        const currency = toCcy(e.country);
        if (!currency) return null;
        const actual   = e.actual   != null ? String(e.actual)   : "";
        const forecast = e.estimate != null ? String(e.estimate) : "";
        const previous = e.prev     != null ? String(e.prev)     : "";
        const name     = e.event || "Unknown";
        const type     = rateType(name, actual, previous);
        return { currency, name, actual, forecast, previous, impact: e.impact, type };
      })
      .filter(Boolean);

    res.json({ events, count: events.length });
  } catch(e) {
    res.json({ events: [], count: 0, error: e.message });
  }
});

// ── News currency tagger ─────────────────────────────────────────
const CCY_KEYWORDS = {
  USD: ["federal reserve","fed ","dollar","usd","powell","fomc","us economy","us inflation","us jobs","nonfarm","us gdp","us cpi"],
  EUR: ["ecb","european central bank","euro ","eur","lagarde","eurozone","german","french"],
  GBP: ["bank of england","boe","pound","gbp","sterling","bailey","uk economy","uk inflation","british"],
  JPY: ["bank of japan","boj","yen","jpy","ueda","japan","japanese"],
  AUD: ["reserve bank of australia","rba","aud","australia","aussie"],
  CAD: ["bank of canada","boc","cad","canada","loonie","canadian"],
  CHF: ["swiss national bank","snb","chf","swiss franc","switzerland"],
  NZD: ["rbnz","nzd","new zealand","kiwi"],
};
const tagCcy = headline => {
  const h = headline.toLowerCase();
  for (const [ccy, kws] of Object.entries(CCY_KEYWORDS)) {
    if (kws.some(k => h.includes(k))) return ccy;
  }
  return null;
};

// ── ROUTE: Tagged news headlines ─────────────────────────────────
app.get("/api/expert/news", async (req, res) => {
  try {
    const url = `https://finnhub.io/api/v1/news?category=forex&token=${FINNHUB_KEY}`;
    const r   = await fetch(url);
    const d   = await r.json();
    const news = (Array.isArray(d) ? d : [])
      .slice(0, 40)
      .map(n => {
        const currency = tagCcy(n.headline || "");
        if (!currency) return null;
        return { headline: n.headline, currency, source: n.source };
      })
      .filter(Boolean)
      .slice(0, 20);
    res.json({ news, count: news.length });
  } catch(e) {
    res.json({ news: [], count: 0, error: e.message });
  }
});

// ── ROUTE: Risk proxy — live Gold + SPY quotes ───────────────────
app.get("/api/expert/risk", async (req, res) => {
  try {
    const [gRes, sRes] = await Promise.all([
      fetch(`https://finnhub.io/api/v1/quote?symbol=OANDA:XAU_USD&token=${FINNHUB_KEY}`),
      fetch(`https://finnhub.io/api/v1/quote?symbol=SPY&token=${FINNHUB_KEY}`),
    ]);
    const gold = await gRes.json();
    const spx  = await sRes.json();

    const goldPct = gold.pc ? +((( gold.c - gold.pc) / gold.pc)*100).toFixed(2) : 0;
    const spxPct  = spx.pc  ? +((( spx.c  - spx.pc)  / spx.pc) *100).toFixed(2) : 0;

    const goldUp  = goldPct >=  1;
    const spxUp   = spxPct  >=  1;
    const spxDown = spxPct  <= -1;

    let sentiment = "Neutral", trigger = "No strong cross-asset signal";
    if (goldUp && spxDown) {
      sentiment = "Risk-Off";
      trigger   = `Gold +${goldPct}% and S&P500 ${spxPct}% signal flight to safety`;
    } else if (spxUp && !goldUp) {
      sentiment = "Risk-On";
      trigger   = `S&P500 +${spxPct}% with stable gold signals broad risk appetite`;
    } else if (goldUp && spxUp) {
      trigger   = `Mixed — both Gold +${goldPct}% and S&P500 +${spxPct}% rising`;
    }

    res.json({ goldPrice: gold.c, goldPct, spxPrice: spx.c, spxPct, goldUp, spxUp, spxDown, sentiment, trigger });
  } catch(e) {
    res.json({ goldUp: false, spxDown: false, spxUp: false, sentiment: "Neutral", trigger: "Risk data unavailable", error: e.message });
  }
});

// ── ROUTE: All data in one call ──────────────────────────────────
app.get("/api/expert/all", async (req, res) => {
  try {
    const base = `http://localhost:${PORT}`;
    const [cR, nR, rR] = await Promise.all([
      fetch(`${base}/api/expert/calendar`),
      fetch(`${base}/api/expert/news`),
      fetch(`${base}/api/expert/risk`),
    ]);
    const [calendar, news, risk] = await Promise.all([cR.json(), nR.json(), rR.json()]);
    res.json({ calendar, news, risk });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`Forex Bias Expert System v2.0 running on port ${PORT}`));
