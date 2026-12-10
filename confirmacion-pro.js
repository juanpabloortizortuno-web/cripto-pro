/* 🛡️ CONFIRMACIÓN PRO v1 · CDC FUTURO-PRO · Juan Pablo Ortiz Ortuño
   Puerta final de COMPRA (LONG). Se llama desde comprar(), así que cubre TODOS los radares y motores.
   Una moneda solo se compra si, ADEMÁS de las EMAs, se cumple:
     1) VOLUMEN: la vela verde del rebote tiene más volumen que el promedio y dominan las compras agresivas (taker buy).
     2) NO PERSEGUIR: el precio sigue en la parte baja del rango de 60 min y no rebotó de más (si ya subió, es tarde).
     3) RUPTURA: el precio rompe el máximo de las últimas velas (giro confirmado, no solo un cruce de EMAs).
     4) TENDENCIA MAYOR: 15 min y 1 hora no están en bajada alineada (EMA7<EMA25<EMA99 con precio debajo).
     5) BTC: no se abren Long nuevos si BTC cae fuerte en el día / en la última hora / está bajo sus EMAs de 15 min.
     6) POCAS POSICIONES: botón «2 monedas» (reparte el capital en 2 y no abre una tercera).
   VELOCIDAD: gobernador de peso de Binance (estima el peso por minuto de las llamadas fapi). Con poco uso busca más monedas por ciclo;
   cerca del límite baja el ritmo solo. Las velas de 15m/1h/BTC se precargan en segundo plano para que la compra no espere.
   Todo se ajusta en consola: CDC_CONFIRMA.cfg.volMult = 1.5 ; CDC_CONFIRMA.probar("INITUSDT") muestra por qué pasa o no. */
(function () {
    "use strict";
    var LS = "cdcConfirmaPro_v1";
    var DEF = {
        on: true, dosMonedas: false, maxMonedas: 0,
        volOn: true, volMult: 1.3, takerMin: 0.5,
        noPerseguir: true, rangoVelas: 60, posMax: 0.45, rebMax: 1.5, rebATR: 4,
        ruptura: true, rupturaVelas: 3,
        htf: true, htf1h: true,
        btc: true, btcDiaMax: 3, btcHoraMax: 0.8, btcEMA: true,
        falloAbierto: false, esperaMs: 2500,
        turbo: true, tickMs: 3000
    };
    var C = {}, k0;
    try { var g = JSON.parse(localStorage.getItem(LS) || "{}"); for (k0 in DEF) C[k0] = (g && g[k0] !== undefined && typeof g[k0] === typeof DEF[k0]) ? g[k0] : DEF[k0]; } catch (e) { for (k0 in DEF) C[k0] = DEF[k0]; }
    function guardar() { try { localStorage.setItem(LS, JSON.stringify(C)); } catch (e) {} }

    /* ───────── utilidades ───────── */
    function ema(c, n) { var k = 2 / (n + 1), e = c[0], o = [e], i; for (i = 1; i < c.length; i++) { e = c[i] * k + e * (1 - k); o.push(e); } return o; }
    function f4(x) { return x >= 1 ? x.toFixed(4) : x.toPrecision(4); }
    function p2(x) { return x.toFixed(2) + " %"; }
    function limitado() { try { return !!((window.__cdcApiLim && window.__cdcApiLim.until > Date.now()) || (typeof estaPausadoPorRateLimit === "function" && estaPausadoPorRateLimit())); } catch (e) { return false; } }
    function KL(sym, tf, lim, maxAge) { try { return (typeof obtenerKlines === "function") ? obtenerKlines(sym, tf, lim, maxAge).catch(function () { return null; }) : Promise.resolve(null); } catch (e) { return Promise.resolve(null); } }

    /* ───────── 1+2+3) velas de 1 min: volumen · no perseguir · ruptura ───────── */
    /* k = velas Binance [t,o,h,l,c,v,…,takerBuyBase(9)]; la ÚLTIMA aún se está formando */
    function evalMicro(k, Q) {
        var fallos = [], pasa = [];
        if (!k || k.length < 40) return { ok: false, espera: true, fallos: ["pocas velas de 1 min"], pasa: pasa };
        var cl = k.slice(0, -1), n = cl.length, px = +k[k.length - 1][4], i, o = [], h = [], l = [], c = [], v = [], tb = [];
        cl.forEach(function (x) { o.push(+x[1]); h.push(+x[2]); l.push(+x[3]); c.push(+x[4]); v.push(+x[5]); tb.push(+x[9]); });
        if (!(px > 0)) px = c[n - 1];
        /* 1) VOLUMEN */
        if (Q.volOn) {
            var s = 0, m = 0, avg, vmaxG = 0, sum3 = 0, tb3 = 0;
            for (i = Math.max(0, n - 23); i < n - 3; i++) { s += v[i]; m++; }
            avg = m ? s / m : 0;
            for (i = n - 3; i < n; i++) { sum3 += v[i]; if (isFinite(tb[i])) tb3 += tb[i]; if (c[i] > o[i] && v[i] > vmaxG) vmaxG = v[i]; }
            var ratio = avg > 0 ? vmaxG / avg : 0, taker = (sum3 > 0 && tb3 > 0) ? tb3 / sum3 : null;
            if (!(avg > 0)) pasa.push("volumen: sin promedio para comparar");
            else if (vmaxG === 0) fallos.push("sin rebote: ninguna de las últimas 3 velas cerró en verde");
            else if (ratio < Q.volMult) fallos.push("rebote DÉBIL: la mejor vela verde tiene " + ratio.toFixed(2) + "× el volumen promedio (pide ≥ " + Q.volMult + "×)");
            else if (taker !== null && taker < Q.takerMin) fallos.push("dominan los vendedores: compras agresivas " + Math.round(taker * 100) + " % (pide ≥ " + Math.round(Q.takerMin * 100) + " %)");
            else pasa.push("volumen " + ratio.toFixed(2) + "× el promedio" + (taker !== null ? " · compradores " + Math.round(taker * 100) + " %" : ""));
        }
        /* 2) NO PERSEGUIR (no comprar arriba ni en medio del rango) */
        if (Q.noPerseguir) {
            var W = Math.min(Q.rangoVelas, n), lo = Infinity, hi = -Infinity, a = 0, na = Math.min(20, n);
            for (i = n - W; i < n; i++) { if (l[i] < lo) lo = l[i]; if (h[i] > hi) hi = h[i]; }
            if (px < lo) lo = px; if (px > hi) hi = px;
            for (i = n - na; i < n; i++) a += (h[i] - l[i]) / c[i] * 100;
            var atr = a / na, pos = hi > lo ? (px - lo) / (hi - lo) : 0.5, reb = (px / lo - 1) * 100, rebMax = Math.max(Q.rebMax, Q.rebATR * atr);
            if (pos > Q.posMax) fallos.push("precio al " + Math.round(pos * 100) + " % del rango de " + W + " min (pide ≤ " + Math.round(Q.posMax * 100) + " %): ya rebotó, es TARDE");
            else if (reb > rebMax) fallos.push("ya subió " + p2(reb) + " desde el mínimo (máx. permitido " + p2(rebMax) + "): no se persigue");
            else pasa.push("zona baja del rango (" + Math.round(pos * 100) + " %) · rebote " + p2(reb));
        }
        /* 3) RUPTURA del máximo reciente = giro confirmado */
        if (Q.ruptura) {
            var K = Math.min(Q.rupturaVelas, n), mx = -Infinity;
            for (i = n - K; i < n; i++) if (h[i] > mx) mx = h[i];
            if (!(px > mx)) fallos.push("aún NO rompe el máximo de las últimas " + K + " velas (" + f4(mx) + "): giro sin confirmar");
            else pasa.push("rompe el máximo de " + K + " velas (" + f4(mx) + ")");
        }
        return { ok: !fallos.length, fallos: fallos, pasa: pasa };
    }

    /* ───────── 4) tendencia mayor (15m / 1h) ───────── */
    function evalTF(k) {   /* k con la vela viva al final */
        if (!k || k.length < 100) return null;
        var c = k.map(function (x) { return +x[4]; }), e7 = ema(c, 7), e25 = ema(c, 25), e99 = ema(c, 99), n = c.length - 1;
        return { px: c[n], e7: e7[n], e25: e25[n], e99: e99[n], e7p: e7[n - 3], e25p: e25[n - 3], baj: e7[n] < e25[n] && e25[n] < e99[n] };
    }
    function evalHTF(k15, k1h, Q) {
        var fallos = [], pasa = [], v;
        if (Q.htf) {
            v = evalTF(k15);
            if (!v) pasa.push("15m: sin historial suficiente (no se evalúa)");
            else if (v.baj && v.px < v.e25 && v.e25 < v.e25p && !(v.px > v.e7 && v.e7 > v.e7p)) fallos.push("15 min BAJISTA (EMA7<EMA25<EMA99, precio " + f4(v.px) + " bajo la EMA25 " + f4(v.e25) + "): un Long de 1 min va contra la corriente");
            else pasa.push("15m sin bajada alineada");
        }
        if (Q.htf && Q.htf1h) {
            v = evalTF(k1h);
            if (!v) pasa.push("1h: sin historial suficiente (no se evalúa)");
            else if (v.baj && v.px < v.e25 && v.e7 < v.e7p) fallos.push("1 hora BAJISTA (EMA7<EMA25<EMA99 y cayendo): no se compra contra la tendencia mayor");
            else pasa.push("1h sin bajada alineada");
        }
        return { fallos: fallos, pasa: pasa };
    }

    /* ───────── 5) filtro de mercado: BTC ───────── */
    var BC = { t: 0, r: null, p: null };
    function evalBTC(d, k5, k15, Q) {
        var fallos = [], pasa = [], any = false;
        if (Q.btcDiaMax > 0 && d !== null && isFinite(d)) { any = true; if (d <= -Q.btcDiaMax) fallos.push("BTC cae " + p2(d) + " en el día (límite −" + Q.btcDiaMax + " %): las alts lo siguen"); else pasa.push("BTC día " + p2(d)); }
        if (Q.btcHoraMax > 0 && k5 && k5.length >= 14) { any = true; var cc = k5.map(function (x) { return +x[4]; }), ch = (cc[cc.length - 1] / cc[cc.length - 13] - 1) * 100; if (ch <= -Q.btcHoraMax) fallos.push("BTC cae " + p2(ch) + " en la última hora (límite −" + Q.btcHoraMax + " %)"); else pasa.push("BTC 1 h " + p2(ch)); }
        if (Q.btcEMA) { var v = evalTF(k15); if (v) { any = true; if (v.e7 < v.e25 && v.px < v.e25 && v.e7 < v.e7p) fallos.push("BTC está bajo sus propias EMAs de 15 min y sigue bajando"); else pasa.push("BTC sobre/recuperando EMAs 15m"); } }
        return { ok: !fallos.length, fallos: fallos, pasa: pasa, sinDatos: !any };
    }
    function btcCtx() {
        if (Date.now() - BC.t < 15000 && BC.r) return Promise.resolve(BC.r);
        if (BC.p) return BC.p;
        BC.p = (async function () {
            var d = null; try { if (typeof cachedData !== "undefined" && cachedData.BTCUSDT && isFinite(+cachedData.BTCUSDT.change)) d = +cachedData.BTCUSDT.change; } catch (e) {}
            var r = await Promise.all([KL("BTCUSDT", "5m", 60, 20000), KL("BTCUSDT", "15m", 120, 45000)]);
            var res = evalBTC(d, r[0], r[1], C); BC.t = Date.now(); BC.r = res; return res;
        })();
        var done = function () { BC.p = null; }; BC.p.then(done, done);
        return BC.p;
    }

    /* ───────── puerta de compra ───────── */
    var ST = { ok: 0, no: 0, ult: "", ultT: 0, motivos: {} }, vCache = {};
    async function puertaLong(sym, nAbiertas, tipo) {
        if (!C.on) return { ok: true, resumen: "confirmación apagada" };
        var tope = C.dosMonedas ? 2 : (C.maxMonedas > 0 ? C.maxMonedas : 0);
        if (tope > 0 && nAbiertas >= tope) { ST.no++; return { ok: false, motivo: "ya hay " + nAbiertas + " moneda(s) abiertas (modo máx. " + tope + "): se espera a que cierre una" }; }
        var hit = vCache[sym]; if (hit && Date.now() - hit.t < 2500) return hit.r;
        if (limitado()) return { ok: false, espera: true, motivo: "Binance está limitando las llamadas" };
        var datos = Promise.all([KL(sym, "1m", 99, 5000), C.htf ? KL(sym, "15m", 120, 45000) : null, (C.htf && C.htf1h) ? KL(sym, "1h", 120, 90000) : null, (C.btc && sym !== "BTCUSDT") ? btcCtx() : null]);
        var r = await Promise.race([datos, new Promise(function (res) { setTimeout(function () { res("TO"); }, C.esperaMs); })]);
        if (r === "TO" || !r[0]) { return C.falloAbierto ? { ok: true, espera: true, resumen: "sin datos a tiempo (modo abierto)" } : { ok: false, espera: true, motivo: "sin datos a tiempo (red o límite de Binance)" }; }
        var m = evalMicro(r[0], C), h = evalHTF(r[1], r[2], C), b = r[3], fallos = m.fallos.concat(h.fallos), pasa = m.pasa.concat(h.pasa);
        if (b) { fallos = fallos.concat(b.fallos); pasa = pasa.concat(b.pasa); }
        var out = fallos.length ? { ok: false, motivo: fallos.join(" · "), fallos: fallos, pasa: pasa } : { ok: true, resumen: pasa.join(" · "), fallos: [], pasa: pasa };
        vCache[sym] = { t: Date.now(), r: out };
        if (out.ok) ST.ok++; else { ST.no++; var key = fallos[0].slice(0, 28); ST.motivos[key] = (ST.motivos[key] || 0) + 1; }
        ST.ult = (out.ok ? "✅ " : "⛔ ") + sym; ST.ultT = Date.now();
        var ks = Object.keys(vCache); if (ks.length > 60) delete vCache[ks[0]];
        return out;
    }

    /* ───────── VELOCIDAD: gobernador de peso de Binance ───────── */
    var Wn = [];
    function peso(s) {
        var m;
        if (s.indexOf("/klines") > -1) { m = /[?&]limit=(\d+)/.exec(s); var L = m ? +m[1] : 500; return L < 100 ? 1 : L < 500 ? 2 : L < 1000 ? 5 : 10; }
        if (s.indexOf("/ticker/24hr") > -1) return s.indexOf("symbol=") > -1 ? 1 : 40;
        if (s.indexOf("/premiumIndex") > -1) return s.indexOf("symbol=") > -1 ? 1 : 10;
        if (s.indexOf("/ticker/") > -1) return s.indexOf("symbol=") > -1 ? 2 : 5;
        if (s.indexOf("/positionRisk") > -1 || s.indexOf("/account") > -1 || s.indexOf("/balance") > -1) return 5;
        if (s.indexOf("/openOrders") > -1) return s.indexOf("symbol=") > -1 ? 1 : 40;
        return 1;
    }
    function usado() { var lim = Date.now() - 60000, s = 0, i; while (Wn.length && Wn[0][0] < lim) Wn.shift(); for (i = 0; i < Wn.length; i++) s += Wn[i][1]; return s; }
    try {
        if (typeof window !== "undefined" && window.fetch && !window.fetch.__cdcW) {
            var F0 = window.fetch, F1 = function (u) { try { var s = typeof u === "string" ? u : (u && u.url) || ""; if (s.indexOf("fapi.binance.com") > -1) Wn.push([Date.now(), peso(s)]); } catch (e) {} return F0.apply(window, arguments); };
            F1.__cdcW = 1; window.fetch = F1;
        }
    } catch (eF) {}
    function factor() { var u = usado(); return u < 500 ? 2 : u < 1000 ? 1.5 : u < 1700 ? 1 : 0.5; }   /* Binance permite 2400/min por IP: aquí se queda muy por debajo */
    function presupuesto(base) { if (!C.turbo) return base; return Math.max(2, Math.round(base * factor())); }

    /* precarga en segundo plano: las monedas vigiladas ya tienen 15m/1h/BTC listos cuando llegue su momento */
    setInterval(function () {
        try {
            if (!C.on || !C.turbo || limitado() || usado() > 1200) return;
            var v = (window.CDC_FILTRO_ENTRADA && CDC_FILTRO_ENTRADA.vigiladas && CDC_FILTRO_ENTRADA.vigiladas()) || [];
            v.slice(0, 4).forEach(function (s) { if (C.htf) KL(s, "15m", 120, 45000); if (C.htf && C.htf1h) KL(s, "1h", 120, 90000); });
            if (C.btc) btcCtx();
        } catch (e) {}
    }, 4000);

    /* ───────── panel: se agrega dentro del bloque «Multi-moneda» ───────── */
    function estadoTxt() {
        var u = usado(), f = factor(), top = Object.keys(ST.motivos).sort(function (a, b) { return ST.motivos[b] - ST.motivos[a]; })[0];
        return "Confirmadas " + ST.ok + " · bloqueadas " + ST.no + (top ? " (más común: «" + top + "…»)" : "") + " · Binance ≈ " + u + "/2400 por min · velocidad ×" + f;
    }
    function inyectarUI() {
        try {
            var box = document.getElementById("bdMultiBox"); if (!box) return;
            if (box.querySelector("#cfmRow")) { var e0 = document.getElementById("cfmEst"); if (e0) e0.textContent = estadoTxt(); return; }
            var d = document.createElement("div"); d.id = "cfmRow";
            d.style.cssText = "border-top:1px dashed rgba(255,255,255,.14);margin-top:6px;padding-top:6px;font-size:10px;color:#cbd5e1;line-height:1.7";
            d.innerHTML = '<label style="display:block;cursor:pointer"><input type="checkbox" id="cfmOn"> 🛡️ <b style="color:#f3ba2f">Confirmación PRO</b> · volumen + no perseguir + ruptura + 15m/1h + BTC</label>' +
                '<label style="display:block;cursor:pointer"><input type="checkbox" id="cfm2"> 2️⃣ <b style="color:#0ecb81">2 monedas</b> · reparte el capital en 2 partes y no abre una tercera</label>' +
                '<label style="display:block;cursor:pointer"><input type="checkbox" id="cfmTurbo"> ⚡ <b>Búsqueda turbo</b> · más monedas por ciclo, se frena sola cerca del límite de Binance (recargar la página para el nuevo ritmo)</label>' +
                '<div id="cfmEst" style="color:#94a3b8"></div>';
            box.appendChild(d);
            [["cfmOn", "on"], ["cfm2", "dosMonedas"], ["cfmTurbo", "turbo"]].forEach(function (p) {
                var el = document.getElementById(p[0]); if (!el) return; el.checked = !!C[p[1]];
                el.addEventListener("change", function () { C[p[1]] = el.checked; guardar(); vCache = {}; });
            });
            document.getElementById("cfmEst").textContent = estadoTxt();
        } catch (e) {}
    }
    setInterval(inyectarUI, 3000);

    window.CDC_CONFIRMA = {
        cfg: C, puertaLong: puertaLong, presupuesto: presupuesto, guardar: guardar,
        estado: function () { return { peso1m: usado(), factor: factor(), ok: ST.ok, no: ST.no, motivos: ST.motivos, limitado: limitado() }; },
        limpiar: function () { vCache = {}; BC.t = 0; BC.r = null; },
        probar: function (s) { s = String(s).toUpperCase(); vCache = {}; BC.t = 0; BC.r = null; return puertaLong(s, 0).then(function (r) { try { console.log((r.ok ? "✅ PASA " : "⛔ NO PASA ") + s, r.motivo || r.resumen, r); } catch (e) {} return r; }); },
        apagar: function () { C.on = false; guardar(); }, encender: function () { C.on = true; guardar(); },
        _puro: { evalMicro: evalMicro, evalTF: evalTF, evalHTF: evalHTF, evalBTC: evalBTC, ema: ema }
    };
})();
