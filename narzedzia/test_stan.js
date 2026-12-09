#!/usr/bin/env node
'use strict';
/*
 * Test stanu artykulu i komunikatow bledow (runda 3) w prawdziwej przegladarce,
 * z atrapa dostawcow AI - wariant keys z pliku, dostawcy przechwyceni przez page.route.
 *
 * Sprawdza rodzine bledow, ktorej nie widac w podpisach kodu:
 *  - nowe generowanie i artykul z historii nie pokazuja stanu POPRZEDNIEGO tekstu:
 *    pasek statystyk w trakcie (R3-20), panel przerobek, wynik Faktow, JSON-LD,
 *    przycisk SERP; pierwszy klik JSON-LD po nowym artykule otwiera pole,
 *  - Fakty bez zaznaczonych zrodel: zadnego zielonego "bez zastrzezen", jest akcja
 *    "Wybierz zrodla w Bazie" i nie ma "Sprawdz ponownie" (R3-27),
 *  - bledy dostawcy: komunikat ze slownika zamiast surowego angielskiego, przy zlym
 *    kluczu przycisk do kluczy, "Sprobuj ponownie" tylko przy 429/5xx/529/sieci,
 *    to samo w panelu SEO i w powiadomieniu generatora grafik,
 *  - liczby z ulamkiem po polsku z przecinkiem (koszt sesji, FOG).
 *
 * Uzycie (z katalogu repozytorium, po zbudowaniu wariantow):
 *   npm install --no-save playwright && npx playwright install chromium
 *   node narzedzia/test_stan.js
 * Zmienne: CAI_CHROMIUM - sciezka do Chromium, CAI_TEST_ZRZUTY - katalog na zrzuty przy bledzie.
 * Kod wyjscia: 0 gdy wszystko przeszlo, 1 gdy cokolwiek nie.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const REPO = path.resolve(__dirname, '..');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) { console.error('Brak pakietu playwright: npm install --no-save playwright && npx playwright install chromium'); process.exit(1); }
// R9-F (KOD8-35): dziennik atrapy w katalogu przebiegu, sprzatany po zielonym przebiegu. Wczesniej
// /tmp/atrapa-wywolania-9199.log, czyli ten sam plik co wspolnej atrapy na porcie 9199.
let KAT_DZIENNIKA = null;
if (!process.env.ATRAPA_DZIENNIK) {
  KAT_DZIENNIKA = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-test-atrapa-'));
  process.env.ATRAPA_DZIENNIK = path.join(KAT_DZIENNIKA, 'atrapa-wywolania.log');
}
const atrapa = require('./atrapa/dostawcy.js');

const ZRZUTY = process.env.CAI_TEST_ZRZUTY || path.join(os.tmpdir(), 'cai-test-stan');
const PLIK = 'file://' + path.join(REPO, 'app', 'web-keys.html');

let bledow = 0;
function wynik(nazwa, ok, szczegol) {
  console.log((ok ? 'ok    ' : 'BLAD  ') + nazwa + (!ok && szczegol ? '  [' + szczegol + ']' : ''));
  if (!ok) bledow++;
}
async function krok(nazwa, obietnica) {
  try { await obietnica; return true; }
  catch (e) { wynik('krok: ' + nazwa, false, (e && e.message || String(e)).split('\n')[0]); return false; }
}
async function zrzut(s, nazwa) {
  try { fs.mkdirSync(ZRZUTY, { recursive: true }); await s.screenshot({ path: path.join(ZRZUTY, nazwa + '.png') }); } catch (e) { /* bez zrzutu */ }
}

// ── R9-F: serwer aplikacji z kontami i atrapa dostawcow (wariant proxy, jak test_dymny) ──
const http = require('http');
const { spawn } = require('child_process');
const HASLO = 'test-haslo-123';
function wolnyPort() {
  return new Promise((ok, zle) => {
    const srv = require('net').createServer();
    srv.once('error', zle);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); });
  });
}
function czekajNaPort(port, ms) {
  const koniec = Date.now() + ms;
  return new Promise((resolve, reject) => {
    (function proba() {
      const r = http.get({ host: '127.0.0.1', port, path: '/' }, (o) => { o.resume(); resolve(); });
      r.on('error', () => { if (Date.now() > koniec) reject(new Error('port ' + port + ' nie odpowiada')); else setTimeout(proba, 150); });
    })();
  });
}
// Serwer w katalogu tymczasowym: { port, kat, proces, zatrzymaj() }. Atrapa dostawcow na wlasnym porcie.
async function serwerProxy() {
  const portAtrapy = await wolnyPort();
  const port = await wolnyPort();
  const srvAtrapy = atrapa.uruchom(portAtrapy);
  const kat = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-test-stan-'));
  const { zahaszuj } = require(path.join(REPO, 'serwer', 'server.js'));
  const konta = [['admin', 'admin', 'premium'], ['premium', 'uzytkownik', 'premium'], ['standard', 'uzytkownik', 'standard'], ['darmowy', 'uzytkownik', 'darmowy']]
    .map(([login, rola, plan]) => Object.assign({ login, rola, plan, utworzony: '2026-01-01' }, zahaszuj(HASLO)));
  fs.writeFileSync(path.join(kat, 'uzytkownicy.json'), JSON.stringify(konta, null, 2));
  const env = Object.assign({}, process.env, {
    CAI_UZYTKOWNICY: path.join(kat, 'uzytkownicy.json'), CAI_BAZA: path.join(kat, 'baza'), CAI_UZYCIE: path.join(kat, 'uzycie'),
    CAI_MARKA: kat, CAI_SEKRET_PLIK: path.join(kat, 'sekret'), PORT: String(port), CAI_HOST: '127.0.0.1',
    ANTHROPIC_KEY: 'test-anthropic', OPENAI_KEY: 'test-openai', ELEVEN_KEY: 'test-eleven',
    CAI_URL_ANTHROPIC: 'http://127.0.0.1:' + portAtrapy + '/v1/messages', CAI_URL_OPENAI: 'http://127.0.0.1:' + portAtrapy + '/v1',
    CAI_URL_ELEVEN: 'http://127.0.0.1:' + portAtrapy + '/eleven/v1', CAI_ZAUFANE_ADRESY: '127.0.0.1',
  });
  const proces = spawn(process.execPath, [path.join(REPO, 'serwer', 'server.js')], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proces.stdout.on('data', (d) => { log += d; });
  proces.stderr.on('data', (d) => { log += d; });
  await czekajNaPort(port, 15000);
  return { port, kat, proces, log: () => log, zatrzymaj: () => { proces.kill(); srvAtrapy.close(); fs.rmSync(kat, { recursive: true, force: true }); } };
}
async function zalogujProxy(k, port, login) {
  const s = await k.newPage();
  await s.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'load' });
  if (await s.$('input[name="login"]')) {
    await s.fill('input[name="login"]', login);
    await s.fill('input[type="password"]', HASLO);
    await Promise.all([s.waitForNavigation({ waitUntil: 'load' }), s.click('button[type="submit"], input[type="submit"]')]);
  }
  await s.waitForFunction(() => typeof generate === 'function' && document.readyState === 'complete', null, { timeout: 15000 });
  await s.evaluate(() => { if (typeof startPomin === 'function') startPomin(); });
  return s;
}
async function kontekstProxy(b, opcje) {
  const k = await b.newContext(Object.assign({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } }, opcje || {}));
  await k.addInitScript(() => { try { sessionStorage.setItem('cin_splash', '1'); localStorage.setItem('cai_lang', 'pl'); localStorage.setItem('cai_start_v1', '1'); } catch (e) { /* bez magazynu */ } });
  const bledyJs = [];
  k.on('page', (p) => { p.on('pageerror', (e) => bledyJs.push(e.message.slice(0, 160))); p.on('dialog', (d) => d.accept().catch(() => {})); });
  return { k, bledyJs };
}

// Bledy dostawcy w ksztalcie odpowiedzi API (tresc jak u Anthropic i OpenAI).
const BLEDY = {
  401: [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }],
  'za-dlugi': [400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 215000 tokens > 200000 maximum' } }],
  srodki: [400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }],
  403: [403, { type: 'error', error: { type: 'permission_error', message: 'Your API key does not have permission to use the specified resource.' } }],
  413: [413, { type: 'error', error: { type: 'request_too_large', message: 'Request exceeds the maximum allowed number of bytes.' } }],
  500: [500, { type: 'error', error: { type: 'api_error', message: 'Internal server error' } }],
  529: [529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }],
  'openai-401': [401, { error: { message: 'Incorrect API key provided: sk-atr***apa.', type: 'invalid_request_error', code: 'invalid_api_key' } }],
};
// Surowe zdania dostawcy, ktore nie moga trafic do glownego komunikatu.
const SUROWE = /invalid x-api-key|prompt is too long|credit balance|does not have permission|exceeds the maximum|Internal server error|Overloaded|Incorrect API key/i;

// opcje: dodatkowe ustawienia kontekstu (np. telefon: viewport 390, isMobile, hasTouch).
async function nowaStrona(b, jezyk, stan, opcje) {
  const k = await b.newContext(Object.assign({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } }, opcje || {}));
  await k.addInitScript((jezyk) => {
    try {
      localStorage.setItem('cai_key_anthropic', 'sk-ant-atrapa');
      localStorage.setItem('cai_key_openai', 'sk-atrapa');
      localStorage.setItem('cai_lang', jezyk);
      localStorage.setItem('cai_start_v1', '1');
      sessionStorage.setItem('cin_splash', '1');
    } catch (e) { /* tryb bez magazynu */ }
  }, jezyk);
  // stan.blad: klucz z BLEDY albo 'siec'; stan.gdzie: 'anthropic' | 'openai'.
  await k.route(/api\.anthropic\.com|api\.openai\.com|api\.elevenlabs\.io/, async (route) => {
    const req = route.request();
    const host = new URL(req.url()).hostname;
    const cel = /openai/.test(host) ? 'openai' : 'anthropic';
    if (stan.blad && req.method() === 'POST' && (stan.gdzie || 'anthropic') === cel) {
      if (stan.blad === 'siec') return route.abort('failed');
      const [status, cialo] = BLEDY[stan.blad];
      return route.fulfill({ status, contentType: 'application/json', headers: atrapa.CORS, body: JSON.stringify(cialo) });
    }
    return atrapa.obsluzRoute(route);
  });
  const s = await k.newPage();
  const bledyJs = [];
  s.on('pageerror', (e) => bledyJs.push(e.message.slice(0, 160)));
  s.on('dialog', (d) => d.accept());
  await s.goto(PLIK, { waitUntil: 'load' });
  await s.waitForTimeout(700);
  return { k, s, bledyJs };
}

const czekajNaKoniec = (s, ms) => s.waitForFunction(() => {
  const b = document.getElementById('gen-btn'), sp = document.getElementById('spinner');
  return b && !b.disabled && sp && getComputedStyle(sp).display === 'none';
}, null, { timeout: ms || 60000 });

async function generuj(s, temat, serp) {
  await s.fill('#topic', temat);
  await s.evaluate((serp) => {
    document.getElementById('use-web').checked = true;
    const u = document.getElementById('use-serp'); if (u) u.checked = !!serp;
  }, serp);
  await s.click('#gen-btn');
}

// Stan widoczny dla uzytkownika: pasek statystyk, przerobka, Fakty, JSON-LD, SERP.
const stan = (s) => s.evaluate(() => {
  const widac = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
  const st = document.getElementById('article-stats');
  const rp = document.getElementById('repurpose-panel');
  const fw = document.getElementById('fakty-wynik');
  const jb = document.getElementById('jsonld-box');
  return {
    h1: ((document.querySelector('#article h1') || {}).textContent || '').trim(),
    pasek: !!st && st.classList.contains('show') && widac(st),
    slowa: (document.getElementById('stat-words') || {}).textContent || '',
    przerobkaOtwarta: !!rp && rp.classList.contains('show'),
    przerobka: ((document.getElementById('repurpose-out') || {}).value || '').trim(),
    fakty: fw ? (fw.innerText || '').trim() : '',
    faktyZnacznik: !!(fw && fw.querySelector('[data-test-art]')),
    jsonOtwarte: !!jb && jb.classList.contains('show'),
    jsonKod: ((document.getElementById('jsonld-code') || {}).textContent || ''),
    // Przycisk SERP siedzi w menu "Wiecej", wiec liczy sie jego wlasny styl, nie uklad.
    serpPrzycisk: ((document.getElementById('serp-toggle-btn') || {}).style || {}).display === 'flex',
  };
});

async function scenariuszStanu(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  // ── Artykul A z SERP, otwarte Fakty, przerobka i JSON-LD ──
  await generuj(s, 'Pompy ciepla w domu jednorodzinnym', true);
  await krok('artykul A', czekajNaKoniec(s));
  await s.evaluate(() => { try { inspektorZamknij(); } catch (e) { /* brak panelu */ } przelaczPanelFaktow(); });
  await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none', null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: koniec ladowania Faktow'); });
  await s.evaluate(() => {
    const fw = document.getElementById('fakty-wynik');
    if (fw && fw.firstElementChild) fw.firstElementChild.setAttribute('data-test-art', 'A');
    runRepurpose('linkedin');
  });
  await s.waitForFunction(() => (document.getElementById('repurpose-out').value || '').length > 20, null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: tresc przerobki'); });
  // Typ Article: headline = H1, wiec z kodu widac, ktorego artykulu dotyczy.
  await s.evaluate(() => { document.getElementById('jsonld-type').value = 'article'; toggleJsonLd(); });
  await s.waitForTimeout(1200);
  const a = await stan(s);
  wynik('stan: artykul A z paskiem, przerobka, JSON-LD i SERP (przygotowanie)', a.pasek && a.przerobka.length > 20 && a.jsonOtwarte && a.serpPrzycisk,
    JSON.stringify({ pasek: a.pasek, przerobka: a.przerobka.length, json: a.jsonOtwarte, serp: a.serpPrzycisk }));

  // ── Artykul B bez SERP, z opoznieniem: stan W TRAKCIE ──
  await generuj(s, 'Rowery elektryczne do miasta [atrapa:opoznienie=4000@artykul]', false);
  await s.waitForTimeout(1500);
  const w = await stan(s);
  wynik('stan: w trakcie pasek statystyk schowany (R3-20)', !w.pasek, 'slowa=' + w.slowa);
  wynik('stan: w trakcie panel przerobek zamkniety i pusty', !w.przerobkaOtwarta && !w.przerobka, w.przerobka.slice(0, 60));
  wynik('stan: w trakcie bez wyniku Faktow poprzedniego artykulu', !w.faktyZnacznik, w.fakty.slice(0, 80));
  wynik('stan: w trakcie JSON-LD zamkniete', !w.jsonOtwarte);
  await zrzut(s, 'stan-w-trakcie');
  await krok('artykul B', czekajNaKoniec(s));
  await s.waitForTimeout(500);
  const pb = await stan(s);
  wynik('stan: po B pasek z liczbami B', pb.pasek && pb.slowa !== a.slowa || pb.pasek && /rower/i.test(pb.h1), 'A=' + a.slowa + ' B=' + pb.slowa);
  wynik('stan: po B bez przerobki i Faktow artykulu A', !pb.przerobka && !pb.faktyZnacznik, pb.przerobka.slice(0, 60) + ' | ' + pb.fakty.slice(0, 60));
  wynik('stan: po B bez przycisku SERP (B pisany bez SERP)', !pb.serpPrzycisk);
  const klik = await s.evaluate(() => { document.getElementById('jsonld-type').value = 'article'; toggleJsonLd(); return document.getElementById('jsonld-box').classList.contains('show'); });
  wynik('stan: pierwszy klik JSON-LD po nowym artykule otwiera pole', klik);
  await s.waitForTimeout(1000);
  const headlineB = await s.evaluate(() => ((document.getElementById('jsonld-code').textContent || '').match(/"headline"\s*:\s*"([^"]*)"/) || [])[1] || '');
  wynik('stan: JSON-LD opisuje artykul B', /rower/i.test(headlineB), headlineB);

  // ── Artykul A z historii ──
  await s.evaluate(() => { runRepurpose('linkedin'); });
  await s.waitForFunction(() => (document.getElementById('repurpose-out').value || '').length > 20, null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: tresc przerobki'); });
  await s.evaluate(() => otworzWGeneratorze(1));
  await s.waitForTimeout(900);
  const h = await stan(s);
  wynik('stan: z historii przerobka zamknieta i pusta', !h.przerobkaOtwarta && !h.przerobka, h.przerobka.slice(0, 60));
  wynik('stan: z historii bez przycisku SERP cudzego artykulu', !h.serpPrzycisk);
  wynik('stan: z historii JSON-LD zamkniete i puste', !h.jsonOtwarte && !h.jsonKod.trim(), h.jsonKod.slice(0, 60));
  await s.evaluate(() => { document.getElementById('jsonld-type').value = 'article'; toggleJsonLd(); });
  await s.waitForTimeout(1000);
  const headlineA = await s.evaluate(() => ((document.getElementById('jsonld-code').textContent || '').match(/"headline"\s*:\s*"([^"]*)"/) || [])[1] || '');
  wynik('stan: z historii JSON-LD opisuje artykul A', /pomp/i.test(headlineA) && /pomp/i.test(h.h1), 'H1=' + h.h1 + ' headline=' + headlineA);

  // ── Fakty bez zaznaczonych zrodel (R3-27) ──
  for (const ktore of ['pierwsze', 'ponowne']) {
    await s.evaluate(() => {
      const p = document.getElementById('fakty-panel');
      if (p && getComputedStyle(p).display !== 'none') przelaczPanelFaktow();
      przelaczPanelFaktow();
    });
    await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none', null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: koniec ladowania Faktow'); });
    await s.waitForTimeout(400);
    const f = await s.evaluate(() => {
      const fw = document.getElementById('fakty-wynik');
      const ponow = document.getElementById('fakty-refresh-btn');
      return {
        tekst: (fw.innerText || '').replace(/\s+/g, ' ').trim(),
        zielone: !!fw.querySelector('.stan-ok, [style*="c-sukces"]'),
        akcja: [...fw.querySelectorAll('button')].some((x) => x.textContent.indexOf(_t('fakty-wybierz-zrodla')) !== -1),
        ponow: !!ponow && getComputedStyle(ponow).display !== 'none',
      };
    });
    wynik('fakty bez zrodel (' + ktore + '): bez zielonego "bez zastrzezen", z akcja Bazy, bez "Sprawdz ponownie"',
      !f.zielone && f.akcja && !f.ponow, JSON.stringify(f).slice(0, 260));
  }

  // ── Liczby po polsku ──
  const liczby = await s.evaluate(() => ({ koszt: (document.getElementById('h-cost') || {}).textContent || '', fog: (document.getElementById('stat-fog') || {}).textContent || '' }));
  // R9-T: po polsku kwota przed waluta ("0,08 USD"); "$1,984" czytalo sie jak 1984 dolary.
  wynik('liczby: koszt sesji z przecinkiem dziesietnym i USD po kwocie (PL)', /^\d+,\d{2,3}\u00a0USD$/.test(liczby.koszt), liczby.koszt);
  wynik('liczby: FOG bez kropki dziesietnej (PL)', !/\d\.\d/.test(liczby.fog), liczby.fog);
  wynik('stan: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'stan');
  await k.close();
}

// ── Runda 4, logika generowania (wykonawca A) ──────────────────────────────
// kod-01 pasek wyniku z Historii i po bledzie, kod-03 Generuj grupowo, kod-04 edycja,
// kod-05 Dopracuj tekst, kod-07 jedno generowanie naraz i Popraw, kod-16 spinner i jezyk.
async function scenariuszR4Logiki(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const zapytania = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /anthropic\.com/.test(z.url())) zapytania.push(z.postData() || ''); });
  const artykuly = (od) => zapytania.slice(od).filter((t) => /Keywords to include naturally/.test(t));
  const ocenyPremium = (od) => zapytania.slice(od).filter((t) => /strict hybrid SEO\+AIO content evaluator|"AIO evaluator\.|"SEO content evaluator\./.test(t));
  const poprawy = (od) => zapytania.slice(od).filter((t) => /You are an? (hybrid SEO\+AIO|SEO|AIO) editor\. Fix only/.test(t));
  const powiadomienia = () => s.evaluate(() => [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent).join(' | '));
  const bezPowiadomien = () => s.evaluate(() => document.querySelectorAll('.powiadomienie').forEach((p) => p.remove()));
  const przyciski = () => s.evaluate(() => {
    const ids = ['fakty-btn', 'aeo-btn', 'geo-btn', 'tts-btn', 'premium-fix-btn', 'repurpose-wrap', 'jsonld-btn', 'seo-btn', 'copy-btn', 'edit-btn'];
    const brak = ids.filter((id) => { const el = document.getElementById(id); return !el || el.style.display === 'none'; });
    const wiecej = (document.getElementById('grupa-wiecej-wrap') || {}).style || {};
    return { brak, wiecej: wiecej.display };
  });

  // ── kod-01: ten sam pasek po generowaniu, z Historii i po bledzie ──
  await generuj(s, 'Artykul do paska wyniku', false);
  await krok('R4 artykul do paska', czekajNaKoniec(s));
  await s.evaluate(() => otworzWGeneratorze(0));
  await s.waitForTimeout(400);
  let p = await przyciski();
  wynik('R4 kod-01: z Historii pasek ma Fakty, AEO, GEO, Posluchaj, Dopracuj, przerobki, JSON-LD i Wiecej', !p.brak.length && p.wiecej === 'inline-flex', JSON.stringify(p));
  await generuj(s, 'Blad przed historia [atrapa:529@artykul]', false);
  await krok('R4 blad generowania', czekajNaKoniec(s));
  await s.evaluate(() => otworzWGeneratorze(0));
  await s.waitForTimeout(400);
  p = await przyciski();
  wynik('R4 kod-01: po bledzie artykul z Historii ma pelny pasek', !p.brak.length && p.wiecej === 'inline-flex', JSON.stringify(p));

  // ── kod-04: zapis poprawek w trakcie edycji, nowe generowanie konczy edycje ──
  await s.evaluate(() => toggleEdit());
  await s.click('#article p');
  await s.keyboard.press('End');
  await s.keyboard.type(' WPISANE1');
  await s.waitForTimeout(1600);
  const e1 = await s.evaluate(() => ({ edycja: editMode, hist: (wpisHistorii(biezacyHist) || {}).html || '' }));
  wynik('R4 kod-04: poprawki w historii bez Gotowe (1 s po zmianie)', e1.edycja && /WPISANE1/.test(e1.hist), 'edycja=' + e1.edycja);
  await s.keyboard.type(' WPISANE2');
  await generuj(s, 'Nowy artykul w trakcie edycji', false);
  await krok('R4 generowanie po edycji', czekajNaKoniec(s));
  const e2 = await s.evaluate(() => ({
    klasa: document.body.classList.contains('edit-active'),
    pasek: document.getElementById('fmt-toolbar').classList.contains('show'),
    edycja: editMode, stary: (history[1] || {}).html || '',
  }));
  wynik('R4 kod-04: nowe generowanie konczy edycje (bez edit-active i paska formatowania)', !e2.klasa && !e2.pasek && !e2.edycja, JSON.stringify({ klasa: e2.klasa, pasek: e2.pasek }));
  wynik('R4 kod-04: poprawki sprzed generowania zapisane w poprzednim wpisie', /WPISANE2/.test(e2.stary));

  // ── kod-05: Dopracuj tekst (znaczniki atrapy w temacie ARTYKULU: Dopracuj czyta kontekst artykulu, kod-08) ──
  await generuj(s, 'Artykul do dopracowania', false);
  await krok('R4 artykul do dopracowania', czekajNaKoniec(s));
  const przed = await s.evaluate(() => ({ hist: wpisHistorii(biezacyHist).html, zrodla: !!document.querySelector('#article .zrodla-box') }));
  let od = zapytania.length;
  await s.evaluate(() => { kontekstArt.temat = 'Artykul do dopracowania [atrapa:ocena=55@ocena-premium]'; runPostGenerationPremium(); });
  await krok('R4 dopracowanie', czekajNaKoniec(s, 30000));
  const po = await s.evaluate(() => ({ hist: wpisHistorii(biezacyHist).html, art: htmlDoZapisu(document.getElementById('article')), zrodla: !!document.querySelector('#article .zrodla-box'), odz: document.getElementById('out-badge').className }));
  const pop = poprawy(od);
  wynik('R4 kod-05: wynik Dopracuj w historii', po.hist !== przed.hist && po.hist === po.art && /ready/.test(po.odz), 'zmieniony=' + (po.hist !== przed.hist) + ' zgodny=' + (po.hist === po.art));
  wynik('R4 kod-05: do modelu bez listy zrodel, zrodla wracaja', pop.length === 1 && !/zrodla-box/.test(pop[0]) && po.zrodla === przed.zrodla, JSON.stringify({ poprawy: pop.length, zrodlaPrzed: przed.zrodla, zrodlaPo: po.zrodla }));
  await s.evaluate(() => { kontekstArt.temat = 'Dlugie dopracowanie [atrapa:opoznienie=8000@ocena-premium]'; runPostGenerationPremium(); });
  await s.waitForTimeout(1000);
  await s.click('#spin-stop');
  const przerwane = await krok('R4 Przerwij konczy Dopracuj', czekajNaKoniec(s, 3000));
  wynik('R4 kod-05: Przerwij zatrzymuje Dopracuj tekst', przerwane && await s.evaluate(() => !/ready|running/.test(document.getElementById('out-badge').className) && !!document.querySelector('#article h1')));
  await czekajNaKoniec(s, 15000).catch(() => {});
  await bezPowiadomien();
  await s.evaluate(() => { kontekstArt.temat = 'Blad dopracowania [atrapa:529@ocena-premium]'; runPostGenerationPremium(); });
  await krok('R4 Dopracuj z bledem', czekajNaKoniec(s, 30000));
  const pw = await powiadomienia();
  const wzorBledu = await s.evaluate(() => _t('msg-premium-blad').trim());
  wynik('R4 kod-05: blad Dopracuj widoczny, odznaka bez "gotowe"', pw.indexOf(wzorBledu) !== -1 && await s.evaluate(() => !/ready/.test(document.getElementById('out-badge').className)), pw.slice(0, 160));

  // ── kod-16: zmiana jezyka w trakcie nie cofa napisu spinnera ──
  await generuj(s, 'Jezyk w trakcie [atrapa:opoznienie=6000@artykul]', false);
  await s.waitForTimeout(3000);
  const sp = await s.evaluate(() => { applyLang('en'); const t = document.getElementById('spin-label').textContent; applyLang('pl');
    return { t, etap1: I18N.en['spin-knowledge'], pisanie: [I18N.en['spin-generating'], I18N.en['spin-generating-seo-aio']] }; });
  wynik('R4 kod-16: spinner po zmianie jezyka zostaje na etapie pisania', sp.t !== sp.etap1 && sp.pisanie.indexOf(sp.t) !== -1, JSON.stringify(sp));

  // ── kod-07: drugie generowanie w trakcie pierwszego ──
  od = zapytania.length;
  await s.evaluate(() => {
    openImproveModal();
    document.getElementById('improve-input').value = 'TEKST-W-TRAKCIE do poprawy';
    runImprove();
    generujZSzyny();
  });
  await s.waitForTimeout(500);
  const dwa = { artykuly: artykuly(od).length, pow: await powiadomienia() };
  wynik('R4 kod-07: Popraw i Ctrl+Enter w trakcie nie startuja drugiego generowania', dwa.artykuly === 0 && /trwa|already running/.test(dwa.pow), JSON.stringify(dwa).slice(0, 200));
  await krok('R4 koniec generowania', czekajNaKoniec(s));
  await s.evaluate(() => closeImproveModal());

  // ── kod-07: Popraw z samokorekta nie gubi wklejonego tekstu ──
  od = zapytania.length;
  await s.evaluate(() => {
    magazyn.removeItem('cai_samokorekta_ok');
    premiumMode = true;
    openImproveModal();
    document.getElementById('improve-input').value = 'MOJ-STARY-TEKST o rowerach miejskich i ich serwisie.';
    runImprove();
  });
  await s.waitForTimeout(400);
  await krok('R4 Popraw z samokorekta', czekajNaKoniec(s));
  const pt = await s.evaluate(() => { const o = document.getElementById('premium-modal').classList.contains('open'); closePremiumModal(); premiumMode = false; pokazSamokorekte();
    return { okno: o, tymczasowy: docs.some((d) => /MOJ-STARY-TEKST/.test(d.content || '')) }; });
  wynik('R4 kod-07: Popraw z samokorekta wysyla wklejony tekst', artykuly(od).some((t) => /MOJ-STARY-TEKST/.test(t)) && !pt.okno && !pt.tymczasowy, JSON.stringify(pt));

  // ── kod-03 / UX4-03: Generuj grupowo ──
  await bezPowiadomien();
  od = zapytania.length;
  const histPrzed = await s.evaluate(() => history.length);
  await s.evaluate(() => {
    keywords.length = 0; keywords.push('ludowe stroje krakowskie'); renderKws();
    document.getElementById('topic').value = 'Temat z briefu';
    magazyn.setItem('cai_samokorekta_ok', '1');
    premiumMode = true; pokazSamokorekte();
    openBulkModal();
    document.getElementById('bulk-topics').value = 'Rowery miejskie\nPompy ciepla [atrapa:529@artykul]\nKawa w biurze';
    updateBulkCount();
    startBulkGenerate();
  });
  await krok('R4 kolejka grupowa', s.waitForFunction(() => !bulkRunning, null, { timeout: 90000 }));
  const g = await s.evaluate(() => ({ temat: document.getElementById('topic').value, status: document.getElementById('bulk-status').textContent,
    ponow: !!document.getElementById('bulk-ponow') && document.getElementById('bulk-ponow').style.display !== 'none', hist: history.length }));
  const art = artykuly(od);
  wynik('R4 kod-03: tematy z kolejki bez fraz z briefu', art.length === 3 && !art.some((t) => /ludowe stroje/.test(t)) && !zapytania.slice(od).some((t) => /"zapytanie":"ludowe/.test(t)), 'artykulow=' + art.length);
  wynik('R4 kod-03: samokorekta dla calej kolejki', ocenyPremium(od).length === 2, 'ocen premium=' + ocenyPremium(od).length);
  wynik('R4 UX4-03: brief nie podmieniony na temat z kolejki', g.temat === 'Temat z briefu', g.temat);
  wynik('R4 UX4-03: licznik liczy tylko udane, jest Ponow nieudane', /2 z 3/.test(g.status) && g.ponow && g.hist === histPrzed + 2, JSON.stringify(g));
  await s.evaluate(() => { keywords.length = 0; renderKws(); });

  // ── kod-03: Escape w trakcie zatrzymuje kolejke ──
  od = zapytania.length;
  const histStop = await s.evaluate(() => history.length);
  await s.evaluate(() => {
    openBulkModal();
    document.getElementById('bulk-topics').value = 'Dlugi temat [atrapa:opoznienie=8000@artykul]\nDrugi temat\nTrzeci temat';
    updateBulkCount();
    startBulkGenerate();
  });
  await s.waitForTimeout(1200);
  await s.keyboard.press('Escape');
  const zamkniete = await s.evaluate(() => !document.getElementById('bulk-modal').classList.contains('open'));
  const koniec = await krok('R4 kolejka zatrzymana', s.waitForFunction(() => !bulkRunning && getComputedStyle(document.getElementById('spinner')).display === 'none', null, { timeout: 5000 }));
  await s.waitForTimeout(1200);
  const hs = await s.evaluate(() => history.length);
  wynik('R4 kod-03: Escape zamyka okno i zatrzymuje kolejke (bez kolejnych tematow)', zamkniete && koniec && artykuly(od).length === 1 && hs === histStop, JSON.stringify({ zamkniete, artykuly: artykuly(od).length, hist: hs - histStop }));

  wynik('R4 logika: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r4-logika');
  await k.close();
}

async function scenariuszBledow(b) {
  const st = {};
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', st);
  const tekstBledu = () => s.evaluate(() => {
    const kb = document.querySelector('#article .komunikat-bledu');
    if (!kb) return null;
    const p = kb.querySelector('p');
    return {
      tekst: (p ? p.innerText : kb.innerText).replace(/\s+/g, ' ').trim(),
      ponow: !!kb.querySelector('.ponow-generowanie'),
      klucze: !!kb.querySelector('[onclick="otworzUstawieniaKlucza()"]'),
      pasek: document.getElementById('article-stats').classList.contains('show'),
    };
  });
  const oczekiwane = {
    401: ['err-klucz', false, true], 'za-dlugi': ['err-za-dlugi', false, false], srodki: ['err-srodki', false, false],
    403: ['err-uprawnienia', false, false], 413: ['err-za-duze', false, false],
    500: ['err-server-500', true, false], 529: ['err-overloaded', true, false], siec: ['err-siec', true, false],
  };
  // Najpierw udany artykul: pasek statystyk po bledzie nie moze zostac z jego liczbami.
  await generuj(s, 'Udany artykul przed bledami', false);
  await krok('artykul przed bledami', czekajNaKoniec(s));
  for (const [blad, [klucz, ponow, klucze]] of Object.entries(oczekiwane)) {
    st.blad = blad; st.gdzie = 'anthropic';
    await generuj(s, 'Test komunikatu bledu ' + blad, false);
    await krok('blad ' + blad, czekajNaKoniec(s));
    const t = await tekstBledu();
    const wzor = await s.evaluate((k) => _t(k), klucz);
    wynik('blad ' + blad + ': komunikat ze slownika, bez surowego tekstu dostawcy',
      !!t && t.tekst.indexOf(wzor) !== -1 && !SUROWE.test(t.tekst), t ? t.tekst.slice(0, 160) : 'brak komunikatu');
    wynik('blad ' + blad + ': "Sprobuj ponownie" ' + (ponow ? 'jest' : 'nie ma') + (klucze ? ', jest przycisk kluczy' : ''),
      !!t && t.ponow === ponow && t.klucze === klucze, JSON.stringify(t));
    wynik('blad ' + blad + ': pasek statystyk poprzedniego artykulu schowany', !!t && !t.pasek);
  }
  st.blad = null;

  // Panel SEO: ten sam komunikat w panelu, ponowienie tylko przy bledzie przejsciowym.
  await generuj(s, 'Artykul do oceny SEO', false);
  await krok('artykul do oceny', czekajNaKoniec(s));
  for (const [blad, klucz, ponow] of [['401', 'err-klucz', false], ['529', 'err-overloaded', true]]) {
    st.blad = blad; st.gdzie = 'anthropic';
    await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
    await s.waitForFunction(() => !!document.querySelector('#seo-content .komunikat-bledu'), null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: komunikat bledu w panelu SEO'); });
    const p = await s.evaluate((k) => {
      const kb = document.querySelector('#seo-content .komunikat-bledu');
      return kb ? { ok: kb.innerText.indexOf(_t(k)) !== -1, ponow: !!kb.querySelector('.ponow-generowanie'), tekst: kb.innerText.slice(0, 160) } : null;
    }, klucz);
    wynik('panel SEO, blad ' + blad + ': komunikat ze slownika, ponowienie ' + (ponow ? 'jest' : 'nie ma'),
      !!p && p.ok && p.ponow === ponow && !SUROWE.test(p.tekst.split('\n')[0]), JSON.stringify(p));
  }
  st.blad = null;

  // Generator grafik: zly klucz OpenAI w powiadomieniu, bez surowego "Incorrect API key".
  st.blad = 'openai-401'; st.gdzie = 'openai';
  await s.evaluate(() => {
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    const c = document.getElementById('img-context'); if (c) c.value = 'Pompa ciepla w ogrodzie';
    generateImage();
  });
  await s.waitForFunction(() => document.querySelectorAll('.powiadomienie').length > 0, null, { timeout: 30000 }).catch(() => { throw new Error('nie doczekano: powiadomienie'); });
  const pow = await s.evaluate(() => [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent).join(' | '));
  const wzorKlucza = await s.evaluate(() => _t('err-klucz'));
  wynik('grafika, zly klucz OpenAI: powiadomienie ze slownika', pow.indexOf(wzorKlucza) !== -1 && !SUROWE.test(pow), pow.slice(0, 200));
  st.blad = null;
  wynik('bledy: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'bledy');
  await k.close();

  // Interfejs EN: ten sam blad po angielsku, liczby z kropka.
  const en = {};
  const e = await nowaStrona(b, 'en', en);
  en.blad = '401'; en.gdzie = 'anthropic';
  await generuj(e.s, 'Error message test in English', false);
  await krok('blad EN', czekajNaKoniec(e.s));
  const tEn = await e.s.evaluate(() => {
    const kb = document.querySelector('#article .komunikat-bledu');
    return kb ? kb.innerText.replace(/\s+/g, ' ').trim() : '';
  });
  wynik('EN: zly klucz po angielsku, bez polskiego zdania', /rejected the API key/.test(tEn) && !/Dostawca|Błąd/.test(tEn), tEn.slice(0, 160));
  en.blad = null;
  await generuj(e.s, 'English article for numbers', false);
  await krok('artykul EN', czekajNaKoniec(e.s));
  const kosztEn = await e.s.evaluate(() => (document.getElementById('h-cost') || {}).textContent || '');
  wynik('EN: koszt sesji z kropka dziesietna', /^\$\d+\.\d{2,3}$/.test(kosztEn), kosztEn);
  wynik('EN: bez bledow JavaScript', !e.bledyJs.length, e.bledyJs.join(' | '));
  await e.k.close();
}

// ── Runda 4, wykonawca B: historia z trwalym id, kontekst artykulu, funkcje wyniku ──
// Tresci zapytan do dostawcy zbierane, zeby sprawdzic, z jakiego kontekstu korzysta
// funkcja: z artykulu czy z briefu.
function zbieraczZapytan(s) {
  const lista = [];
  s.on('request', (r) => {
    if (r.method() !== 'POST' || !/api\.anthropic\.com/.test(r.url())) return;
    try { lista.push(r.postData() || ''); } catch (e) { /* bez ciala */ }
  });
  return {
    lista,
    ostatnie: (re) => [...lista].reverse().find((t) => re.test(t)) || '',
    wyczysc: () => { lista.length = 0; },
  };
}
async function czekajNaZapytanie(s, z, re, ms) {
  const koniec = Date.now() + (ms || 20000);
  while (Date.now() < koniec) { if (z.ostatnie(re)) return z.ostatnie(re); await s.waitForTimeout(150); }
  throw new Error('nie doczekano zapytania ' + re);
}

async function scenariuszHistoriiR4(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const z = zbieraczZapytan(s);
  const RE_TYT = /SEO title specialist/;

  // ── kod-06: odznaczone dokumenty bazy nie ida do artykulu ──
  await s.evaluate(() => {
    addDoc('Notatka odznaczona', 'ZNACZNIK-ODZNACZONY-1 tresc dokumentu, ktorego autor nie chce w artykule.', '📄');
    docs.forEach((d) => { d.selected = false; });
    renderDocs();
    keywords.length = 0; keywords.push('fraza-artykulu-a'); renderKws();
    document.getElementById('extra').value = 'WYTYCZNA-A';
  });
  z.wyczysc();
  await generuj(s, 'Pompy ciepla AAA', false);
  await krok('R4 artykul A', czekajNaKoniec(s));
  const artA = z.ostatnie(/expert content strategist|SEO and content writer/);
  wynik('R4 kod-06: odznaczony dokument nie trafia do promptu artykulu', !!artA && artA.indexOf('ZNACZNIK-ODZNACZONY-1') === -1, artA ? 'znacznik w promptcie' : 'brak zapytania');
  const etykieta = await s.evaluate(() => [(document.getElementById('kb-select-label') || {}).textContent || '', _t('sidebar-none-selected')]);
  wynik('R4 kod-06: panel mowi, ze nic nie zaznaczone nie zostanie uzyte', etykieta[0] === etykieta[1], etykieta[0]);
  const wpisA = await s.evaluate(() => ({ id: biezacyHist, mag: magazyn.getItem('cai_biezacy'), k: history[0].kontekst, ts: history[0].ts }));
  wynik('R4 kod-09: wpis ma trwale id, cai_biezacy to id', typeof wpisA.id === 'string' && wpisA.id === wpisA.mag && !!wpisA.ts, JSON.stringify(wpisA).slice(0, 200));
  wynik('R4 kod-08: wpis niesie kontekst artykulu (frazy, typ, jezyk, wytyczne)',
    !!wpisA.k && (wpisA.k.frazy || []).join() === 'fraza-artykulu-a' && wpisA.k.jezyk === 'Polski' && !!wpisA.k.typ && wpisA.k.extra === 'WYTYCZNA-A', JSON.stringify(wpisA.k));

  // ── kod-11: kontekst grafiki z artykulu A (tak jak przy otwarciu Grafiki) ──
  await s.evaluate(() => { toggleImgPanel(); toggleImgPanel(); });
  const grafA = await s.evaluate(() => document.getElementById('img-context').value);

  // ── kod-08: brief opisuje juz nastepny tekst; Tytuly, SEO i AIO biora artykul ──
  await s.evaluate(() => {
    document.getElementById('topic').value = 'NOWY TEMAT W TOKU';
    keywords.length = 0; keywords.push('nowa-fraza-briefu'); renderKws();
    document.getElementById('lang').value = 'English';
  });
  z.wyczysc();
  await s.evaluate(() => { openTitlesPanel(); });
  const tyt = await czekajNaZapytanie(s, z, RE_TYT);
  wynik('R4 kod-08: Tytuly z tematu i frazy artykulu, nie z briefu',
    /Topic: Pompy ciepla AAA/.test(tyt) && /Main keyword: fraza-artykulu-a/.test(tyt) && !/NOWY TEMAT|nowa-fraza-briefu/.test(tyt) && /in Polish/.test(tyt), tyt.slice(0, 300));
  await s.waitForTimeout(600);
  await s.evaluate(() => closeTitlesModal());
  await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
  const seo = await czekajNaZapytanie(s, z, /content SEO expert evaluating/);
  wynik('R4 kod-08: ocena SEO z tematu i fraz artykulu', /Temat: Pompy ciepla AAA/.test(seo) && /fraza-artykulu-a/.test(seo) && !/NOWY TEMAT/.test(seo), seo.slice(0, 200));
  await s.evaluate(() => { aioOpen = false; toggleAioPanel(true); });
  const aio = await czekajNaZapytanie(s, z, /AIO \(AI Overview Optimization\) expert/);
  wynik('R4 kod-08: ocena AIO z tematu artykulu', /Pompy ciepla AAA/.test(aio) && !/NOWY TEMAT/.test(aio), aio.slice(0, 200));
  await s.waitForTimeout(600);
  await s.evaluate(() => { document.getElementById('lang').value = 'Polski'; });

  // ── kod-08: napis ladowania Tytulow po bledzie wraca do "Generuje warianty" ──
  const ladowanie = await s.evaluate(() => {
    document.getElementById('titles-loading').textContent = 'STARY BLAD';
    openTitlesPanel();
    return [document.getElementById('titles-loading').textContent, _t('titles-loading')];
  });
  wynik('R4 kod-08: Tytuly przy otwarciu pokazuja napis ladowania, nie stary blad', ladowanie[0] === ladowanie[1], ladowanie[0]);
  await s.waitForTimeout(800);
  await s.evaluate(() => closeTitlesModal());

  // ── kod-12: przerobka z calego artykulu, bez zrodel i meta; bez wyscigu ──
  // LinkedIn odpowiada wolno, FAQ szybko: stara odpowiedz nie moze nadpisac nowej.
  await s.route(/api\.anthropic\.com/, async (route) => {
    const cialo = route.request().postData() || '';
    if (/content repurposing specialist/.test(cialo) && /LinkedIn/.test(cialo)) await new Promise((ok) => setTimeout(ok, 2500));
    return route.fallback();
  });
  const metaA = await s.evaluate(() => {
    const art = document.getElementById('article');
    const p = document.createElement('p'); p.textContent = 'dlugi tekst '.repeat(500) + ' ZNACZNIK-KONCA-ARTYKULU';
    const meta = art.querySelector('.meta-box'); art.insertBefore(p, meta || null);
    return ((art.querySelector('.meta-box p') || {}).textContent || '').trim();
  });
  z.wyczysc();
  await s.evaluate(() => { runRepurpose('linkedin'); });
  await s.waitForTimeout(300);
  await s.evaluate(() => { runRepurpose('faq'); });
  await s.waitForTimeout(4000);
  const rp = await s.evaluate(() => ({ tytul: document.getElementById('repurpose-title').textContent, tekst: document.getElementById('repurpose-out').value }));
  wynik('R4 kod-12: spozniona przerobka LinkedIn nie nadpisuje FAQ', /Q:/.test(rp.tekst), rp.tytul + ' | ' + rp.tekst.slice(0, 120));
  const rpZap = z.ostatnie(/content repurposing specialist/);
  wynik('R4 kod-12: przerobka dostaje koniec dlugiego artykulu, bez opisu meta',
    rpZap.indexOf('ZNACZNIK-KONCA-ARTYKULU') !== -1 && (!metaA || rpZap.indexOf(metaA.slice(0, 60)) === -1) && /temat: Pompy ciepla AAA/.test(rpZap), rpZap.length + ' znakow');
  await s.unroute(/api\.anthropic\.com/);

  // ── Artykul B; kod-11: kontekst grafiki A nie przechodzi na B ──
  await s.evaluate(() => { keywords.length = 0; renderKws(); document.getElementById('extra').value = ''; });
  await generuj(s, 'Rowery elektryczne BBB', false);
  await krok('R4 artykul B', czekajNaKoniec(s));
  const grafPoB = await s.evaluate(() => document.getElementById('img-context').value);
  await s.evaluate(() => { toggleImgPanel(); toggleImgPanel(); });
  const grafB = await s.evaluate(() => document.getElementById('img-context').value);
  wynik('R4 kod-11: grafika po nowym artykule nie opisuje poprzedniego', grafA.length > 20 && grafPoB === '' && /rower/i.test(grafB),
    JSON.stringify({ a: grafA.slice(0, 40), poB: grafPoB.slice(0, 40), b: grafB.slice(0, 40) }));
  z.wyczysc();
  // Artykul angielski: prompt grafiki nie moze mowic "Article content (Polish".
  await s.evaluate(() => { const j = jezykArtykulu; jezykArtykulu = 'en'; const o = imgBuildAIPrompt('Heat pumps at home', 'photo', '', 1024, 1024); jezykArtykulu = j; return o.then(() => '', () => ''); });
  const graf = await czekajNaZapytanie(s, z, /expert art director/).catch(() => '');
  wynik('R4 kod-11: prompt grafiki z jezykiem artykulu, nie na sztywno "Polish"', /Article content \(English/.test(graf), graf.slice(0, 200));

  // ── kod-02: otwarcie A z Historii nie rusza briefu; kontekst A w Tytulach ──
  await s.evaluate(() => { document.getElementById('topic').value = 'NOWY TEMAT W TOKU'; });
  const idA = wpisA.id;
  await s.evaluate((id) => otworzWGeneratorze(id), idA);
  await s.waitForTimeout(500);
  const poHist = await s.evaluate(() => ({ t: document.getElementById('topic').value, h1: ((document.querySelector('#article h1') || {}).textContent || ''), biez: biezacyHist }));
  wynik('R4 kod-02: otwarcie wpisu z Historii nie nadpisuje tematu w briefie', poHist.t === 'NOWY TEMAT W TOKU' && /pomp|fraza-artykulu-a/i.test(poHist.h1) && poHist.biez === idA, JSON.stringify(poHist));
  z.wyczysc();
  await s.evaluate(() => { openTitlesPanel(); });
  const tytA = await czekajNaZapytanie(s, z, RE_TYT);
  wynik('R4 kod-08: Tytuly artykulu z Historii z jego tematu i frazy', /Topic: Pompy ciepla AAA/.test(tytA) && /fraza-artykulu-a/.test(tytA), tytA.slice(0, 200));
  await s.waitForTimeout(600);
  await s.evaluate(() => closeTitlesModal());

  // ── kod-17: wybrana wersja w historii, osobne wyniki ocen, hash z calego tekstu ──
  const wersja = await s.evaluate(() => {
    const art = document.getElementById('article');
    addVersion(htmlDoZapisu(art), 'A');
    const kopia = art.cloneNode(true); kopia.querySelector('h1').textContent = 'WERSJA-DRUGA';
    addVersion(kopia.innerHTML, 'B');
    activeVersion = 0; // na ekranie jest wersja A
    switchVersion(1);
    const poB = wpisHistorii(biezacyHist).html.indexOf('WERSJA-DRUGA') !== -1;
    seoCache = { articleHash: 1, result: {} };
    switchVersion(0);
    return { poB, poA: wpisHistorii(biezacyHist).html.indexOf('WERSJA-DRUGA') === -1, cache: seoCache,
      hash: simpleHash('x'.repeat(600) + 'a') !== simpleHash('x'.repeat(600) + 'b'),
      zapis: JSON.parse(magazyn.getItem('cai_history_v2')).find((h) => h.id === biezacyHist).html.indexOf('WERSJA-DRUGA') === -1 };
  });
  wynik('R4 kod-17: wybrana wersja trafia do wpisu historii i magazynu', wersja.poB && wersja.poA && wersja.zapis, JSON.stringify(wersja));
  wynik('R4 kod-17: przelaczenie wersji zeruje cache ocen, hash z calego tekstu', wersja.cache === null && wersja.hash, JSON.stringify(wersja));

  // ── kod-09: podglad na komputerze nie kasuje wersji; "Otworz" otwiera wlasciwy wpis ──
  const idB = await s.evaluate(() => history[0].id);
  await s.evaluate(() => { switchTab('history', document.querySelector('.tab[onclick*="history"]')); });
  await s.evaluate((id) => previewHistory(id), idB);
  const podglad = await s.evaluate(() => ({ wersje: versions.length, pasek: document.getElementById('versions-bar').classList.contains('show') }));
  wynik('R4 kod-09: podglad Historii nie kasuje wersji artykulu w generatorze', podglad.wersje === 2 && podglad.pasek, JSON.stringify(podglad));
  await s.evaluate((id) => previewHistory(id), idA);
  await s.evaluate(() => { switchTab('generator', document.querySelector('.tab[onclick*="generator"]')); });
  await generuj(s, 'Kawa w biurze CCC', false);
  await krok('R4 artykul C', czekajNaKoniec(s));
  await s.evaluate(() => document.getElementById('h-preview-otworz').click());
  await s.waitForTimeout(500);
  const otw = await s.evaluate(() => ({ h1: ((document.querySelector('#article h1') || {}).textContent || ''), biez: biezacyHist }));
  wynik('R4 kod-09: "Otworz w generatorze" po nowym artykule otwiera podgladany wpis', otw.biez === idA && /pomp|fraza-artykulu-a/i.test(otw.h1), JSON.stringify(otw));

  // ── kod-17: data we wpisie i usuwanie z potwierdzeniem ──
  await s.evaluate(() => { switchTab('history', document.querySelector('.tab[onclick*="history"]')); renderHistory(); });
  const meta = await s.evaluate(() => [(document.querySelector('#h-list-inner .h-item .h-item-meta') || {}).textContent || '', new Date().toLocaleString('pl-PL', { month: 'short' })]);
  wynik('R4 kod-17: wpis historii pokazuje date, nie tylko godzine', meta[0].indexOf(meta[1]) !== -1 && /\d{2}:\d{2}/.test(meta[0]), meta[0]);
  const przed = await s.evaluate(() => history.length);
  await s.click('#h-list-inner .h-item[data-id="' + idA + '"] .h-usun');
  await s.waitForTimeout(300);
  const usun = await s.evaluate((id) => ({ n: history.length, jest: !!wpisHistorii(id), mag: JSON.parse(magazyn.getItem('cai_history_v2')).some((h) => h.id === id), biez: biezacyHist }), idA);
  wynik('R4 kod-17: usuniecie wpisu (po potwierdzeniu) z listy i magazynu', usun.n === przed - 1 && !usun.jest && !usun.mag && usun.biez === null, JSON.stringify(usun));

  // ── kod-10: bez obcinania dlugiego artykulu i dokumentu; pelny magazyn - komunikat ──
  const zapis = await s.evaluate(() => {
    history[0].html = '<h1>Dlugi</h1><p>' + 'slowo '.repeat(8000) + 'KONIEC-ARTYKULU</p>';
    addDoc('Dlugi dokument', 'tekst '.repeat(12000) + 'KONIEC-DOKUMENTU', '📄');
    saveState();
    const h = JSON.parse(magazyn.getItem('cai_history_v2'))[0];
    const d = JSON.parse(magazyn.getItem('cai_docs_v2')).find((x) => x.name === 'Dlugi dokument');
    return { h: h.html.indexOf('KONIEC-ARTYKULU') !== -1, jezyk: h.jezyk, d: !!d && d.content.indexOf('KONIEC-DOKUMENTU') !== -1 };
  });
  wynik('R4 kod-10: dlugi artykul i dokument zapisane w calosci, z jezykiem wpisu', zapis.h && zapis.d && zapis.jezyk === 'pl', JSON.stringify(zapis));
  const pelny = await s.evaluate(() => {
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    for (let i = 0; i < 6; i++) history.push(Object.assign({}, history[0], { id: 'stary' + i, topic: 'Stary ' + i }));
    const n = history.length;
    const oryg = magazyn.setItem;
    // Atrapa pelnego magazynu: historia miesci sie najwyzej w 3 wpisach.
    magazyn.setItem = function (klucz, v) { if (klucz === 'cai_history_v2' && JSON.parse(v).length > 3) return false; return oryg.call(magazyn, klucz, v); };
    try { saveState(); } finally { magazyn.setItem = oryg; }
    return { przed: n, po: history.length, zapis: JSON.parse(magazyn.getItem('cai_history_v2')).length,
      pow: [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent).join(' | ') };
  });
  wynik('R4 kod-10: pelny magazyn - najstarsze wpisy usuniete i komunikat', pelny.po === 3 && pelny.zapis === 3 && /historii/.test(pelny.pow), JSON.stringify(pelny));

  // ── kod-14: wklejanie w Edytuj bez obcych stylow; zapis bez stylow ──
  await s.evaluate(() => { switchTab('generator', document.querySelector('.tab[onclick*="generator"]')); otworzWGeneratorze(history[0].id); });
  await s.waitForTimeout(300);
  await s.evaluate(() => { if (!editMode) toggleEdit(); });
  const wklej = await s.evaluate(() => {
    const art = document.getElementById('article');
    const p = art.querySelector('p');
    const r = document.createRange(); r.selectNodeContents(p); r.collapse(false);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    const dt = new DataTransfer();
    dt.setData('text/html', '<span style="color:rgb(255,255,255);background-color:rgb(32,33,36);font-family:Comic Sans MS;font-size:28px">WKLEJONE-Z-PRZEGLADARKI</span><font color="red">CZERWONE</font><img src="https://obcy.example/x.png">');
    dt.setData('text/plain', 'WKLEJONE-Z-PRZEGLADARKI CZERWONE');
    p.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    const wynikWklejenia = { jest: art.textContent.indexOf('WKLEJONE-Z-PRZEGLADARKI') !== -1, styl: art.querySelectorAll('[style]').length, font: art.querySelectorAll('font, img').length };
    const sp = document.createElement('span'); sp.setAttribute('style', 'font-size: 17px; color: rgb(27, 26, 23)'); sp.textContent = 'STYL-PRZEGLADARKI';
    p.appendChild(sp);
    wynikWklejenia.zapisStyl = /style=/.test(htmlDoZapisu(art));
    return wynikWklejenia;
  });
  wynik('R4 kod-14: wklejony HTML bez stylow, font i obrazkow z obcych stron', wklej.jest && !wklej.styl && !wklej.font, JSON.stringify(wklej));
  wynik('R4 kod-14: zapis do historii i eksportu bez atrybutow style', !wklej.zapisStyl, JSON.stringify(wklej));
  await s.evaluate(() => { if (editMode) toggleEdit(); });

  // ── kod-13: szablony ustawiaja typ, ton i dlugosc (takze wlasna) ──
  const szab = await s.evaluate(() => {
    const st = () => ({ typ: document.getElementById('ctype').value, ton: document.getElementById('tone').value, dl: document.getElementById('length').value, wl: document.getElementById('length-custom').value });
    applyTemplate(3); const landing = st();
    applyLang('en'); applyTemplate(2); const faqEn = st(); applyLang('pl');
    templates.push({ name: 'Stary EN', desc: '', topic: 'T', type: 'FAQ page', length: '~1200 words', tone: 'Expert' });
    applyTemplate(templates.length - 1); const stary = st();
    templates.pop();
    return { landing, faqEn, stary };
  });
  wynik('R4 kod-13: szablon Landing page ustawia typ i ton (PL)', szab.landing.typ === 'Landing page copy' && szab.landing.ton === 'Ekspercki', JSON.stringify(szab.landing));
  wynik('R4 kod-13: szablon FAQ w EN ustawia typ i ton', szab.faqEn.typ === 'FAQ page' && szab.faqEn.ton === 'Przyjazny', JSON.stringify(szab.faqEn));
  wynik('R4 kod-13: wlasny szablon zapisany w EN ustawia ton i dlugosc wlasna w PL',
    szab.stary.typ === 'FAQ page' && szab.stary.ton === 'Ekspercki' && szab.stary.dl === 'custom' && szab.stary.wl === '1200', JSON.stringify(szab.stary));

  // ── UX4-10: Popraw bierze temat z okna (albo domyslny), nie stary temat briefu ──
  await s.evaluate(() => {
    document.getElementById('topic').value = 'STARY TEMAT BRIEFU';
    openImproveModal();
    document.getElementById('improve-input').value = 'Tekst ze strony firmy do poprawy. '.repeat(20);
    document.getElementById('improve-topic').value = 'Temat z okna Popraw';
  });
  z.wyczysc();
  await s.evaluate(() => { runImprove(); });
  await krok('R4 Popraw', czekajNaKoniec(s));
  const pop = z.ostatnie(/expert content strategist|SEO and content writer/);
  const popBrief = await s.evaluate(() => document.getElementById('topic').value);
  wynik('R4 UX4-10: Popraw pisze pod temat z okna, brief zostaje', /Temat z okna Popraw/.test(pop) && !/STARY TEMAT BRIEFU/.test(pop) && popBrief === 'STARY TEMAT BRIEFU',
    popBrief + ' | ' + ((pop.match(/about: [^\\]{0,60}/) || [])[0] || ''));

  wynik('R4 historia i kontekst: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r4-historia');
  await k.close();

  // ── UX4-06: interfejs EN przy pierwszym uruchomieniu - jezyk tekstu English ──
  const e = await nowaStrona(b, 'en', {});
  const jezykEn = await e.s.evaluate(() => document.getElementById('lang').value);
  const wybor = await e.s.evaluate(() => {
    const l = document.getElementById('lang'); l.value = 'Deutsch'; l.dispatchEvent(new Event('change'));
    applyLang('pl'); applyLang('en');
    return l.value;
  });
  wynik('R4 UX4-06: interfejs EN - jezyk tekstu English, wybor autora zostaje', jezykEn === 'English' && wybor === 'Deutsch', jezykEn + ' / ' + wybor);
  wynik('R4 UX4-06: bez bledow JavaScript', !e.bledyJs.length, e.bledyJs.join(' | '));
  await e.k.close();
}

// ── R9-F (runda 9, wykonawca F): poprawki z audytu kodu KOD8 ──────────────────────────────
// Wariant keys z pliku: okno tekstu (KOD8-03).
async function scenariuszR9FKeys(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  // KOD8-03: fokus po otwarciu okna tekstu nie przeskakuje do nazwy, gdy autor pisze juz tresc
  // (drugi, opozniony o 80 ms focus() przenosil reszte tekstu do pola nazwy).
  // Autor przechodzi do Tresci 30 ms po otwarciu okna i pisze (20 ms na znak, przez znacznik 80 ms).
  await s.evaluate(() => new Promise((ok) => { openTextModal(); setTimeout(() => { document.getElementById('m-content').focus(); ok(); }, 30); }));
  await s.keyboard.type('Tresc wpisana od razu', { delay: 20 });
  await s.waitForTimeout(200);
  const fokus = await s.evaluate(() => ({ akt: (document.activeElement || {}).id || '', nazwa: document.getElementById('m-name').value, tresc: document.getElementById('m-content').value }));
  wynik('R9-F KOD8-03: okno tekstu - wpisywana tresc zostaje w polu Tresc (fokus nie przeskakuje)',
    fokus.akt === 'm-content' && fokus.nazwa === '' && fokus.tresc === 'Tresc wpisana od razu', JSON.stringify(fokus));
  // Dodaj z pusta trescia: komunikat przy polu i fokus na nim (wczesniej okno stalo bez slowa).
  await s.evaluate(() => { document.getElementById('m-name').value = 'Tylko nazwa'; document.getElementById('m-content').value = ''; saveText(); });
  const pusta = await s.evaluate(() => { const m = document.getElementById('m-blad'); return { otwarte: document.getElementById('text-modal').classList.contains('open'),
    komunikat: m ? m.textContent : '', wzor: typeof _t === 'function' ? _t('text-brak-tresci') : '', rola: m ? m.getAttribute('role') : '', akt: (document.activeElement || {}).id || '',
    niepoprawne: document.getElementById('m-content').getAttribute('aria-invalid') }; });
  wynik('R9-F KOD8-03: Dodaj bez tresci - komunikat przy polu Tresc i fokus na nim',
    pusta.otwarte && !!pusta.komunikat && pusta.komunikat === pusta.wzor && pusta.rola === 'alert' && pusta.akt === 'm-content' && pusta.niepoprawne === 'true', JSON.stringify(pusta));
  await s.evaluate(() => { document.getElementById('m-content').value = 'Montaz kosztuje od 18 do 35 tys. zl.'; saveText(); });
  const zapis = await s.evaluate(() => ({ otwarte: document.getElementById('text-modal').classList.contains('open'), komunikat: !!document.getElementById('m-blad'), doc: docs.some((d) => d.name === 'Tylko nazwa') }));
  wynik('R9-F KOD8-03: po uzupelnieniu tresci dokument zapisany, okno zamkniete, komunikat znika', !zapis.otwarte && !zapis.komunikat && zapis.doc, JSON.stringify(zapis));
  wynik('R9-F keys: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-keys');
  await k.close();
}

// KOD8-14: telefon, Historia -> Pisz. Animacja wejscia pol wymuszala pelny uklad strony osobno dla panelu
// i kazdego pola (11 przeliczen w jednym zadaniu, ok. 1 s zamrozenia na CPU x4). Miara: przeliczenia ukladu
// (CDP Performance.LayoutCount) ponad liczbe klatek w oknie pomiaru. Zwykly uklad raz na klatke zalezy od
// wersji przegladarki (Chromium 141: 2 na 5 klatek, Chrome Headless Shell 153 w CI: 6-7), wymuszone nie.
async function scenariuszR9FTelefonPisz(b) {
  const k = await b.newContext({ serviceWorkers: 'block', viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  await k.addInitScript(() => { try { localStorage.setItem('cai_key_anthropic', 'sk-ant-atrapa'); localStorage.setItem('cai_lang', 'pl'); localStorage.setItem('cai_start_v1', '1'); sessionStorage.setItem('cin_splash', '1'); } catch (e) { /* bez magazynu */ } });
  const s = await k.newPage();
  const bledyJs = [];
  s.on('pageerror', (e) => bledyJs.push(e.message.slice(0, 160)));
  await s.goto(PLIK, { waitUntil: 'load' });
  await s.waitForTimeout(1200);
  const cdp = await k.newCDPSession(s);
  await cdp.send('Performance.enable');
  const uklady = async () => ((await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount') || {}).value || 0;
  const pomiary = [];
  for (let i = 0; i < 2; i++) {
    await s.evaluate(() => switchMobileTab('history'));
    await s.waitForTimeout(700);
    const przed = await uklady();
    const klatki = await s.evaluate(() => new Promise((ok) => {
      let n = 0, liczy = true;
      const licz = () => { if (!liczy) return; n++; requestAnimationFrame(licz); };
      requestAnimationFrame(licz);
      switchMobileTab('generator');
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => { liczy = false; ok(n); }, 50)));
    }));
    pomiary.push({ uklady: (await uklady()) - przed, klatki });
  }
  console.log('  KOD8-14 pomiar (przeliczenia ukladu i klatki w oknie): ' + JSON.stringify(pomiary));
  const pola = await s.evaluate(() => ({ n: document.querySelectorAll('#tab-generator .field').length,
    animacje: [...document.querySelectorAll('#tab-generator .field')].filter((f) => f.getAnimations().length > 0).length }));
  // Start na telefonie: odswiezInspektor czytal window.innerWidth (wymuszony uklad calej strony), choc na telefonie wynik jest bez znaczenia.
  const odczyty = await s.evaluate(() => {
    let n = 0;
    const d = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, get() { n++; return d.get.call(window); } });
    try { odswiezInspektor(); } finally { Object.defineProperty(window, 'innerWidth', d); }
    return n;
  });
  wynik('R9-F KOD8-14: telefon - odswiezInspektor bez odczytu innerWidth (bez wymuszonego ukladu przy starcie)', odczyty === 0, 'odczytow: ' + odczyty);
  wynik('R9-F KOD8-14: telefon Historia -> Pisz bez przeliczania ukladu dla kazdego pola (najwyzej 4 uklady ponad klatki)',
    pomiary.every((p) => p.uklady - p.klatki <= 4), JSON.stringify({ pomiary, pola }));
  wynik('R9-F KOD8-14: pola Pisz nadal wjezdzaja animacja', pola.n >= 5 && pola.animacje >= pola.n - 1, JSON.stringify(pola));
  wynik('R9-F KOD8-14: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-telefon-pisz');
  await k.close();
}

// KOD8-25: temat bez limitu dlugosci (wklejony akapit) rozsadzal wpis Historii na telefonie; temat z samych
// spacji: "Wygeneruj" nic nie mowil.
async function scenariuszR9FTemat(b) {
  const k = await b.newContext({ serviceWorkers: 'block', viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  await k.addInitScript(() => { try { localStorage.setItem('cai_key_anthropic', 'sk-ant-atrapa'); localStorage.setItem('cai_lang', 'pl'); localStorage.setItem('cai_start_v1', '1'); sessionStorage.setItem('cin_splash', '1'); } catch (e) { /* bez magazynu */ } });
  await k.route(/api\.anthropic\.com|api\.openai\.com|api\.elevenlabs\.io/, atrapa.obsluzRoute);
  const s = await k.newPage();
  const bledyJs = [];
  s.on('pageerror', (e) => bledyJs.push(e.message.slice(0, 160)));
  await s.goto(PLIK, { waitUntil: 'load' });
  await s.waitForTimeout(700);
  await s.focus('#topic');
  await s.keyboard.insertText('Pompy ciepla w domu jednorodzinnym, '.repeat(12));
  const dlugi = await s.evaluate(() => ({ dl: document.getElementById('topic').value.length, podp: ((document.getElementById('topic-podpowiedz') || {}).textContent || '') }));
  wynik('R9-F KOD8-25: temat najwyzej 300 znakow, z podpowiedzia o Dodatkowych wytycznych', dlugi.dl === 300 && /Dodatkowe wytyczne/.test(dlugi.podp), JSON.stringify(dlugi));
  await s.evaluate(() => { document.getElementById('topic').value = '    '; generate(true); });
  await s.waitForTimeout(300);
  const pusty = await s.evaluate(() => ({ podp: ((document.getElementById('topic-podpowiedz') || {}).textContent || ''), spinner: getComputedStyle(document.getElementById('spinner')).display,
    niepoprawne: document.getElementById('topic').getAttribute('aria-invalid') }));
  wynik('R9-F KOD8-25: pusty temat - komunikat przy polu, bez generowania', pusty.podp === 'Wpisz temat artykułu.' && pusty.spinner === 'none' && pusty.niepoprawne === 'true', JSON.stringify(pusty));
  // Wpis Historii z tematem-akapitem (np. sprzed limitu albo z kolejki): najwyzej dwie linie na liscie.
  await s.evaluate(() => {
    history.unshift({ id: 'hdlugi', ts: Date.now(), topic: 'Bardzo dlugi temat wklejony jako akapit. '.repeat(70), type: 'Artykuł blogowy', words: 800, time: '10:00', html: '<h1>T</h1><p>x</p>' });
    renderHistory(); switchMobileTab('history');
  });
  await s.waitForTimeout(400);
  const wpis = await s.evaluate(() => { const e = document.querySelector('#h-list-inner .h-item[data-id="hdlugi"] .h-item-topic'); return e ? Math.round(e.getBoundingClientRect().height) : -1; });
  wynik('R9-F KOD8-25: wpis Historii z bardzo dlugim tematem ma najwyzej dwie linie tematu', wpis > 0 && wpis <= 48, 'wysokosc tematu: ' + wpis);
  wynik('R9-F KOD8-25: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-temat');
  await k.close();
}

// KOD8-31: szacowany koszt na wlasnych kluczach. Nazwa modelu z data wersji (API zwraca ja dla aliasow) spadala
// na stawke modelu pomocniczego, nie liczyly sie wyszukiwania w sieci ani transkrypcja, a etykieta nie mowila,
// ze to szacunek.
async function scenariuszR9FKoszt(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const ceny = await s.evaluate(() => ({
    wersja: kosztOdpowiedzi({ model: 'claude-opus-5-20261001', usage: { input_tokens: 1000000, output_tokens: 0 } }),
    alias: kosztOdpowiedzi({ model: 'claude-opus-5', usage: { input_tokens: 1000000, output_tokens: 0 } }),
    siec: kosztOdpowiedzi({ model: 'claude-sonnet-5', usage: { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 5 } } }),
    etykieta: _t('hist-cost-wlasne'),
  }));
  wynik('R9-F KOD8-31: cennik po nazwie modelu z data wersji (jak alias), nie stawka modelu pomocniczego', ceny.wersja === ceny.alias && ceny.alias > 0, JSON.stringify(ceny));
  wynik('R9-F KOD8-31: wyszukiwania w sieci wliczone do kosztu (5 wyszukan = 0,05 USD)', Math.abs(ceny.siec - 0.05) < 1e-9, JSON.stringify(ceny));
  wynik('R9-F KOD8-31: etykieta mowi, ze koszt na wlasnych kluczach to szacunek (porzadki tekstow: skrot "szac." w naglowku kolumny)', /\b[Ss]zac(\.|unkowy)/.test(ceny.etykieta), ceny.etykieta);
  // Transkrypcja nagrania (2 s WAV) dolicza koszt OpenAI.
  const transkrypcja = await s.evaluate(async () => {
    const przed = (kosztyApi.wszystkie || {}).openai || 0;
    const hz = 8000, n = hz * 2, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const zapisz = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    zapisz(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); zapisz(8, 'WAVE'); zapisz(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); zapisz(36, 'data'); v.setUint32(40, n * 2, true);
    const tekst = await transcribeMedia(new File([b], 'nagranie.wav', { type: 'audio/wav' }));
    await new Promise((r) => setTimeout(r, 800));
    return { tekst: String(tekst).slice(0, 30), koszt: ((kosztyApi.wszystkie || {}).openai || 0) - przed };
  });
  wynik('R9-F KOD8-31: transkrypcja dolicza koszt (z dlugosci nagrania)', transkrypcja.tekst.length > 0 && transkrypcja.koszt > 0, JSON.stringify(transkrypcja));
  wynik('R9-F KOD8-31: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-koszt');
  await k.close();
}

// KOD8-22: Widocznosc marki w AI. Zly klucz albo przeciazenie przy wszystkich zapytaniach to blad z powodem
// (bez "0, obecnosc w 0/2" i bez zapisu do historii pomiarow); czesc nieudanych nie zaniza wyniku.
async function scenariuszR9FWidocznosc(b) {
  const st = {};
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', st);
  // Czesciowy blad: zapytanie z "awaria" dostaje 529, pozostale ida do atrapy.
  await k.route(/api\.anthropic\.com/, (route) => {
    const z = route.request();
    if (z.method() === 'POST' && /awaria/.test(z.postData() || '') && /simulate an AI assistant/.test(z.postData() || '')) {
      return route.fulfill({ status: 529, contentType: 'application/json', headers: atrapa.CORS, body: JSON.stringify(BLEDY[529][1]) });
    }
    return route.fallback();
  });
  const pomiar = async (zapytania) => {
    await s.evaluate((z) => { openVisModal(); document.getElementById('vis-brand').value = 'Termoplus'; document.getElementById('vis-comp').value = 'Viessmann, Daikin';
      document.getElementById('vis-prompts').value = z; document.getElementById('vis-iter').value = '1'; window.__w = runVisibility(); }, zapytania);
    await s.waitForFunction(() => !document.getElementById('vis-run-btn').disabled, null, { timeout: 60000 }).catch(() => {});
    return s.evaluate(() => {
      const w = document.getElementById('vis-results');
      const kb = w.querySelector('.komunikat-bledu');
      return { tekst: (w.innerText || '').replace(/\s+/g, ' ').slice(0, 260), blad: kb ? kb.innerText.replace(/\s+/g, ' ').slice(0, 200) : '',
        ponow: !!(kb && kb.querySelector('.ponow-generowanie')), klucze: !!(kb && kb.querySelector('[onclick="otworzUstawieniaKlucza()"]')),
        pomiarow: JSON.parse(magazyn.getItem('cai-vis-runs') || '[]').length };
    });
  };
  for (const [blad, klucz, ponow, klucze] of [['401', 'err-klucz', false, true], ['529', 'err-overloaded', true, false]]) {
    st.blad = blad; st.gdzie = 'anthropic';
    const w = await pomiar('najlepsza pompa ciepla krakow\nmontaz pompy ciepla opinie');
    const wzor = await s.evaluate((kl) => _t(kl), klucz);
    wynik('R9-F KOD8-22: Widocznosc - wszystkie zapytania z bledem ' + blad + ': komunikat z powodem zamiast wyniku 0',
      w.blad.indexOf(wzor) !== -1 && !/obecność w 0\/2|Marka w 0 z 2 odpowiedzi/.test(w.tekst) && w.ponow === ponow && w.klucze === klucze, JSON.stringify(w));
    wynik('R9-F KOD8-22: Widocznosc - pomiar z samych bledow (' + blad + ') nie trafia do historii pomiarow', w.pomiarow === 0, JSON.stringify(w));
    await s.evaluate(() => closeVisModal());
  }
  st.blad = null;
  const czesc = await pomiar('najlepsza pompa ciepla krakow\nawaria zapytania o montaz');
  const notka = await s.evaluate(() => _t('vis-czesc-bledow').split('{')[0]);
  wynik('R9-F KOD8-22: Widocznosc - czesc zapytan z bledem: wynik z udanych (obecnosc w N/1) i informacja, ile sie nie udalo',
    // Porzadki tekstow (2026-11-07): zdanie z klucza vis-podsumowanie ("Marka w 1 z 1 odpowiedzi", wczesniej "obecnosc w 1/1").
    /Marka w [01] z 1 odpowiedzi/.test(czesc.tekst) && !!notka && czesc.tekst.indexOf(notka) !== -1 && czesc.pomiarow === 1, JSON.stringify(czesc));
  wynik('R9-F KOD8-22: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-widocznosc');
  await k.close();
}

// Wariant proxy: jeden serwer z atrapa na wszystkie scenariusze R9-F (uruchamiany przy pierwszym uzyciu).
let SERWER = null;
async function serwer() { if (!SERWER) SERWER = await serwerProxy(); return SERWER; }
const pakietUzycie = (s) => s.evaluate(async () => (await (await fetch('/api/pakiet')).json()).uzycie || {});

// KOD8-07: wdrozenie (restart uslugi) w trakcie generowania - brama oddaje 502 bez tresci, a serwer po
// chwili dziala. Aplikacja traktuje to jak zerwane polaczenie i odbiera wynik tego samego zadania.
async function scenariuszR9FBrama(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  // Konto standard: licznik artykulow pokazuje, czy artykul policzono raz (premium nie ma licznikow).
  const s = await zalogujProxy(k, srv.port, 'standard');
  const przed = { hist: await s.evaluate(() => history.length), art: ((await pakietUzycie(s)).artykul || {}).zuzyte };
  const zadania = [];
  let bramaRaz = true;
  await s.route(/\/api$/, async (route) => {
    const z = route.request();
    const artykul = z.method() === 'POST' && z.headers()['x-cai-czynnosc'] === 'artykul';
    if (artykul) zadania.push(z.headers()['x-zadanie'] || '');
    if (artykul && bramaRaz) {
      bramaRaz = false;
      // Zapytanie dochodzi do serwera (zadanie biegnie dalej), a przegladarka dostaje 502 bramy bez tresci.
      route.fetch().catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
      return route.fulfill({ status: 502, body: '' });
    }
    return route.continue();
  });
  await generuj(s, 'Artykul w oknie restartu [atrapa:opoznienie=2500@artykul]', false);
  await krok('R9-F KOD8-07 generowanie po 502 bramy', czekajNaKoniec(s, 60000));
  await s.unroute(/\/api$/);
  const po = await s.evaluate(() => ({ hist: history.length, odz: document.getElementById('out-badge').className,
    blad: ((document.querySelector('#article .komunikat-bledu') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 140) }));
  po.art = ((await pakietUzycie(s)).artykul || {}).zuzyte;
  wynik('R9-F KOD8-07: 502 bramy w trakcie generowania - artykul odebrany z zadania na serwerze (Historia +1)',
    po.hist === przed.hist + 1 && /ready/.test(po.odz) && !po.blad, JSON.stringify({ przed, po }));
  wynik('R9-F KOD8-07: ponowienie z tym samym X-Zadanie, artykul policzony raz',
    zadania.length >= 2 && !!zadania[0] && zadania.every((x) => x === zadania[0]) && po.art === przed.art + 1, JSON.stringify({ zadania, przed: przed.art, po: po.art }));
  wynik('R9-F KOD8-07: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-brama');
  await k.close();
}

// KOD8-09: dwie karty tego samego konta (wspolny localStorage). Artykul z jednej karty nie moze zniknac
// z Historii, gdy druga zapisze swoja liste; usuniety wpis nie wraca.
async function scenariuszR9FDwieKarty(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const a = await zalogujProxy(k, srv.port, 'standard');
  const bKarta = await k.newPage();
  await bKarta.goto('http://127.0.0.1:' + srv.port + '/', { waitUntil: 'load' });
  await bKarta.waitForFunction(() => typeof generate === 'function' && document.readyState === 'complete', null, { timeout: 15000 });
  await bKarta.evaluate(() => { if (typeof startPomin === 'function') startPomin(); });
  await generuj(a, 'Artykul z karty A', false);
  await krok('R9-F KOD8-09 artykul w karcie A', czekajNaKoniec(a));
  await generuj(bKarta, 'Artykul z karty B', false);
  await krok('R9-F KOD8-09 artykul w karcie B', czekajNaKoniec(bKarta));
  await a.waitForTimeout(500);
  const tematy = (s) => s.evaluate(() => history.map((h) => h.topic).sort().join(' | '));
  const zapisane = (s) => s.evaluate(() => JSON.parse(magazyn.getItem('cai_history_v2') || '[]').map((h) => h.topic).sort().join(' | '));
  const oba = 'Artykul z karty A | Artykul z karty B';
  const st1 = { a: await tematy(a), b: await tematy(bKarta), magazyn: await zapisane(a) };
  wynik('R9-F KOD8-09: dwie karty - oba artykuly w Historii obu kart i w magazynie', st1.a === oba && st1.b === oba && st1.magazyn === oba, JSON.stringify(st1));
  await a.reload({ waitUntil: 'load' });
  await a.waitForFunction(() => typeof generate === 'function' && document.readyState === 'complete', null, { timeout: 15000 });
  const poOdswiezeniu = await tematy(a);
  wynik('R9-F KOD8-09: po odswiezeniu karty A oba artykuly zostaja', poOdswiezeniu === oba, poOdswiezeniu);
  // Usuniecie w karcie B: wpis znika tez w A i nie wraca, gdy A zapisze swoja (starsza) liste.
  await bKarta.evaluate(() => { const h = history.find((x) => x.topic === 'Artykul z karty A'); if (h) usunWpisHistorii(h.id); });
  await a.waitForTimeout(400);
  const poUsunieciuA = await tematy(a);
  await a.evaluate(() => saveState());
  const poZapisieA = { a: await tematy(a), b: await tematy(bKarta), magazyn: await zapisane(a) };
  wynik('R9-F KOD8-09: wpis usuniety w jednej karcie znika w drugiej i nie wraca po jej zapisie',
    poUsunieciuA === 'Artykul z karty B' && poZapisieA.a === 'Artykul z karty B' && poZapisieA.magazyn === 'Artykul z karty B', JSON.stringify({ poUsunieciuA, poZapisieA }));
  wynik('R9-F KOD8-09: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(a, 'r9f-dwie-karty');
  await k.close();
}

// KOD8-13: artykul z wyszukiwaniem, ktory API konczy pierwsza ture "pause_turn". Druga tura to ten sam
// artykul: konto darmowe (3 artykuly) ma po nim zuzyte 1, nie 2.
async function scenariuszR9FPauseTurn(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'darmowy');
  const przed = ((await pakietUzycie(s)).artykul || {}).zuzyte || 0;
  const deklaracje = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api$/.test(z.url())) deklaracje.push(z.headers()['x-cai-czynnosc'] || '-'); });
  await generuj(s, 'Rowery elektryczne do miasta [atrapa:pause@artykul]', false);
  await krok('R9-F KOD8-13 artykul z pause_turn', czekajNaKoniec(s));
  const st = await s.evaluate(() => ({ odz: document.getElementById('out-badge').className, h2: document.querySelectorAll('#article h2').length }));
  const po = ((await pakietUzycie(s)).artykul || {}).zuzyte || 0;
  const artykul = deklaracje.filter((x) => x === 'artykul').length;
  wynik('R9-F KOD8-13: artykul z tura pause_turn gotowy', /ready/.test(st.odz) && st.h2 >= 2, JSON.stringify(st));
  wynik('R9-F KOD8-13: kontynuacja pause_turn nie deklaruje drugiego artykulu, pakiet -1 (nie -2)',
    artykul === 1 && deklaracje.indexOf('artykul-ciag') !== -1 && po - przed === 1, JSON.stringify({ deklaracje, przed, po }));
  wynik('R9-F KOD8-13: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-pause-turn');
  await k.close();
}

// KOD8-30: telefon ubija karte (albo strona sie przeladowuje) w trakcie generowania. Serwer konczy
// zadanie i liczy artykul; po powrocie aplikacja odbiera ten sam artykul (Historia +1, licznik +1, nie +2).
// Zapis sprzed 15 minut albo zadanie, ktorego serwer juz nie ma: komunikat, bez nowego platnego artykulu.
async function scenariuszR9FPrzeladowanie(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b, { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  const s = await zalogujProxy(k, srv.port, 'standard');
  const przed = { hist: await s.evaluate(() => history.length), art: ((await pakietUzycie(s)).artykul || {}).zuzyte || 0 };
  await s.evaluate(() => { document.getElementById('topic').value = 'Artykul ubity w tle [atrapa:opoznienie=4000@artykul]'; document.getElementById('use-web').checked = true; generate(true); });
  await s.waitForTimeout(1500);
  // R9-D (KOD8-30, trasa C): po przeladowaniu stan zadania z GET /api/zadanie, bez sondy POST /api z pustym cialem.
  const odbior = { stan: 0, sonda: 0 };
  s.on('request', (z) => { if (z.method() === 'GET' && /\/api\/zadanie\?id=/.test(z.url())) odbior.stan++; if (z.method() === 'POST' && /\/api$/.test(z.url()) && z.postData() === '{}') odbior.sonda++; });
  await s.reload({ waitUntil: 'load' });
  await krok('R9-F KOD8-30 artykul odebrany po przeladowaniu', s.waitForFunction(() => history.some((h) => /Artykul ubity w tle/.test(h.topic)) && /ready/.test(document.getElementById('out-badge').className), null, { timeout: 40000 }));
  const po = await s.evaluate(() => ({ hist: history.length, temat: (history[0] || {}).topic || '', odz: document.getElementById('out-badge').className,
    h2: document.querySelectorAll('#article h2').length, zapis: (() => { try { return sessionStorage.getItem('cai_artykul_w_toku'); } catch (e) { return 'blad'; } })(),
    pow: [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent.slice(0, 120)) }));
  po.art = ((await pakietUzycie(s)).artykul || {}).zuzyte || 0;
  wynik('R9-F KOD8-30: przeladowanie w trakcie generowania - artykul odebrany z zadania (Historia +1, na ekranie)',
    po.hist === przed.hist + 1 && /Artykul ubity w tle/.test(po.temat) && /ready/.test(po.odz) && po.h2 >= 2, JSON.stringify({ przed, po }));
  wynik('R9-F KOD8-30: artykul policzony raz (bez drugiego generowania), zapis w karcie usuniety', po.art === przed.art + 1 && po.zapis === null, JSON.stringify({ przed: przed.art, po: po.art, zapis: po.zapis }));
  wynik('R9-D KOD8-30: odbior pyta o stan zadania GET /api/zadanie (trasa C), bez sondy POST /api z pustym cialem', odbior.stan >= 1 && odbior.sonda === 0, JSON.stringify(odbior));
  // Zadanie, ktorego serwer nie ma (np. restart uslugi): komunikat i bez nowego artykulu.
  await s.evaluate(() => { try { sessionStorage.setItem('cai_artykul_w_toku', JSON.stringify({ id: 'brakzadania' + Date.now(), konto: magazyn.konto, start: Date.now(), temat: 'Zgubione zadanie', frazy: [], formularz: {} })); } catch (e) { /* bez magazynu */ } });
  await s.reload({ waitUntil: 'load' });
  await krok('R9-F KOD8-30 komunikat o zgubionym zadaniu', s.waitForFunction(() => [...document.querySelectorAll('.powiadomienie')].some((p) => p.textContent.indexOf(_t('odzysk-blad')) !== -1), null, { timeout: 20000 }));
  const zgubione = await s.evaluate(() => ({ hist: history.length, temat: (history[0] || {}).topic || '', spinner: getComputedStyle(document.getElementById('spinner')).display,
    przycisk: document.getElementById('gen-btn').disabled, zapis: (() => { try { return sessionStorage.getItem('cai_artykul_w_toku'); } catch (e) { return 'blad'; } })() }));
  zgubione.art = ((await pakietUzycie(s)).artykul || {}).zuzyte || 0;
  wynik('R9-F KOD8-30: zadania nie ma na serwerze - komunikat, bez nowego artykulu i bez wpisu',
    zgubione.hist === po.hist && !/Zgubione/.test(zgubione.temat) && zgubione.spinner === 'none' && !zgubione.przycisk && zgubione.zapis === null && zgubione.art === po.art, JSON.stringify(zgubione));
  wynik('R9-F KOD8-30: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-przeladowanie');
  await k.close();
}

// KOD8-17: Fakty dla artykulu napisanego z Bazy na serwerze, zaraz po generowaniu i po odswiezeniu strony
// (artykul wraca z Historii): kontrola zestawia tekst z fragmentami Bazy, nie "Brak zrodel do porownania".
async function scenariuszR9FFakty(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Oferta Termoplus',
      tresc: 'Termoplus montuje pompy ciepla Vitocal w 48 godzin. Gwarancja 7 lat. Pompy ciepla w Krakowie od 28 000 zl.' }) });
    await odswiezListeBazy();
  });
  const zrodlaFaktow = [];
  s.on('request', (z) => { const d = z.postData() || ''; if (z.method() === 'POST' && /\/api$/.test(z.url()) && /fact checker/.test(d)) zrodlaFaktow.push(/Vitocal/.test(d)); });
  await s.evaluate(() => { document.getElementById('topic').value = 'Pompy ciepla w Krakowie'; document.getElementById('use-web').checked = false; generate(true); });
  await krok('R9-F KOD8-17 artykul z Bazy', czekajNaKoniec(s));
  const fakty = async () => {
    await s.evaluate(() => { const p = document.getElementById('fakty-panel'); if (p.style.display === 'block') p.style.display = 'none'; przelaczPanelFaktow(); });
    await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none', null, { timeout: 30000 }).catch(() => {});
    return s.evaluate(() => ({ stan: faktyStan, tekst: (document.getElementById('fakty-wynik').innerText || '').replace(/\s+/g, ' ').slice(0, 120) }));
  };
  const przed = await fakty();
  await s.reload({ waitUntil: 'load' });
  await s.waitForFunction(() => typeof generate === 'function' && document.readyState === 'complete' && document.getElementById('article').style.display === 'block', null, { timeout: 15000 });
  await s.waitForTimeout(500);
  const po = await fakty();
  wynik('R9-F KOD8-17: Fakty zaraz po generowaniu zestawiaja tekst z Baza na serwerze', przed.stan === 'gotowe' && zrodlaFaktow[0] === true, JSON.stringify({ przed, zrodlaFaktow }));
  wynik('R9-F KOD8-17: po odswiezeniu (artykul z Historii) Fakty dalej widza Baze na serwerze, bez "Brak zrodel"',
    po.stan === 'gotowe' && zrodlaFaktow.length === 2 && zrodlaFaktow[1] === true, JSON.stringify({ po, zrodlaFaktow }));
  await s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-17: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-fakty');
  await k.close();
}

// KOD8-16: transkrypcja. Plik ponad limit dostawcy (25 MB) - jasny komunikat przed wyslaniem (bez wysylania
// 26 MB i bez "bledu serwera 500 ... bez analizy SERP"); zerwane polaczenie w trakcie - wynik odebrany
// z zadania na serwerze (transkrypcja policzona raz), a nie blad przy oplaconej pracy.
async function scenariuszR9FTranskrypcja(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'standard');
  const wyslane = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api\/transcribe$/.test(z.url())) wyslane.push(z.headers()['x-zadanie'] || '-'); });
  const ustawPlik = (mb, nazwa) => s.evaluate(({ mb, nazwa }) => {
    const bajty = new Uint8Array(Math.round(mb * 1024 * 1024)); bajty[0] = 0x49; bajty[1] = 0x44; bajty[2] = 0x33;
    const dt = new DataTransfer(); dt.items.add(new File([bajty], nazwa, { type: 'audio/mpeg' }));
    const fi = document.getElementById('au-file'); fi.files = dt.files; if (typeof audioFileLabel === 'function') audioFileLabel();
  }, { mb, nazwa });
  const uruchom = async () => {
    await s.evaluate(() => { document.querySelectorAll('.powiadomienie').forEach((x) => x.remove()); document.getElementById('au-script').innerText = '';
      document.getElementById('au-result-wrap').style.display = 'none'; document.getElementById('au-gen-btn').click(); });
    await s.waitForTimeout(300);
    await s.waitForFunction(() => !document.getElementById('au-gen-btn').disabled, null, { timeout: 60000 }).catch(() => {});
    await s.waitForTimeout(300);
    return s.evaluate(() => ({ wynik: (document.getElementById('au-script').innerText || '').slice(0, 60), widoczny: document.getElementById('au-result-wrap').style.display,
      powiadomienia: [...document.querySelectorAll('.powiadomienie')].map((x) => x.textContent.replace(/\s+/g, ' ').slice(0, 200)) }));
  };
  await s.evaluate(() => { openAudioPanel(); document.getElementById('au-type').value = 'transcription'; audioSetType(); });
  await s.waitForTimeout(300);
  // Plik 26 MB: komunikat o limicie, nic nie idzie do serwera.
  await ustawPlik(26, 'dlugie-nagranie.m4a');
  const duzy = await uruchom();
  const wzorLimitu = await s.evaluate(() => _t('err-transkrypcja-za-duzy').split('{')[0]);
  wynik('R9-F KOD8-16: plik ponad 25 MB - komunikat o limicie przed wyslaniem, bez wysylania pliku',
    wyslane.length === 0 && !!wzorLimitu && duzy.powiadomienia.some((p) => p.indexOf(wzorLimitu) !== -1) && !duzy.powiadomienia.some((p) => /SERP|500/.test(p)), JSON.stringify({ duzy, wyslane }));
  // Zerwane polaczenie: zapytanie dochodzi do serwera, odpowiedz nie wraca; aplikacja odbiera wynik tego samego zadania.
  const przed = ((await pakietUzycie(s)).transkrypcja || {}).zuzyte || 0;
  let zerwij = true;
  await s.route(/\/api\/transcribe$/, async (route) => {
    if (zerwij) { zerwij = false; route.fetch().catch(() => {}); await new Promise((r) => setTimeout(r, 400)); return route.abort('connectionreset'); }
    return route.continue();
  });
  await ustawPlik(0.2, 'nagranie.mp3');
  const zerwane = await uruchom();
  await s.unroute(/\/api\/transcribe$/);
  const po = ((await pakietUzycie(s)).transkrypcja || {}).zuzyte || 0;
  wynik('R9-F KOD8-16: zerwane polaczenie w trakcie transkrypcji - wynik odebrany z serwera, policzony raz',
    zerwane.widoczny === 'block' && zerwane.wynik.length > 5 && !zerwane.powiadomienia.length && wyslane.length >= 2 && wyslane.every((x) => x === wyslane[0] && x !== '-') && po === przed + 1,
    JSON.stringify({ zerwane, wyslane, przed, po }));
  wynik('R9-F KOD8-16: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-transkrypcja');
  await k.close();
}

// KOD8-11: dokument dluzszy niz miesci Baza na serwerze (60 fragmentow po 1500 znakow) - pytanie przed
// dodaniem (z liczbami), a po zapisie informacja, ile zapisano; wczesniej "Dodano do bazy" i cisza.
async function scenariuszR9FDuzyDokument(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  const wyslane = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api\/baza$/.test(z.url())) wyslane.push(JSON.parse(z.postData() || '{}').nazwa || ''); });
  const dodaj = (odpowiedz) => s.evaluate(async (odp) => {
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    window.__pytania = []; window.confirm = (m) => { window.__pytania.push(m); return odp; };
    let tresc = '';
    for (let i = 1; tresc.length < 335000; i++) tresc += 'Rozdzial ' + i + '. Pompa ciepla model XYZ' + i + ' ma gwarancje producenta i serwis w calej Polsce. ';
    tresc += 'Gwarancja producenta XYZ123 wynosi 10 lat.';
    const przed = window._bazaSerwerLiczba || 0;
    addDoc('Katalog produktow', tresc, '📄');
    for (let i = 0; i < 40 && (window._bazaSerwerLiczba || 0) === przed && !document.querySelector('.powiadomienie'); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 500));
    return { pytania: window.__pytania, liczba: window._bazaSerwerLiczba || 0, lokalne: docs.length, dlugosc: tresc.length,
      pow: [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent.replace(/\s+/g, ' ').slice(0, 260)) };
  }, odpowiedz);
  const nie = await dodaj(false);
  wynik('R9-F KOD8-11: dokument ponad limit Bazy - pytanie przed dodaniem z liczbami; "Anuluj" nic nie dodaje',
    nie.pytania.length === 1 && /90[\s .,]?000/.test(nie.pytania[0]) && nie.liczba === 0 && nie.lokalne === 0 && !wyslane.length, JSON.stringify(nie).slice(0, 400));
  const tak = await dodaj(true);
  const wzor = await s.evaluate(() => _t('kb-uciety').split('{')[0]);
  wynik('R9-F KOD8-11: po zgodzie dokument w Bazie i informacja, ile znakow zapisano (zamiast samego "Dodano")',
    tak.pytania.length === 1 && tak.liczba === 1 && wyslane.length === 1 && !!wzor && tak.pow.some((p) => p.indexOf(wzor) !== -1 && /90[\s .,]?000/.test(p)), JSON.stringify(tak).slice(0, 500));
  await s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-11: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-duzy-dokument');
  await k.close();
}

// KOD8-29: integracja CMS. Login Drupala z polska litera (btoa przyjmuje tylko Latin-1) i adres bez https://
// (zapytanie szlo pod adres wzgledny, na serwer aplikacji). CMS udawany trasa.
async function scenariuszR9FCms(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  const zapytania = [];
  const naglowek = { 'access-control-allow-origin': '*' };
  await k.route(/cms\.przyklad\.pl/, (route) => {
    const z = route.request();
    zapytania.push({ url: z.url(), auth: z.headers().authorization || '' });
    if (/users\/me/.test(z.url())) return route.fulfill({ status: 200, contentType: 'application/json', headers: naglowek, body: JSON.stringify({ id: 1, name: 'Redakcja' }) });
    if (/jsonapi/.test(z.url())) return route.fulfill({ status: 200, contentType: 'application/vnd.api+json', headers: naglowek, body: JSON.stringify({ data: [] }) });
    return route.fulfill({ status: 404, headers: naglowek, body: '' });
  });
  const testuj = async (cms, url, user, pass) => {
    await s.evaluate(({ cms, url, user, pass }) => {
      openWpModal(); switchCmsTab(cms);
      document.getElementById(cms + '-url').value = url; document.getElementById(cms + '-user').value = user; document.getElementById(cms + '-pass').value = pass;
      document.getElementById('wp-test-result').innerHTML = '';
      testCmsConnection();
    }, { cms, url, user, pass });
    await s.waitForFunction(() => { const r = document.getElementById('wp-test-result'); return r.textContent && r.textContent !== _t('msg-loading-test'); }, null, { timeout: 10000 }).catch(() => {});
    return s.evaluate(() => (document.getElementById('wp-test-result').innerText || '').replace(/\s+/g, ' ').slice(0, 200));
  };
  const drupal = await testuj('drupal', 'https://cms.przyklad.pl', 'Łukasz', 'hasło');
  const authDrupal = (zapytania.find((z) => /jsonapi/.test(z.url)) || {}).auth || '';
  const oczekiwany = 'Basic ' + Buffer.from('Łukasz:hasło', 'utf8').toString('base64');
  const drupalOk = await s.evaluate(() => _t('drupal-ok'));
  wynik('R9-F KOD8-29: Drupal - login i haslo z polskimi literami w naglowku Basic (UTF-8), test polaczenia OK',
    authDrupal === oczekiwany && drupal.indexOf(drupalOk.replace(/<[^>]+>/g, '').slice(0, 12)) !== -1 && !/btoa|Latin1/.test(drupal), JSON.stringify({ drupal, authDrupal }));
  const wp = await testuj('wp', 'cms.przyklad.pl/wp-admin/', 'redakcja', 'abcd efgh');
  const zapWp = zapytania.find((z) => /users\/me/.test(z.url)) || {};
  wynik('R9-F KOD8-29: WordPress - adres bez https:// i z /wp-admin trafia do https://adres/wp-json',
    zapWp.url === 'https://cms.przyklad.pl/wp-json/wp/v2/users/me' && /Redakcja/.test(wp), JSON.stringify({ wp, url: zapWp.url }));
  const zapis = await s.evaluate(() => { switchCmsTab('wp'); document.getElementById('wp-url').value = ' cms.przyklad.pl//'; saveCmsSettings(); const u = wpSettings.url; magazyn.removeItem('cai-wp'); return u; });
  wynik('R9-F KOD8-29: zapis ustawien dopisuje https:// i obcina ukosniki', zapis === 'https://cms.przyklad.pl', zapis);
  wynik('R9-F KOD8-29: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-cms');
  await k.close();
}

// KOD8-32: pierwszy PDF na telefonie - biblioteka (1,7 MB) laduje sie kilka sekund bez znaku zycia, a drugie
// dotkniecie w tym czasie dawalo dwa pliki. Wolne ladowanie udaje trasa z opoznieniem.
async function scenariuszR9FPdf(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b, { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.route(/\/pwa\/lib\/pdfmake\.min\.js$/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); return route.continue(); });
  let pobran = 0;
  s.on('download', () => { pobran++; });
  await s.evaluate(() => {
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Pompy ciepla w domu</h1><p>Pompa ciepla obniza koszty ogrzewania.</p><h2>Jak dziala</h2><p>Pobiera cieplo z powietrza.</p>';
    art.style.display = 'block';
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    dlPdf();
  });
  await s.waitForTimeout(300);
  const wTrakcie = await s.evaluate(() => [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent.slice(0, 80)));
  await s.evaluate(() => dlPdf());
  // Pierwsze pobranie biblioteki ze swiezego serwera trwa kilka sekund (kompresja przy pierwszym zapytaniu).
  await s.waitForEvent('download', { timeout: 30000 }).catch(() => {});
  await s.waitForTimeout(2000);
  const wzor = await s.evaluate(() => _t('msg-pdf-przygotowuje').slice(0, 15));
  wynik('R9-F KOD8-32: pierwszy PDF - komunikat od razu, w trakcie ladowania biblioteki', wTrakcie.some((p) => p.indexOf(wzor) === 0), JSON.stringify(wTrakcie));
  wynik('R9-F KOD8-32: drugie dotkniecie w trakcie ladowania nie daje drugiego pliku', pobran === 1, 'pobran: ' + pobran);
  // KOD8-35: emoji dopisane w Edytuj daly w PDF pusty znak \x00 (kroje PDF maja tylko lacinke PL/DE/CZ i typografie).
  const emoji = await s.evaluate(() => {
    const el = document.createElement('div');
    el.innerHTML = '<h2>Oferta 🔥 na zimę</h2><p>👍🏽 Montaż w 48 h 🇵🇱, serwis 1️⃣ dzień. Marka Termoplus® i Vitocal™ © 2026.</p><ul><li>Gwarancja 👨‍👩‍👧 7 lat ✅</li></ul>';
    const teksty = [];
    (function zbierz(w) { if (Array.isArray(w)) { w.forEach(zbierz); return; } if (!w || typeof w !== 'object') { if (typeof w === 'string') teksty.push(w); return; }
      ['text', 'stack', 'ul', 'ol', 'columns'].forEach((p) => { if (w[p] !== undefined) zbierz(w[p]); }); })(trescPdf(el));
    const wszystko = teksty.join('|');
    // Znaki starego podzbioru krojow PDF: ASCII, U+00A0-017E i kilkanascie znakow typografii (emoji i tak spoza).
    const TYPOGRAFIA = [0x2013, 0x2014, 0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E, 0x2022, 0x2026, 0x20AC, 0x2122, 0x2212];
    const wKroju = (c) => { const k = c.codePointAt(0); return k === 10 || (k >= 0x20 && k <= 0x7E) || (k >= 0xA0 && k <= 0x17E) || TYPOGRAFIA.includes(k); };
    return { wszystko, poza: [...wszystko].filter((c) => !wKroju(c)).map((c) => c.codePointAt(0).toString(16)) };
  });
  wynik('R9-F KOD8-35: PDF - emoji wypadaja z tekstu (bez pustych znakow), litery, (R), TM i (c) zostaja',
    !emoji.poza.length && /Oferta na zimę/.test(emoji.wszystko) && /Montaż w 48 h, serwis 1 dzień\. Marka Termoplus® i Vitocal™ © 2026\./.test(emoji.wszystko) && /Gwarancja 7 lat(\||$)/.test(emoji.wszystko),
    JSON.stringify(emoji));
  wynik('R9-F KOD8-32: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-pdf');
  await k.close();
}

// KOD8-33: konto darmowe (SERP poza pakietem) - zakladka Luki mowila tylko "Wlacz Analize SERP", czego nie da
// sie zrobic. Ma mowic, od ktorego pakietu sa Luki, z przejsciem do pakietow.
async function scenariuszR9FLukiDarmowy(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'darmowy');
  await s.waitForFunction(() => { const p = document.getElementById('use-serp'); return p && p.disabled; }, null, { timeout: 10000 }).catch(() => {});
  await generuj(s, 'Pompy ciepla w domu', false);
  await krok('R9-F KOD8-33 artykul na koncie darmowym', czekajNaKoniec(s));
  await s.evaluate(() => inspektorPokaz('luki'));
  await s.waitForFunction(() => getComputedStyle(document.getElementById('gap-no-serp')).display === 'block', null, { timeout: 10000 }).catch(() => {});
  const luki = await s.evaluate(() => { const e = document.getElementById('gap-no-serp'); return { tekst: (e.innerText || '').replace(/\s+/g, ' '), pakiety: !!e.querySelector('[onclick="otworzPakiet()"]'),
    wzor: _t('gap-serp-pakiet'), stary: _t('gap-no-serp') }; });
  wynik('R9-F KOD8-33: konto bez SERP - Luki mowia, od ktorego pakietu sa dostepne, z przejsciem do pakietow',
    luki.tekst.indexOf(luki.wzor) !== -1 && luki.tekst.indexOf(luki.stary) === -1 && luki.pakiety, JSON.stringify(luki));
  wynik('R9-F KOD8-33: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-luki-darmowy');
  await k.close();
}

// KOD8-34: generowanie bez internetu (pociag, winda). Spinner mowi, ze aplikacja czeka na siec (zamiast
// "Generuje tresc... pisze artykul"), a artykul po powrocie sieci powstaje Z wiedza z Bazy na serwerze.
async function scenariuszR9FBezSieci(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b, { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Oferta Termoplus',
      tresc: 'Termoplus montuje pompy ciepla Vitocal w 48 godzin. Gwarancja 7 lat.' }) });
    await odswiezListeBazy();
  });
  let zWiedza = null;
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api$/.test(z.url()) && z.headers()['x-cai-czynnosc'] === 'artykul') zWiedza = /Vitocal/.test(z.postData() || ''); });
  await k.setOffline(true);
  await s.evaluate(() => { document.getElementById('topic').value = 'Pompy ciepla Termoplus'; document.getElementById('use-web').checked = false; window.__g = generate(true); });
  await s.waitForTimeout(2500);
  const offline = await s.evaluate(() => {
    const widac = (id) => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; };
    return { siec: widac('spin-siec') ? document.getElementById('spin-siec').textContent : '', etap: widac('spin-label'), wzor: _t('spin-brak-sieci') };
  });
  await k.setOffline(false);
  await krok('R9-F KOD8-34 artykul po powrocie sieci', czekajNaKoniec(s, 40000));
  const po = await s.evaluate(() => ({ odz: document.getElementById('out-badge').className, siec: !!document.querySelector('#spinner.czeka-na-siec') }));
  wynik('R9-F KOD8-34: bez internetu spinner mowi, ze czeka na siec (etapy pisania schowane)', offline.siec === offline.wzor && !offline.etap, JSON.stringify(offline));
  wynik('R9-F KOD8-34: po powrocie sieci artykul gotowy i napisany z wiedza z Bazy na serwerze', /ready/.test(po.odz) && !po.siec && zWiedza === true, JSON.stringify({ po, zWiedza }));
  await s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-34: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-bez-sieci');
  await k.close();
}

// KOD8-19: prompt artykulu w wariancie z serwerem mowil modelowi "You have 0 knowledge source(s)" i "Knowledge base
// ONLY", a zaraz potem dawal fragmenty z Bazy na serwerze. Licznik zrodel ma liczyc te fragmenty.
async function scenariuszR9FPromptBazy(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Oferta Termoplus',
      tresc: 'Termoplus montuje pompy ciepla Vitocal w 48 godzin. Gwarancja 7 lat. Pompy ciepla w Krakowie od 28 000 zl.' }) });
    await odswiezListeBazy();
  });
  const prompty = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api$/.test(z.url()) && z.headers()['x-cai-czynnosc'] === 'artykul') { try { prompty.push(JSON.parse(z.postData()).messages[0].content); } catch (e) { /* inne cialo */ } } });
  await s.evaluate(() => { document.getElementById('topic').value = 'Pompy ciepla w Krakowie'; document.getElementById('use-web').checked = false; generate(true); });
  await krok('R9-F KOD8-19 artykul z Bazy na serwerze', czekajNaKoniec(s));
  const poczatek = (prompty[0] || '').split('\n')[0];
  wynik('R9-F KOD8-19: prompt liczy fragmenty z Bazy na serwerze jako zrodla (nie "You have 0 knowledge source(s)")',
    /WIEDZA FIRMOWA/.test(prompty[0] || '') && !/You have 0 knowledge source/.test(poczatek) && /passage\(s\) from the company knowledge base on the server/.test(poczatek), poczatek);
  await s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-19: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-prompt-bazy');
  await k.close();
}

// KOD8-18: w wariancie z serwerem wszystkie dokumenty sa w Bazie na serwerze, a brief, Podpowiedz tematy i llms.txt
// czytaly tylko dokumenty z przegladarki. Brief prosil o tekst w jezyku interfejsu, nie artykulu.
async function scenariuszR9FPomocnicy(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Oferta Termoplus',
      url: 'https://termoplus.example.com/oferta', tresc: 'Termoplus montuje pompy ciepla Vitocal w Krakowie w 48 godzin. Gwarancja 7 lat.' }) });
    await odswiezListeBazy();
    const l = document.getElementById('lang'); l.value = 'English'; l.dispatchEvent(new Event('change'));
  });
  const zap = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api$/.test(z.url())) { try { const d = JSON.parse(z.postData()); zap.push({ sys: String(d.system || ''), tresc: JSON.stringify(d.messages || []) }); } catch (e) { /* inne */ } } });
  // Brief
  await s.evaluate(() => { document.getElementById('topic').value = 'Pompy ciepla w Krakowie'; openBriefPanel(true); });
  await s.waitForFunction(() => !document.querySelector('#brief-content .seo-loading'), null, { timeout: 30000 }).catch(() => {});
  const brief = zap.find((z) => /content strategist/.test(z.sys) && !/EXACTLY 10 article topics/.test(z.sys)) || { sys: '', tresc: '' };
  wynik('R9-F KOD8-18: brief dostaje wiedze z Bazy na serwerze i pisze w jezyku artykulu (English przy interfejsie PL)',
    /Vitocal/.test(brief.tresc) && /MUST be in English/.test(brief.sys), JSON.stringify({ sys: brief.sys.slice(-60), tresc: brief.tresc.slice(0, 160) }));
  await s.evaluate(() => { try { closeBriefPanel(); } catch (e) { /* zamkniety */ } });
  // Podpowiedz tematy
  await s.evaluate(() => otworzTematy());
  const pole = await s.evaluate(() => getComputedStyle(document.getElementById('tematy-baza-wrap')).display !== 'none' && document.getElementById('tematy-baza').checked);
  await s.evaluate(() => { document.getElementById('tematy-zapotrzebowanie').value = 'Klienci pytaja o pompy ciepla'; generujTematy(); });
  await s.waitForFunction(() => !document.querySelector('#tematy-wynik .seo-loading'), null, { timeout: 30000 }).catch(() => {});
  const tematy = zap.filter((z) => /EXACTLY 10 article topics/.test(z.sys)).pop() || { tresc: '' };
  wynik('R9-F KOD8-18: Podpowiedz tematy - pole Bazy widoczne przy dokumentach na serwerze i wiedza w zapytaniu', pole && /Vitocal/.test(tematy.tresc), JSON.stringify({ pole, tresc: tematy.tresc.slice(0, 200) }));
  await s.evaluate(() => zamknijTematy());
  // llms.txt: adres strony z Bazy na serwerze, kontekst z serwera, naglowki w jezyku tekstu
  const llms = await s.evaluate(async () => {
    openLlmsModal(); document.getElementById('llms-name').value = 'Termoplus';
    await generateLlms();
    return { pelny: document.getElementById('llms-out-full-ta').value, podstawowy: document.getElementById('llms-out-basic-ta').value };
  });
  wynik('R9-F KOD8-18: llms.txt - strona z Bazy na serwerze w "Important pages", kontekst z serwera, naglowki po angielsku',
    /termoplus\.example\.com\/oferta/.test(llms.podstawowy) && /Vitocal/.test(llms.pelny) && /## About the company/.test(llms.podstawowy) && !/O firmie|Brak dokumentów/.test(llms.pelny), JSON.stringify(llms).slice(0, 400));
  await s.evaluate(async () => { try { closeLlmsModal(); } catch (e) { /* */ } const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-18: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-pomocnicy');
  await k.close();
}

// KOD8-23: Widocznosc AI i Narracja marki. Rynek i jezyk "Polish" na sztywno (anglojezyczny klient dostawal pomiar
// polskiego rynku i polska narracje), Narracja porownywala z "(no documents)" przy Bazie na serwerze, a blad API
// w kroku 1 dawal "Brak odpowiedzi z narracja" bez powodu.
async function scenariuszR9FNarracja(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Oferta Termoplus',
      tresc: 'Termoplus montuje pompy ciepla Vitocal w Krakowie w 48 godzin. Gwarancja 7 lat.' }) });
    await odswiezListeBazy();
    const l = document.getElementById('lang'); l.value = 'English'; l.dispatchEvent(new Event('change'));
  });
  const zap = [];
  let blad401 = false;
  await s.route(/\/api$/, (route) => {
    const z = route.request();
    let d = {}; try { d = JSON.parse(z.postData() || '{}'); } catch (e) { /* inne cialo */ }
    zap.push({ sys: String(d.system || ''), tresc: JSON.stringify(d.messages || []) });
    if (blad401 && /A user asks about the brand/.test(String(d.system || ''))) {
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
    }
    return route.continue();
  });
  await s.evaluate(() => { openVisModal(); document.getElementById('vis-brand').value = 'Termoplus'; document.getElementById('vis-comp').value = 'Viessmann';
    document.getElementById('vis-prompts').value = 'best heat pump installer'; document.getElementById('vis-iter').value = '1'; window.__w = runVisibility(); });
  await s.waitForFunction(() => !document.getElementById('vis-run-btn').disabled, null, { timeout: 60000 }).catch(() => {});
  const pomiar = zap.find((z) => /simulate an AI assistant/.test(z.sys)) || { sys: '' };
  wynik('R9-F KOD8-23: Widocznosc - rynek z jezyka tekstu (English), nie "Polish market" na sztywno', !!pomiar.sys && !/Polish market/.test(pomiar.sys) && /English/.test(pomiar.sys), pomiar.sys.slice(0, 160));
  await s.evaluate(() => { window.__n = runNarrative(); });
  await s.waitForFunction(() => !document.getElementById('vis-narr-btn').disabled, null, { timeout: 60000 }).catch(() => {});
  const krok1 = zap.find((z) => /A user asks about the brand/.test(z.sys)) || { sys: '', tresc: '' };
  const krok2 = zap.find((z) => /GROUND TRUTH/.test(z.tresc)) || { tresc: '' };
  wynik('R9-F KOD8-23: Narracja w jezyku tekstu (English), bez "in Polish" i "Opowiedz o marce"', /in English/.test(krok1.sys) && !/in Polish/.test(krok1.sys) && !/Opowiedz o marce/.test(krok1.tresc), krok1.sys.slice(-120) + ' | ' + krok1.tresc.slice(0, 80));
  wynik('R9-F KOD8-23: Narracja porownuje z Baza na serwerze (nie "(no documents)")', /Vitocal/.test(krok2.tresc) && !/\(no documents\)/.test(krok2.tresc), krok2.tresc.slice(0, 200));
  blad401 = true;
  await s.evaluate(() => { window.__n = runNarrative(); });
  await s.waitForFunction(() => !document.getElementById('vis-narr-btn').disabled, null, { timeout: 60000 }).catch(() => {});
  const blad = await s.evaluate(() => { const kb = document.querySelector('#vis-results .komunikat-bledu'); return { tekst: kb ? kb.innerText.replace(/\s+/g, ' ') : (document.getElementById('vis-results').innerText || ''), wzor: _t('err-klucz') }; });
  wynik('R9-F KOD8-23: Narracja - blad API (zly klucz) z powodem zamiast "Brak odpowiedzi z narracja"', blad.tekst.indexOf(blad.wzor) !== -1, blad.tekst.slice(0, 200));
  await s.unroute(/\/api$/);
  await s.evaluate(async () => { closeVisModal(); const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-23: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-narracja');
  await k.close();
}

// KOD8-10: sesja wygasla w trakcie pracy. Lista Bazy czytala {"error":"Niezalogowany"} jak pusta liste
// ("Brak dokumentow", licznik 0), a nowy dokument po cichu zostawal tylko w przegladarce.
async function scenariuszR9FSesja(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  await s.evaluate(async () => {
    await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Cennik', tresc: 'Montaz kosztuje od 18 do 35 tys. zl.' }) });
    await odswiezListeBazy();
  });
  const przed = await s.evaluate(() => window._bazaSerwerLiczba);
  // Wygasniecie sesji: przegladarka nie ma juz ciasteczka sesji, serwer odpowiada 401.
  const ciastka = await k.cookies();
  await k.clearCookies();
  const lista = await s.evaluate(async () => {
    await otworzBazeSerwera();
    return { liczba: window._bazaSerwerLiczba, tekst: (document.getElementById('bazas-lista').innerText || '').replace(/\s+/g, ' ').slice(0, 160),
      pusto: _t('bazas-pusto'), sesja: _t('bazas-sesja') };
  });
  wynik('R9-F KOD8-10: po wygasnieciu sesji lista Bazy mowi o sesji, a nie "Brak dokumentow"; licznik zostaje',
    przed === 1 && lista.liczba === 1 && lista.tekst.indexOf(lista.sesja) !== -1 && lista.tekst.indexOf(lista.pusto) === -1, JSON.stringify(lista));
  const dodanie = await s.evaluate(async () => {
    zamknijBazeSerwera();
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    addDoc('Nowy dokument', 'Tresc nowego dokumentu po wygasnieciu sesji.', '✏️');
    await new Promise((r) => setTimeout(r, 1200));
    return { lokalne: docs.length, pow: [...document.querySelectorAll('.powiadomienie')].map((p) => p.textContent.replace(/\s+/g, ' ').slice(0, 200)), wzor: _t('kb-sesja-wygasla') };
  });
  wynik('R9-F KOD8-10: dodanie dokumentu przy wygaslej sesji - komunikat o sesji, bez cichego zapisu tylko w przegladarce',
    dodanie.lokalne === 0 && dodanie.pow.some((p) => p.indexOf(dodanie.wzor) !== -1), JSON.stringify(dodanie));
  await k.addCookies(ciastka);
  await s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); });
  wynik('R9-F KOD8-10: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-sesja');
  await k.close();
}

// KOD8-28: sciezki, ktorych nie sprawdzal zaden test (raport it-kod, "0 testow"): pliki do Bazy przez pole pliku
// (handleFiles/processFile), strona do Bazy (saveUrl + /api/strona), przeniesienie dokumentow z przegladarki na
// serwer (przeniesNaSerwer), Glos marki (analyzeBrandVoice) uzyty w prompcie artykulu, panel KD (toggleKdPanel),
// lektor artykulu (speakArticle) i monitor widocznosci AI (aivCheckOne/aivCheckAll).
async function scenariuszR9FPokrycie(b) {
  const srv = await serwer();
  const { k, bledyJs } = await kontekstProxy(b);
  const s = await zalogujProxy(k, srv.port, 'premium');
  const wyczyscBaze = () => s.evaluate(async () => { const d = await (await fetch('/api/baza')).json(); for (const x of d.dokumenty || []) await fetch('/api/baza/usun', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id, zakres: x.zakres }) }); await odswiezListeBazy(); });
  // Kazde powiadomienie od chwili pokazania (znikaja po 6 s, a na ekranie mieszcza sie 4).
  const powiadomienia = () => s.evaluate(() => window.__powiadomienia.slice());
  await s.evaluate(() => {
    window.__powiadomienia = [];
    new MutationObserver((zmiany) => zmiany.forEach((z) => z.addedNodes.forEach((n) => {
      if (n.classList && n.classList.contains('powiadomienie')) window.__powiadomienia.push(n.textContent.replace(/\s+/g, ' '));
    }))).observe(document.body, { childList: true, subtree: true });
  });
  const czekajNaBaze = (n) => s.waitForFunction((n) => (window._bazaSerwerLiczba || 0) >= n, n, { timeout: 15000 }).catch(() => {});
  await wyczyscBaze();
  const doBazy = [];
  const zap = [];
  s.on('request', (z) => {
    if (z.method() !== 'POST') return;
    if (/\/api\/baza$/.test(z.url())) { try { doBazy.push(JSON.parse(z.postData() || '{}')); } catch (e) { /* inne cialo */ } }
    if (/\/api$/.test(z.url())) zap.push({ czynnosc: z.headers()['x-cai-czynnosc'] || '', cialo: z.postData() || '' });
  });

  // Pliki przez pole pliku: TXT z polskimi literami, DOCX (z generatora eksportu aplikacji), prezentacja i pusty plik.
  const docx = await s.evaluate(async () => {
    await wczytajSkrypt('pwa/lib/docx-natywny.js');
    const el = document.createElement('div');
    el.innerHTML = '<h1>Oferta serwisowa</h1><p>Przegląd pompy ciepła raz w roku. Gwarancja 7 lat, dojazd w 48 godzin.</p>';
    const bajty = new Uint8Array(await (await window.DocxNatywny.zbuduj(el, { tytul: 'Oferta serwisowa', jezyk: 'pl-PL' })).arrayBuffer());
    let bin = ''; for (const x of bajty) bin += String.fromCharCode(x);
    return btoa(bin);
  });
  await s.evaluate(() => document.querySelectorAll('.powiadomienie').forEach((p) => p.remove()));
  await s.setInputFiles('#file-input', [
    { name: 'cennik.txt', mimeType: 'text/plain', buffer: Buffer.from('Pompa ciepła Vitocal 250-A: montaż w 48 godzin, cena od 38 000 zł. Żółta karta gwarancyjna na 7 lat.', 'utf8') },
    { name: 'oferta-serwisowa.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(docx, 'base64') },
    { name: 'prezentacja.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from('PK') },
    { name: 'pusty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
  ]);
  await czekajNaBaze(2);
  await s.waitForTimeout(500);
  const pliki = await s.evaluate(() => ({ liczba: window._bazaSerwerLiczba || 0, lokalne: docs.length,
    pptx: _t('msg-plik-pptx').replace('{name}', 'prezentacja.pptx'), pusty: _t('msg-plik-pusty').replace('{name}', 'pusty.txt') }));
  const powPliki = await powiadomienia();
  const txt = doBazy.find((d) => d.nazwa === 'cennik.txt') || {};
  const dok = doBazy.find((d) => d.nazwa === 'oferta-serwisowa.docx') || {};
  wynik('R9-F KOD8-28: pliki do Bazy przez pole pliku - TXT i DOCX z polskimi literami na serwerze, bez kopii w przegladarce',
    /Pompa ciepła Vitocal/.test(txt.tresc || '') && /Żółta karta/.test(txt.tresc || '') && /Przegląd pompy ciepła/.test(dok.tresc || '') && /Gwarancja 7 lat/.test(dok.tresc || '')
      && pliki.liczba === 2 && pliki.lokalne === 0, JSON.stringify({ pliki, txt: (txt.tresc || '').slice(0, 80), dok: (dok.tresc || '').slice(0, 80) }));
  wynik('R9-F KOD8-28: prezentacja i pusty plik - komunikat zamiast dokumentu w Bazie',
    doBazy.length === 2 && powPliki.some((p) => p.indexOf(pliki.pptx) !== -1) && powPliki.some((p) => p.indexOf(pliki.pusty) !== -1), JSON.stringify({ wyslane: doBazy.map((d) => d.nazwa), powPliki }).slice(0, 400));

  // Strona do Bazy: adres bez https://, serwer pobiera strone (/api/strona udawane trasa - kontener nie ma sieci).
  let adresStrony = '';
  await s.route(/\/api\/strona$/, (route) => {
    try { adresStrony = JSON.parse(route.request().postData() || '{}').adres || ''; } catch (e) { /* inne cialo */ }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tytul: 'Termoplus - pompy ciepła w Krakowie',
      tekst: 'Termoplus montuje pompy ciepła w Krakowie i okolicach, z przeglądem po pierwszym sezonie grzewczym. '.repeat(6) + 'Serwis odpowiada w 24 godziny.' }) });
  });
  await s.evaluate(async () => { openUrlModal(); document.getElementById('u-url').value = 'termoplus.example.com/oferta'; await saveUrl(); });
  await czekajNaBaze(3);
  await s.unroute(/\/api\/strona$/);
  const strona = doBazy.find((d) => d.nazwa === 'Termoplus - pompy ciepła w Krakowie') || {};
  const oknoAdresu = await s.evaluate(() => document.getElementById('url-modal').classList.contains('open'));
  wynik('R9-F KOD8-28: strona do Bazy (saveUrl + /api/strona) - https:// dopisane, tytul strony jako nazwa, tresc i adres na serwerze',
    adresStrony === 'https://termoplus.example.com/oferta' && strona.url === 'https://termoplus.example.com/oferta' && /montuje pompy ciepła/.test(strona.tresc || '') && !oknoAdresu,
    JSON.stringify({ adresStrony, url: strona.url, tresc: (strona.tresc || '').slice(0, 80), oknoAdresu }));

  // Dokument sprzed Bazy na serwerze (tylko w przegladarce): "Przenies na serwer" w panelu Bazy.
  const przen = await s.evaluate(async () => {
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    docs.push({ name: 'Notatka z przegladarki', content: 'Klienci pytaja o dotacje Czyste Powietrze i montaz zima.', icon: '✏️', words: 9, added: new Date(), selected: true, url: null });
    rysujBazeWPanelu();
    const przycisk = document.querySelector('#kb-serwer .kb-przenies');
    const przed = window._bazaSerwerLiczba || 0;
    if (przycisk) przycisk.click();
    for (let i = 0; i < 60 && ((window._bazaSerwerLiczba || 0) === przed || docs.length); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 300));
    return { przycisk: !!przycisk, przed, po: window._bazaSerwerLiczba || 0, lokalne: docs.length, wzor: _t('kb-przeniesiono') + ': 1', pow: window.__powiadomienia.slice(-3) };
  });
  wynik('R9-F KOD8-28: przeniesienie dokumentu z przegladarki na serwer - w Bazie na serwerze, nie w przegladarce, z komunikatem',
    przen.przycisk && przen.po === przen.przed + 1 && przen.lokalne === 0 && doBazy.some((d) => d.nazwa === 'Notatka z przegladarki') && przen.pow.some((p) => p.indexOf(przen.wzor) !== -1), JSON.stringify(przen).slice(0, 400));

  // Glos marki: profil z probek tekstu, zapisany i uzyty w prompcie nastepnego artykulu.
  const bv = await s.evaluate(async () => {
    openBvModal();
    document.getElementById('bv-articles').value = 'Pompa ciepla to inwestycja na lata. Liczymy koszty uczciwie i mowimy wprost, ile zaoszczedzisz. '
      + 'Montaz trwa dwa dni, a serwis odpowiada w 24 godziny. Bez zargonu, za to z liczbami.';
    document.querySelector('#bv-input-area button[onclick="analyzeBrandVoice()"]').click();
    for (let i = 0; i < 80 && !brandVoiceProfile; i++) await new Promise((r) => setTimeout(r, 250));
    return { styl: (brandVoiceProfile && brandVoiceProfile.style) || '', zapisany: !!magazyn.getItem('cai-bv'), otwarte: document.getElementById('bv-modal').classList.contains('open') };
  });
  wynik('R9-F KOD8-28: Glos marki - profil stylu z probek zapisany, okno zamkniete', !!bv.styl && bv.zapisany && !bv.otwarte, JSON.stringify(bv));
  // Podpis w menu ustawien: byl polski na sztywno (takze w interfejsie EN), a po zmianie jezyka "Nieaktywny".
  const plakietka = await s.evaluate(() => {
    const sub = () => document.getElementById('bv-menu-sub').textContent;
    const w = { pl: sub(), wzorPl: _t('settings-bv-active') };
    ustawJezyk('en'); w.en = sub(); w.wzorEn = _t('settings-bv-active');
    ustawJezyk('pl'); w.znowuPl = sub();
    return w;
  });
  wynik('R9-F KOD8-28: Glos marki - podpis "aktywny" w menu ze slownika, takze po zmianie jezyka',
    plakietka.pl === plakietka.wzorPl && plakietka.en === plakietka.wzorEn && plakietka.en !== plakietka.pl && plakietka.znowuPl === plakietka.wzorPl, JSON.stringify(plakietka));
  await s.fill('#kw-input', 'pompy ciepla');
  await s.press('#kw-input', 'Enter');
  await s.evaluate(() => { document.getElementById('topic').value = 'Pompy ciepla w Krakowie'; document.getElementById('use-web').checked = false; generate(true); });
  await krok('R9-F KOD8-28 artykul z Glosem marki', czekajNaKoniec(s));
  const artykul = zap.filter((z) => z.czynnosc === 'artykul').map((z) => z.cialo);
  wynik('R9-F KOD8-28: Glos marki trafia do promptu artykulu', !!bv.styl && artykul.some((c) => c.indexOf('BRAND VOICE - apply this style: ' + JSON.stringify(bv.styl).slice(1, -1)) !== -1),
    'zapytan artykulu: ' + artykul.length);

  // Panel KD: klik w gestosc slow kluczowych otwiera tabele, drugi klik zamyka.
  const kd = await s.evaluate(() => {
    const w = document.getElementById('stat-kd-wrap'), p = document.getElementById('kd-panel');
    w.click(); const otwarty = p.style.display === 'block', wiersze = p.querySelectorAll('.kd-row').length;
    w.click(); return { otwarty, wiersze, zamkniety: p.style.display === 'none' };
  });
  wynik('R9-F KOD8-28: panel KD - tabela gestosci slow kluczowych otwiera sie i zamyka', kd.otwarty && kd.wiersze > 0 && kd.zamkniety, JSON.stringify(kd));

  // Lektor: "Posluchaj" czyta artykul glosem z serwera (TTS przez /api/tts, atrapa MP3).
  const tts = [];
  s.on('request', (z) => { if (z.method() === 'POST' && /\/api\/tts/.test(z.url())) tts.push(z.url()); });
  const przedLektorem = (await powiadomienia()).length;
  await krok('R9-F KOD8-28 lektor: menu Wiecej', s.click('#grupa-wiecej-wrap > button', { timeout: 5000 }));
  await krok('R9-F KOD8-28 lektor: Posluchaj', s.click('#tts-btn', { timeout: 5000 }));
  await s.waitForFunction(() => window.AUDIO && AUDIO.buffer && AUDIO.playing, null, { timeout: 30000 }).catch(() => {});
  const lektor = await s.evaluate(() => ({ gra: !!(AUDIO.buffer && AUDIO.playing), czas: Math.round(AUDIO.dur || 0), przycisk: document.getElementById('tts-btn').textContent.trim(), wzor: _t('audio-pause') }));
  lektor.pow = (await powiadomienia()).slice(przedLektorem).map((p) => p.slice(0, 160));
  await s.evaluate(() => { try { audioBarClose(); } catch (e) { /* bez paska */ } });
  wynik('R9-F KOD8-28: lektor artykulu - glos z serwera gra, przycisk "Pauza", bez bledu', lektor.gra && lektor.przycisk === lektor.wzor && tts.length > 0 && !lektor.pow.length,
    JSON.stringify({ lektor, tts: tts.length }));

  // Monitor widocznosci AI: zapytania dodane w oknie, "Sprawdz" przy jednym i "Sprawdz wszystkie" zapisuja pomiar.
  // Domeny google.com i gov.pl sa zawsze w wynikach wyszukiwania atrapy, wiec status to "cytowane".
  const aiv = await s.evaluate(async () => {
    aivOpen();
    const c = aivCfg(); c.domains = ['google.com', 'gov.pl']; c.brands = ['Termoplus']; c.queries = []; aivSave(c);
    for (const q of ['czy Termoplus to dobry instalator pomp ciepla', 'najlepszy instalator pomp ciepla w Krakowie']) { document.getElementById('aiv-add-input').value = q; aivAdd(); }
    await aivCheckOne(0, document.querySelector('#aiv-list button[onclick^="aivCheckOne(0"]'));
    const poJednym = aivCfg().queries.map((q) => (q.hist || []).length);
    await aivCheckAll(null);
    const po = aivCfg().queries;
    const wynik = { poJednym, poWszystkich: po.map((q) => (q.hist || []).length), status: po.map((q) => (q.hist && q.hist.length ? q.hist[q.hist.length - 1].status : '')),
      ocena: document.getElementById('aiv-score').textContent, lista: (document.getElementById('aiv-list').innerText || '').replace(/\s+/g, ' ').slice(0, 240), etykieta: _t('aiv-status-cited') };
    aivClose();
    return wynik;
  });
  const pytaniaAiv = zap.filter((z) => /helpful AI assistant answering a user question using web search/.test(z.cialo));
  wynik('R9-F KOD8-28: monitor widocznosci AI - "Sprawdz" i "Sprawdz wszystkie" zapisuja pomiar z wyszukiwaniem, wynik i status w oknie',
    aiv.poJednym.join() === '1,0' && aiv.poWszystkich.join() === '2,1' && aiv.status.every((x) => x === 'cited') && aiv.ocena === '100/100' && aiv.lista.indexOf(aiv.etykieta) !== -1
      && pytaniaAiv.length === 3 && pytaniaAiv.every((z) => /web_search/.test(z.cialo) && /in Polish/.test(z.cialo)), JSON.stringify({ aiv, pytan: pytaniaAiv.length }).slice(0, 500));

  await wyczyscBaze();
  wynik('R9-F KOD8-28: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'r9f-pokrycie');
  await k.close();
}

// Opus 5.5 (2026-10-12): model tresci claude-opus-5-5 z cennikiem 4/20 USD, myslenie zawsze wlaczone (krotkie oceny
// z effort low zamiast thinking disabled - atrapa odrzuca disabled jak API, 400), zapasowy model po odmowie filtra
// (fallbacks "default" + naglowek beta), odmowa jako zrozumialy komunikat. Do tego bez srednikow w swiezym
// tekscie modelu (zasada w promptach i siatka bezpieczenstwa) i okno glosu bez dyktowania (VOICE_INPUT_ENABLED = false).
async function scenariuszOpus55(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const zap = [];
  s.on('request', (z) => {
    if (z.method() !== 'POST' || !/anthropic\.com/.test(z.url())) return;
    try { zap.push({ cialo: JSON.parse(z.postData() || '{}'), beta: z.headers()['anthropic-beta'] || '' }); } catch (e) { /* inne cialo */ }
  });
  const odp = [];
  s.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !/anthropic\.com/.test(r.url())) return;
    odp.push(r.status());
  });

  // Brak funkcji daje null, a nie wyjatek, zeby pozostale sprawdzenia scenariusza tez sie wykonaly.
  const f = await s.evaluate(() => {
    const bs = typeof bezSrednikow === 'function' ? bezSrednikow : () => null;
    const bst = typeof bezSrednikowTekst === 'function' ? bezSrednikowTekst : () => null;
    const bi = typeof blokInterpunkcji === 'function' ? blokInterpunkcji : () => '';
    return {
      model: MODEL_TRESCI,
      koszt55: kosztOdpowiedzi({ model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 1000000 } }),
      koszt55data: kosztOdpowiedzi({ model: 'claude-opus-5-5-20261001', usage: { input_tokens: 1000000, output_tokens: 1000000 } }),
      koszt5: kosztOdpowiedzi({ model: 'claude-opus-5', usage: { input_tokens: 1000000, output_tokens: 1000000 } }),
      kosztZapas: kosztOdpowiedzi({ model: 'claude-opus-4-8', usage: { input_tokens: 1000000, output_tokens: 1000000 } }),
      zdanie: bs('<p>Pierwsze zdanie; drugie zdanie.</p>'),
      lista: bs('<ul><li>punkt pierwszy;</li><li>punkt drugi.</li></ul>'),
      przezWezel: bs('<p>Tekst; <strong>pogrubiony</strong> dalej.</p>'),
      koniecAkapitu: bs('<p>Ostatnie zdanie bez kropki;</p>'),
      kod: bs('<p>Kod <code>a; b</code> zostaje.</p>'),
      atrybut: bs('<p><a href="https://example.com/?a=1;b=2">link</a> &amp; reszta</p>'),
      tekst: bst('Post ma dwie czesci; druga dalej.\n- punkt;\n- punkt drugi'),
      tekstWiersze: bst('Zdanie bez kropki;\n1. krok;\n• punkt;\nDalej'),
      regula: bi(),
    };
  });
  wynik('Opus 5.5: MODEL_TRESCI = claude-opus-5-5, cennik 4/20 USD (takze wersja z data), Opus 5 i model zapasowy 5/25',
    f.model === 'claude-opus-5-5' && f.koszt55 === 24 && f.koszt55data === 24 && f.koszt5 === 30 && f.kosztZapas === 30, JSON.stringify(f).slice(0, 200));
  wynik('bez srednikow: "a; b" -> "a. B", srednik na koncu punktu listy znika, w akapicie -> kropka, przez <strong> wielka litera dalej',
    f.zdanie === '<p>Pierwsze zdanie. Drugie zdanie.</p>' && f.lista === '<ul><li>punkt pierwszy</li><li>punkt drugi.</li></ul>'
      && f.przezWezel === '<p>Tekst. <strong>Pogrubiony</strong> dalej.</p>' && f.koniecAkapitu === '<p>Ostatnie zdanie bez kropki.</p>',
    JSON.stringify([f.zdanie, f.lista, f.przezWezel, f.koniecAkapitu]));
  wynik('bez srednikow: kod, adres w atrybucie i encja &amp; zostaja, zwykly tekst przerobek wiersz po wierszu',
    f.kod === '<p>Kod <code>a; b</code> zostaje.</p>' && f.atrybut === '<p><a href="https://example.com/?a=1;b=2">link</a> &amp; reszta</p>'
      && f.tekst === 'Post ma dwie czesci. Druga dalej.\n- punkt\n- punkt drugi' && /Never use a semicolon/.test(f.regula),
    JSON.stringify([f.kod, f.atrybut, f.tekst]));
  wynik('bez srednikow: w zwyklym tekscie srednik na koncu zdania staje sie kropka, na koncu punktu listy (-, 1., •) znika',
    f.tekstWiersze === 'Zdanie bez kropki.\n1. krok\n• punkt\nDalej', JSON.stringify(f.tekstWiersze));

  // Artykul z wyszukiwaniem: zapasowy model w zapytaniu, zasada interpunkcji w prompcie, srednik z modelu usuniety.
  await generuj(s, 'Rowery cargo dla firm [atrapa:srednik@artykul] [atrapa:srednik@przerobka]', false);
  await krok('Opus 5.5 artykul', czekajNaKoniec(s));
  const art = await s.evaluate(() => ({ tekst: document.getElementById('article').innerText, h1: !!document.querySelector('#article h1') }));
  const zapArt = zap.filter((z) => z.cialo.model === 'claude-opus-5-5' && /PUNCTUATION: Never use a semicolon/.test(String(z.cialo.system || '')) && Array.isArray(z.cialo.tools));
  wynik('Opus 5.5: artykul na claude-opus-5-5 z fallbacks "default" i naglowkiem server-side-fallback-2026-07-01, bez thinking disabled',
    zapArt.length >= 1 && zapArt.every((z) => z.cialo.fallbacks === 'default' && z.beta === 'server-side-fallback-2026-07-01' && !z.cialo.thinking),
    JSON.stringify(zapArt.map((z) => ({ f: z.cialo.fallbacks, beta: z.beta, t: z.cialo.thinking }))));
  wynik('bez srednikow: srednik z modelu nie trafia do artykulu (zdanie dzielone, punkt listy bez srednika)',
    art.h1 && art.tekst.indexOf(';') === -1 && /dwie czesci\. Druga zaczyna sie/.test(art.tekst), art.tekst.slice(-160));

  // Ocena SEO: krotkie wywolanie JSON z effort low i zapasem tokenow zamiast thinking disabled.
  const przedSeo = zap.length;
  await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
  await krok('Opus 5.5 ocena SEO', s.waitForFunction(() => !!document.querySelector('#seo-content .seo-items'), null, { timeout: 15000 }));
  const zapSeo = zap.slice(przedSeo).filter((z) => /content SEO expert/.test(String(z.cialo.system || '')));
  wynik('Opus 5.5: ocena SEO z output_config.effort low, bez thinking, max_tokens z zapasem na myslenie (600 + 4000)',
    zapSeo.length === 1 && zapSeo[0].cialo.output_config && zapSeo[0].cialo.output_config.effort === 'low' && !zapSeo[0].cialo.thinking
      && zapSeo[0].cialo.max_tokens === 4600 && zapSeo[0].cialo.fallbacks === 'default', JSON.stringify(zapSeo.map((z) => z.cialo.output_config)));
  wynik('Opus 5.5: zadne zapytanie nie dostalo 400 od atrapy (zasady modelu jak w API)', odp.every((x) => x !== 400), odp.join(','));

  // Przerobka: zwykly tekst bez srednika, zasada interpunkcji w prompcie przepisywania.
  const przedRp = zap.length;
  await s.evaluate(() => runRepurpose('linkedin'));
  await krok('Opus 5.5 przerobka', s.waitForFunction(() => { const o = document.getElementById('repurpose-out'); return o && o.style.display === 'block' && o.value.length > 20; }, null, { timeout: 15000 }));
  const rp = await s.evaluate(() => document.getElementById('repurpose-out').value);
  const zapRp = zap.slice(przedRp).filter((z) => /content repurposing specialist/.test(String(z.cialo.system || '')));
  wynik('bez srednikow: przerobka bez srednika, zasada interpunkcji w prompcie przepisywania',
    rp.indexOf(';') === -1 && /dwie czesci\. Druga/.test(rp) && zapRp.length === 1 && /PUNCTUATION: Never use a semicolon/.test(zapRp[0].cialo.system), rp.slice(-120));

  // Odmowa filtra: caly lancuch odmawia -> komunikat ze slownika, bez "Sprobuj ponownie"; model zapasowy -> artykul.
  await generuj(s, 'Badania wirusow [atrapa:odmowa=cala@artykul]', false);
  await krok('Opus 5.5 odmowa', czekajNaKoniec(s));
  const odm = await s.evaluate(() => {
    const kb = document.querySelector('#article .komunikat-bledu');
    return { tekst: kb ? kb.innerText.replace(/\s+/g, ' ').trim() : '', ponow: !!(kb && kb.querySelector('.ponow-generowanie')), wzor: _t('err-odmowa-modelu') };
  });
  wynik('odmowa filtra: komunikat "Model AI odmówił odpowiedzi..." zamiast pustej odpowiedzi, bez przycisku ponowienia',
    odm.tekst.indexOf(odm.wzor) !== -1 && !odm.ponow && !/refusal/i.test(odm.tekst.replace(odm.wzor, '')), odm.tekst.slice(0, 200));
  await generuj(s, 'Zdrowie w pracy biurowej [atrapa:odmowa@artykul]', false);
  await krok('Opus 5.5 model zapasowy', czekajNaKoniec(s));
  const zapas = await s.evaluate(() => ({ h1: !!document.querySelector('#article h1'), blad: !!document.querySelector('#article .komunikat-bledu'), koszt: (history[0] || {}).koszt || 0 }));
  wynik('odmowa z modelem zapasowym: artykul powstaje (blok fallback ignorowany), koszt liczony stawka modelu zapasowego',
    zapas.h1 && !zapas.blad && zapas.koszt > 0, JSON.stringify(zapas));

  // Okno glosu bez dyktowania (VOICE_INPUT_ENABLED = false): menu, tytul, opis i uwaga bez slowa, wybor silnika dyktowania ukryty.
  const glos = await s.evaluate(() => {
    openVoiceSettings();
    const m = document.getElementById('voice-modal');
    const stt = document.getElementById('vc-stt');
    const menu = document.querySelector('[data-i18n-bez-dyktowania="settings-voice-title-czytanie"]');
    const r = { menu: menu ? menu.textContent : '', modal: m.innerText, stt: stt ? stt.closest('label').offsetParent === null : true };
    closeVoiceSettings();
    // innerText ukrytego okna zwraca tez tekst ukrytych elementow, wiec po zmianie jezyka otwieramy je ponownie
    applyLang('en');
    openVoiceSettings();
    r.menuEn = menu ? menu.textContent : '';
    r.modalEn = m.innerText;
    closeVoiceSettings();
    applyLang('pl');
    return r;
  });
  wynik('dyktowanie wylaczone: menu "Czytanie na głos", okno bez slowa "dyktowanie" (PL i EN), wybor silnika dyktowania ukryty',
    glos.menu === 'Czytanie na głos' && glos.menuEn === 'Read aloud' && !/dyktow/i.test(glos.modal) && !/dictat/i.test(glos.modalEn) && glos.stt,
    JSON.stringify({ menu: glos.menu, menuEn: glos.menuEn, stt: glos.stt, modal: glos.modal.slice(0, 120) }));

  wynik('Opus 5.5: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'opus55');
  await k.close();
}

// Runda A (2026-10-12): poprawki po artykule o astrobiologii napisanym na produkcji przez Opus 5.5.
// Fakty: kategoria "Brak w zrodlach", powod bez srednika, stopka "Baza bez pasujacych materialow" zamiast
// "Baza jest pusta", przycisk "Popraw zdania bez zrodla" (nowa wersja i ponowna kontrola). Oceny SEO i AIO:
// uwagi pelnym zdaniem bez srednika. Luki: limit naglowkow-pytan, 5-7 punktow wnioskow, akapity do 80 slow.
// Linki: bez stron spoza tematu. Jedna liczba slow w pasku i w SERP. Reguly faktow i tonu w prompcie.
// PDF: greka i symbole w krojach, znaki spoza kroju wypadaja, sigma w naglowku tabeli z Literaty.
// Porzadki tekstow interfejsu (2026-11-07), grupa C: teksty wpisane na sztywno w slowniku (PL i EN), slownik wariantow, szablony, raport.
async function scenariuszTekstyC(b) {
  // Dane testowe bez polskich liter: w interfejsie EN polska litera oznacza tekst wpisany na sztywno.
  const POLSKIE = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
  const zbierz = async (s) => s.evaluate(async () => {
    const jedna = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    const tekst = (sel) => { const e = document.querySelector(sel); return e ? jedna(e.textContent) : '?'; };
    const atr = (sel, a) => { const e = document.querySelector(sel); return e ? (e.getAttribute(a) || '') : '?'; };
    const w = {};
    // Szablon: temat wbudowanego szablonu.
    applyTemplate(0); w.szablon = document.getElementById('topic').value;
    // Pola: CMS, Dodaj strone, slowa kluczowe, adres grafiki wzorcowej, pasek odtwarzania.
    w.cms = [tekst('label[for="wp-url"]'), atr('#wp-url', 'placeholder'), tekst('label[for="wp-pass"]'), atr('#drupal-url', 'placeholder'), atr('#u-url', 'placeholder')];
    w.kwTitle = atr('#kw-input', 'title');
    w.grafikaAdres = atr('#img-ref-url-input', 'aria-label');
    w.audioPasek = [atr('#audio-bar', 'aria-label'), atr('#audio-bar-play', 'aria-label'), atr('#audio-bar-play', 'title'), atr('#audio-bar-close', 'aria-label')];
    // Dane marki: placeholdery i pomoc pod obszarami dzialalnosci.
    openLlmsModal();
    w.marka = [atr('#llms-name', 'placeholder'), atr('#llms-url', 'placeholder'), atr('#llms-lines', 'placeholder'), tekst('[data-i18n="llms-h-lines"]')];
    closeLlmsModal();
    // Obecnosc marki w AI: pola i wynik.
    w.visPola = [atr('#vis-prompts', 'placeholder'), tekst('#vis-prompts-pomoc'), tekst('#vis-iter-pomoc')];
    renderVisResults({ ts: Date.now(), brand: 'TestBrand', iterations: 3, results: [
      { prompt: 'query A', iterations: 3, presentCount: 2, present: true, avgPosition: 2, competitors: ['Rival X'], sources: ['example.com'] },
      { prompt: 'query B', iterations: 3, presentCount: 0, present: false, avgPosition: null, competitors: ['Rival X'], sources: [] }] });
    w.vis = tekst('#vis-results');
    w.visPogrubienia = document.querySelectorAll('#vis-results .tekst-2 strong').length;
    renderNarrative('TestBrand', 'Brand description.', { alignment: 60, factual_issues: ['issue 1'], missing_strengths: ['strength 1'] }, true);
    w.narracja = tekst('#vis-results');
    // Raport widocznosci: pusty stan i dwa pomiary.
    magazyn.setItem('cai-vis-runs', '[]'); openRepModal(); w.raportPusty = tekst('#rep-results'); closeRepModal();
    const pomiar = (ts, a, bb) => ({ ts, brand: 'TestBrand', iterations: 3, results: [
      { prompt: 'query A', iterations: 3, presentCount: a, present: a > 0, avgPosition: a > 0 ? 1 : null, competitors: ['Rival X'], sources: [] },
      { prompt: 'query B', iterations: 3, presentCount: bb, present: bb > 0, avgPosition: bb > 0 ? 2 : null, competitors: ['Rival X'], sources: [] },
      { prompt: 'query C', iterations: 3, presentCount: 3, present: true, avgPosition: 4.5, competitors: ['Rival Y'], sources: [] }] });
    magazyn.setItem('cai-vis-runs', JSON.stringify([pomiar(Date.now() - 86400000, 3, 3), pomiar(Date.now(), 1, 0)]));
    openRepModal();
    const rr = document.getElementById('rep-results');
    w.raport = jedna(rr.textContent);
    w.raportKolumny = [...rr.querySelectorAll('th')].map((e) => jedna(e.textContent));
    w.raportTakNie = [...rr.querySelectorAll('td span.stan-ok, td span.stan-blad')].map((e) => jedna(e.textContent));
    w.raportPowody = [...rr.querySelectorAll('ol li .dopisek')].map((e) => jedna(e.textContent));
    w.pozycja = formatujLiczbe(4.5);
    closeRepModal(); magazyn.removeItem('cai-vis-runs');
    // Plan artykulu: brak luk, jednostka wyszukan i podpowiedz OpenSEO.
    window.briefZSeo = { 'test phrase': 1200 };
    showBrief({ keywords: ['test phrase'], h2: ['Section'], gap: '', words: '800-1000' });
    w.plan = tekst('#brief-content');
    w.planTitle = atr('#brief-content .brief-kw[title]', 'title');
    window.briefZSeo = undefined;
    // Pomiar ruchu z AI: zly adres.
    document.getElementById('trk-utm-base').value = 'not an address';
    buildUtm(); w.utm = document.getElementById('trk-utm-out').value;
    // Audio: wpis bez tematu i etykieta pola po transkrypcji.
    const zrodlo = document.getElementById('au-source'), skrypt = document.getElementById('au-script');
    const zz = zrodlo.value, zs = skrypt.innerHTML; zrodlo.value = ''; skrypt.innerHTML = '';
    w.audioTytuly = [audioHistTopic('transcription'), audioHistTopic('podcast')];
    zrodlo.value = zz; skrypt.innerHTML = zs;
    const typ = document.getElementById('au-type');
    typ.value = 'transcription'; audioSetType(); w.audioEtykieta = [tekst('#au-script-etykieta')];
    typ.value = 'podcast'; audioSetType(); w.audioEtykieta.push(tekst('#au-script-etykieta'));
    // Znacznik strony w bazie wiedzy (dokument dodany z adresu).
    docs.push({ name: 'example.com/offer', content: 'Offer text.', icon: '🔗', url: 'https://example.com/offer', words: 2, selected: false });
    renderDocs(); w.znacznikStrony = tekst('.kb-tag-url');
    docs.pop(); renderDocs();
    // Ekran braku klucza (wariant z kluczami w przegladarce): przycisk do Kluczy API, bez linii z pliku.
    document.getElementById('topic').value = 'Test topic';
    document.getElementById('use-web').checked = true;
    const zapasKlucza = API_KEY; API_KEY = 'WSTAW_TUTAJ_NOWY_KLUCZ_API';
    try { await generate(true); } finally { API_KEY = zapasKlucza; }
    const art = document.getElementById('article');
    w.brakKlucza = { tekst: jedna(art.textContent), kod: !!art.querySelector('code'), przycisk: jedna((art.querySelector('button[onclick="openKeysModal()"]') || {}).textContent) };
    // Audio: pusta odpowiedz przy ponownym generowaniu nie zostawia poprzedniego skryptu jako wyniku (uwaga z przegladu PR).
    typ.value = 'podcast'; audioSetType();
    skrypt.innerHTML = '<p>OLD SCRIPT</p>'; document.getElementById('au-result-wrap').style.display = 'block'; audioResultType = 'podcast';
    const zrodloAudio = zrodlo.value; zrodlo.value = 'Test topic';
    const zapasFetch = window.apiFetch;
    window.apiFetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: '  ' }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    try { await audioGenerate(document.createElement('button')); } finally { window.apiFetch = zapasFetch; zrodlo.value = zrodloAudio; }
    w.audioPusty = { wynik: getComputedStyle(document.getElementById('au-result-wrap')).display, skrypt: skrypt.innerHTML, typ: audioResultType,
      powiadomienie: [...document.querySelectorAll('.powiadomienie')].map((p) => jedna(p.textContent)).join(' | ') };
    return w;
  });

  for (const jezyk of ['en', 'pl']) {
    const { k, s, bledyJs } = await nowaStrona(b, jezyk, {});
    const w = await zbierz(s);
    const T = await s.evaluate((j) => I18N[j], jezyk);
    const J = jezyk.toUpperCase();
    wynik('Porzadki C (' + J + '): pusty skrypt audio chowa poprzedni wynik (zostaje w historii), powiadomienie audio-skrypt-pusty',
      w.audioPusty.wynik === 'none' && w.audioPusty.skrypt === '' && w.audioPusty.typ === null && w.audioPusty.powiadomienie.indexOf(T['audio-skrypt-pusty']) !== -1,
      JSON.stringify(w.audioPusty));
    const bezPolskich = (lista) => jezyk === 'pl' || !lista.some((x) => POLSKIE.test(x));
    wynik('Porzadki C (' + J + '): temat wbudowanego szablonu z klucza tpl-hybrid-topic',
      w.szablon === T['tpl-hybrid-topic'] && bezPolskich([w.szablon]), w.szablon);
    wynik('Porzadki C (' + J + '): pola CMS, Dodaj strone, slowa kluczowe, adres grafiki i pasek audio ze slownika',
      w.cms[0] === T['cms-url-label'] && w.cms[1] === T['cms-url-ph'] && w.cms[2] === T['wp-pass-label'] && w.cms[3] === T['cms-url-ph'] && w.cms[4] === T['url-ph']
        && w.kwTitle === T['ph-kw-title'] && w.grafikaAdres === T['img-url-etykieta']
        && w.audioPasek[0] === T['audio-pasek'] && w.audioPasek[1] === T['audio-pasek-pauza'] && w.audioPasek[2] === T['audio-pasek-pauza'] && w.audioPasek[3] === T['okno-zamknij']
        && bezPolskich([...w.cms, w.kwTitle, w.grafikaAdres, ...w.audioPasek]),
      JSON.stringify({ cms: w.cms, kw: w.kwTitle, grafika: w.grafikaAdres, audio: w.audioPasek }));
    wynik('Porzadki C (' + J + '): Dane marki - placeholdery ph-llms-* i pomoc pod obszarami dzialalnosci',
      w.marka[0] === T['ph-llms-name'] && w.marka[1] === T['ph-llms-url'] && w.marka[2] === T['ph-llms-lines'] && w.marka[3] === T['llms-h-lines'] && bezPolskich(w.marka),
      JSON.stringify(w.marka));
    const podsumowanie = T['vis-podsumowanie'].replace('{k}', 1).replace('{n}', 2).replace('{p}', '#2');
    wynik('Porzadki C (' + J + '): obecnosc marki w AI - pola i wynik z kluczy vis-* (bez pogrubien w zdaniu)',
      w.visPola[0] === T['vis-f-prompts-ph'] && w.visPola[1] === T['vis-f-prompts-pomoc'] && w.visPola[2] === T['vis-f-iter-pomoc']
        && w.vis.indexOf(T['vis-wskaznik']) !== -1 && w.vis.indexOf(podsumowanie) !== -1 && w.vis.indexOf(T['vis-konkurenci']) !== -1
        && w.vis.indexOf('(' + T['vis-powtorzenia'].replace('{k}', 2).replace('{n}', 3) + ', 67%)') !== -1
        && w.vis.indexOf(T['vis-polecani'] + ': ') !== -1 && w.vis.indexOf(T['vis-zrodla'] + ': ') !== -1 && w.visPogrubienia === 0
        && bezPolskich([w.visPola[1], w.visPola[2], w.vis]),
      JSON.stringify({ pola: w.visPola, wynik: w.vis.slice(0, 300), pogrubienia: w.visPogrubienia }));
    wynik('Porzadki C (' + J + '): opis marki w AI - naglowki i notka o pustej bazie z kluczy vis-*',
      [T['vis-zgodnosc'], T['vis-bez-bazy'], T['vis-bledy'], T['vis-pominiete'], T['vis-opis-ai']].every((x) => w.narracja.indexOf(x) !== -1) && bezPolskich([w.narracja]),
      w.narracja.slice(0, 300));
    const kolumny = ['rep-kol-konkurent', 'rep-kol-wzmianki', 'rep-kol-procent', 'rep-kol-zapytanie', 'rep-kol-obecnosc', 'rep-kol-pozycja', 'rep-kol-lider'].map((x) => T[x]);
    const powody = ['(' + T['rep-powod-brak'] + ')', '(' + T['rep-powod-niestabilny'].replace('{k}', 1).replace('{n}', 3) + ')', '(' + T['rep-powod-pozycja'].replace('{p}', '#' + w.pozycja) + ')'];
    wynik('Porzadki C (' + J + '): raport widocznosci - pusty stan, naglowki, kolumny, Tak/Nie, powody i metoda z kluczy rep-*',
      w.raportPusty === T['rep-pusto']
        && [T['rep-ostatni'] + ': ', T['vis-wskaznik'], T['rep-ustalenia'], T['rep-zmiana'] + ' (', ' ' + T['rep-pkt'], T['vis-konkurenci'], T['rep-wyniki-zapytan'], T['rep-priorytety'], T['rep-zalecenia'], T['rep-metodyka'].replace('{n}', 3)]
          .every((x) => w.raport.indexOf(x) !== -1)
        && JSON.stringify(w.raportKolumny) === JSON.stringify(kolumny)
        && JSON.stringify(w.raportTakNie) === JSON.stringify([T['odp-tak'], T['odp-nie'], T['odp-tak']])
        && JSON.stringify(w.raportPowody) === JSON.stringify(powody)
        && !/snapshot/i.test(w.raport) && (jezyk === 'pl' || !/\bTak\b/.test(w.raport)),
      JSON.stringify({ pusty: w.raportPusty, kolumny: w.raportKolumny, takNie: w.raportTakNie, powody: w.raportPowody, poczatek: w.raport.slice(0, 200) }));
    wynik('Porzadki C (' + J + '): Plan artykulu - brak luk, jednostka wyszukan i podpowiedz OpenSEO z kluczy',
      w.plan.indexOf(T['brief-gap-brak']) !== -1 && w.plan.indexOf('1200' + T['brief-kw-mies']) !== -1 && w.planTitle === T['brief-kw-openseo'],
      JSON.stringify({ plan: w.plan.slice(0, 200), title: w.planTitle }));
    wynik('Porzadki C (' + J + '): pomiar ruchu z AI - blad adresu z klucza trk-utm-blad', w.utm === T['trk-utm-blad'], w.utm);
    wynik('Porzadki C (' + J + '): audio - wpis bez tematu to "Bez tytulu", etykieta pola po transkrypcji, znacznik strony w bazie',
      w.audioTytuly[0] === T['audio-bez-tytulu'] && w.audioTytuly[1] === T['audio-bez-tytulu']
        && w.audioEtykieta[0] === T['audio-transkrypcja-etykieta'] && w.audioEtykieta[1] === T['audio-script'] && w.znacznikStrony === T['kb-tag-url'],
      JSON.stringify({ tytuly: w.audioTytuly, etykieta: w.audioEtykieta, znacznik: w.znacznikStrony }));
    wynik('Porzadki C (' + J + '): ekran braku klucza - zdania ze slownika, przycisk do Kluczy API, bez linii z pliku aplikacji',
      w.brakKlucza.tekst.indexOf(T['nokey-line1']) !== -1 && w.brakKlucza.tekst.indexOf(T['nokey-line2']) !== -1 && !w.brakKlucza.kod
        && w.brakKlucza.przycisk === T['konto-dodaj'] && bezPolskich([w.brakKlucza.tekst]),
      JSON.stringify(w.brakKlucza));
    wynik('Porzadki C (' + J + '): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'teksty-c-' + jezyk);
    await k.close();
  }
}

async function scenariuszRundaA(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const zap = [];
  s.on('request', (z) => {
    if (z.method() !== 'POST' || !/anthropic\.com/.test(z.url())) return;
    try { zap.push(JSON.parse(z.postData() || '{}')); } catch (e) { /* inne cialo */ }
  });
  const sys = (z) => String(z.system || '');
  const usr = (z) => { const m = (z.messages || [])[0]; return m ? (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)) : ''; };

  // 1. Reguly w promptach i funkcje pomocnicze. Brak funkcji daje pusty wynik, reszta sprawdzen idzie dalej.
  const f = await s.evaluate(() => {
    const styl = typeof stylPytanLuk === 'function' ? stylPytanLuk : () => '';
    const el = document.createElement('div');
    // 6 zdan po 10 slow, zdanie ze skrotem "np. NASA" (granica po "np." wypadalaby najblizej polowy), 6 zdan po 10 slow.
    const z10 = (n) => 'Zdanie numer ' + n + ' ma dokładnie dziesięć słów w tym akapicie.';
    const tekst = [1, 2, 3, 4, 5, 6].map(z10).join(' ') + ' Agencje kosmiczne, np. NASA, publikują dane z wielu misji otwarcie.'
      + ' ' + [7, 8, 9, 10, 11, 12].map(z10).join(' ');
    el.innerHTML = '<h2>Nagłówek</h2><p>' + tekst + '</p><p>Krótki akapit.</p>';
    const czesci = typeof podzielDlugieAkapity === 'function' ? podzielDlugieAkapity([...el.children], 80) : [...el.children];
    const slowa = (t) => t.trim().split(/\s+/).filter(Boolean).length;
    return {
      faktySiec: typeof blokFaktow === 'function' ? blokFaktow(true) : '',
      faktyBaza: typeof blokFaktow === 'function' ? blokFaktow(false) : '',
      ton: typeof blokTonu === 'function' ? blokTonu('Przyjazny') : '',
      uwagi: typeof regulaJezykaUwag === 'function' ? regulaJezykaUwag() : '',
      styl55: styl(5, 5), styl73: styl(7, 3), styl23: styl(2, 3),
      akapity: czesci.filter((x) => x.tagName === 'P').map((x) => ({ slow: slowa(x.textContent), koniec: x.textContent.trim().slice(-12) })),
      razem: czesci.map((x) => x.textContent).join(' ').replace(/\s+/g, ' ').trim() === ('Nagłówek ' + tekst + ' Krótki akapit.'),
      aeo: [typeof AEO_PYTANIA_MAX !== 'undefined' ? AEO_PYTANIA_MAX : null, typeof AEO_LISTA_MAX !== 'undefined' ? AEO_LISTA_MAX : null,
        typeof AEO_SLOW_AKAPITU !== 'undefined' ? AEO_SLOW_AKAPITU : null],
    };
  });
  wynik('Runda A: reguly faktow - "wedlug X" tylko ze zrodlem tego zdania, nazwane osoby, misje i badania tylko z przypisem, szukanie po angielsku',
    /"According to X" \("według X"\) may name only the source that supports that very sentence/.test(f.faktySiec) && /According to X/.test(f.faktyBaza)
      && /named person, mission, probe, study/.test(f.faktySiec) && /search in English as well/.test(f.faktySiec), f.faktySiec.slice(-300));
  wynik('Runda A: ton przyjazny bez formulek ("Pamiętaj", "Pewnie zastanawiasz się", "Wniosek jest prosty", "Masz w ręku")',
    /"Pamiętaj", "Pewnie zastanawiasz się", "Wniosek jest prosty", "Masz w ręku"/.test(f.ton) && /same formula to address the reader/.test(f.ton), f.ton.slice(-260));
  wynik('Runda A: uwagi ocen pelnym zdaniem do 100 znakow, bez srednika', /pełne zdania \(najwyżej 100 znaków\)/.test(f.uwagi) && /Nie używaj średnika/.test(f.uwagi), f.uwagi);
  wynik('Runda A: Luki - najwyzej 7 naglowkow-pytan (5 istniejacych + 5 nowych: 2 pytania, 3 stwierdzenia), limity wspolne z AEO',
    /Phrase exactly 2 of the new H2 headings as questions/.test(f.styl55) && /the other 3 as short statements/.test(f.styl55)
      && /Phrase every new H2 as a short statement/.test(f.styl73) && f.styl23 === 'Phrase each new H2 as a question, like most existing headings.'
      && f.aeo.join() === '7,7,80', JSON.stringify([f.styl55, f.styl73, f.styl23, f.aeo]));
  wynik('Runda A: akapit 130 slow dzielony na granicy zdan (do 80 slow, nie po "np."), tresc bez zmian',
    f.akapity.length === 3 && f.akapity.every((a) => a.slow <= 80) && f.akapity.every((a) => !/np\.$/.test(a.koniec)) && f.razem, JSON.stringify(f.akapity));

  // 2. Artykul z siecia przy Bazie z dokumentem spoza tematu (niezaznaczonym): Fakty porownuja z sieci.
  await s.evaluate(() => {
    docs.push({ name: 'Oferta biura rachunkowego', content: 'Księgowość dla małych firm. Odbiór dokumentów w 24 godziny.', icon: '📄', words: 9, added: new Date(), selected: false, url: null });
    document.getElementById('ctype').value = 'Artykuł SEO';
  });
  await generuj(s, 'Astrobiologia i misje kosmiczne', false);
  await krok('Runda A artykul', czekajNaKoniec(s));
  const zapOcenaGen = zap.filter((z) => /content SEO expert evaluating/.test(sys(z)) && /"issues"/.test(sys(z)));
  wynik('Runda A: ocena SEO po generowaniu - uwaga do 100 znakow, pelnym zdaniem, bez srednika',
    zapOcenaGen.length === 1 && /max 100 chars/.test(sys(zapOcenaGen[0])) && /Nie używaj średnika/.test(sys(zapOcenaGen[0])), zapOcenaGen.map((z) => sys(z).slice(0, 80)).join(' | '));
  const faktyOtworz = async () => {
    await s.evaluate(() => { const p = document.getElementById('fakty-panel'); if (p.style.display === 'block') p.style.display = 'none'; przelaczPanelFaktow(); });
    await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none'
      && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }).catch(() => {});
  };
  await faktyOtworz();
  const fk = await s.evaluate(() => {
    const w = document.getElementById('fakty-wynik');
    const brak = w.querySelector('.fakty-uwaga[data-rodzaj="brak"]');
    const btn = document.getElementById('fakty-popraw-btn');
    // Runda B: do poprawy takze "Z wiedzy AI" i ogolnik z fragmentem zrodla.
    const doPoprawy = (faktyWynik || []).filter((u) => ['liczba', 'model', 'ogolnik', 'brak', 'zakres', 'sprzecznosc', 'konflikt'].indexOf(u.rodzaj) !== -1 && (u.rodzaj !== 'ogolnik' || u.zrodlo));
    return {
      stan: faktyStan, tekst: w.innerText, stopka: (w.querySelector('.fakty-wzgledem-sieci') || {}).textContent || '',
      wzorStopki: _t('fakty-wzgledem-sieci-baza'), brakEtykieta: brak ? brak.firstElementChild.textContent.trim() : '',
      brakIkona: brak ? !!brak.querySelector('use[href="#i-scan-search"]') : false,
      przycisk: btn ? btn.textContent.trim() : '', ileDoPoprawy: doPoprawy.length,
      cytaty: doPoprawy.map((u) => String(u.cytat || '').replace(/\s+/g, ' ').trim()),
      artykul: (document.getElementById('article').innerText || '').replace(/\s+/g, ' '), wersji: versions.length,
    };
  });
  const zapFakty = zap.filter((z) => /You are a fact checker/.test(sys(z)));
  wynik('Runda A: Fakty - kategoria "Brak w źródłach" z ikona, w prompcie kategoria "brak" i zasada bez srednika',
    fk.brakEtykieta === 'Brak w źródłach' && fk.brakIkona && zapFakty.length >= 1 && /"brak"/.test(sys(zapFakty[0])) && /Never use a semicolon/.test(sys(zapFakty[0])),
    JSON.stringify({ etykieta: fk.brakEtykieta, ikona: fk.brakIkona, zapytan: zapFakty.length }));
  wynik('Runda A: Fakty - wyjasnienia bez srednika (model napisal "a; b")', fk.stan === 'gotowe' && fk.tekst.indexOf(';') === -1, fk.tekst.slice(0, 300));
  wynik('Runda A: Fakty - Baza z dokumentami bez pasujacych materialow: stopka mowi to wprost, nie "Baza jest pusta"',
    fk.stopka === fk.wzorStopki && !/pusta/.test(fk.stopka), fk.stopka);
  // Runda B: "Popraw wskazane zdania" - lista obejmuje tez ogolniki, ktorych nie usuwa, tylko uzupelnia ze zrodla.
  wynik('Runda A: Fakty - przycisk "Popraw wskazane zdania (N)" z liczba uwag do poprawy',
    fk.ileDoPoprawy >= 2 && fk.przycisk === 'Popraw wskazane zdania (' + fk.ileDoPoprawy + ')', JSON.stringify({ przycisk: fk.przycisk, n: fk.ileDoPoprawy }));

  const przedPoprawa = zap.length;
  await s.evaluate(() => { const btn = document.getElementById('fakty-popraw-btn'); if (btn) btn.click(); });
  await krok('Runda A poprawa zdan', s.waitForFunction(() => versions.some((v) => v.label.indexOf(_t('ver-fakty')) !== -1)
    && getComputedStyle(document.getElementById('fakty-loading')).display === 'none' && faktyStan === 'gotowe'
    && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }));
  const po = await s.evaluate(() => {
    const wpis = typeof wpisHistorii === 'function' ? wpisHistorii(biezacyHist) : null;
    return { artykul: (document.getElementById('article').innerText || '').replace(/\s+/g, ' '), wersje: versions.map((v) => v.label),
      zrodla: document.querySelectorAll('#article .zrodla-box li').length, historia: !!(wpis && wpis.html === htmlDoZapisu(document.getElementById('article'))) };
  });
  const zapPop = zap.slice(przedPoprawa).filter((z) => /^You are a fact-checking editor/.test(sys(z)));
  const zapFaktyPo = zap.slice(przedPoprawa).filter((z) => /You are a fact checker/.test(sys(z)));
  const usuniete = fk.cytaty.filter((c) => fk.artykul.indexOf(c) !== -1 && po.artykul.indexOf(c) === -1);
  wynik('Runda A: Popraw zdania - jedno zapytanie redaktora z lista uwag, bez nowych faktow (blokPrzepisywania), bez listy zrodel w tresci',
    zapPop.length === 1 && /YOU ARE REWRITING, NOT RESEARCHING/.test(sys(zapPop[0])) && /^FINDINGS \(fragments quoted from the article\):\n1\. "/.test(usr(zapPop[0]))
      && /ARTICLE \(HTML\):/.test(usr(zapPop[0])) && !/zrodla-box/.test(usr(zapPop[0])), JSON.stringify({ zapytan: zapPop.length, usr: zapPop.length ? usr(zapPop[0]).slice(0, 160) : '' }));
  wynik('Runda A: Popraw zdania - nowa wersja "Poprawione zdania", zdania z uwag znikaja, lista zrodel zostaje, wpis Historii zapisany, kontrola od nowa',
    po.wersje.some((l) => /Poprawione zdania/.test(l)) && usuniete.length >= 1 && po.zrodla > 0 && po.historia && zapFaktyPo.length === 1,
    JSON.stringify({ wersje: po.wersje, usuniete: usuniete.length, cytatow: fk.cytaty.length, zrodla: po.zrodla, historia: po.historia, kontroli: zapFaktyPo.length }));

  // 3. Oceny SEO i AIO: prompt panelu i siatka bezpieczenstwa na srednik przy wyswietlaniu.
  const przedSeo = zap.length;
  await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
  await krok('Runda A ocena SEO', s.waitForFunction(() => !!document.querySelector('#seo-content .seo-items'), null, { timeout: 15000 }));
  const zapSeo = zap.slice(przedSeo).filter((z) => /content SEO expert evaluating/.test(sys(z)) && /"items"/.test(sys(z)));
  const oceny = await s.evaluate(() => {
    showSeoResult({ score: 70, items: [{ ok: false, text: 'Brak liczby w 1. akapicie; wnioski z datami są' }] });
    const seo = document.querySelector('#seo-content .seo-item-text').textContent;
    showAioResult({ score: 60, items: [{ ok: true, text: 'Definicje są; brakuje liczby w akapicie' }] });
    const aio = document.querySelector('#aio-content .seo-item-text').textContent;
    renderGapResult({ score: 50, msg: 'Artykuł pokrywa część tematów; brakuje kilku wątków.', missing: [], present: [] });
    return { seo, aio, luki: document.getElementById('gap-msg').textContent };
  });
  wynik('Runda A: panel SEO - prompt z uwagami do 100 znakow pelnym zdaniem bez srednika',
    zapSeo.length === 1 && /max 100 chars/.test(sys(zapSeo[0])) && /Nie używaj średnika/.test(sys(zapSeo[0])), zapSeo.map((z) => sys(z).slice(-200)).join(' | '));
  wynik('Runda A: uwagi SEO, AIO i komunikat Luk bez srednika ("a; b" -> "a. B")',
    oceny.seo === 'Brak liczby w 1. akapicie. Wnioski z datami są' && oceny.aio === 'Definicje są. Brakuje liczby w akapicie'
      && oceny.luki === 'Artykuł pokrywa część tematów. Brakuje kilku wątków.', JSON.stringify(oceny));

  // 4. Jedna liczba slow: tabela i akapity bez odstepow miedzy znacznikami (jak w HTML z modelu).
  const liczby = await s.evaluate(() => {
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Europa Clipper</h1><p>Sonda leci do Jowisza.</p><p>Przelot obok Ziemi w grudniu.</p><h2>Etapy</h2>'
      + '<table><tr><th>Termin</th><th>Etap misji</th></tr><tr><td>2026</td><td>Asysta Ziemi</td></tr></table>';
    showArticleStats(art.innerHTML);
    serpData = { topics: ['etapy misji', 'cel misji'], phrases: ['europa clipper'], avgWords: 900, avgH2: 6, context: '' };
    renderSerpPanel(false);
    const wiersz = document.querySelector('#serp-stats .serp-por-wiersz');
    const liczba = (t) => Number(String(t || '').replace(/\D/g, ''));
    return { serp: wiersz ? liczba(wiersz.querySelectorAll('strong')[1].textContent) : -1, pasek: liczba(document.getElementById('stat-words').textContent),
      wspolna: typeof liczbaSlowArtykulu === 'function' ? liczbaSlowArtykulu(art) : -1 };
  });
  wynik('Runda A: liczba slow w SERP taka sama jak w pasku statystyk (tabela bez odstepow)', liczby.serp === liczby.pasek && liczby.pasek === liczby.wspolna && liczby.pasek === 18,
    JSON.stringify(liczby));

  // 5. Luki: artykul z 5 naglowkami-pytaniami i 5 nowych tematow. Prompt: 2 pytania, 5-7 punktow, akapity
  // ponizej 70 slow. Atrapa daje akapit ponad 80 slow - aplikacja dzieli go na granicy zdan.
  const przedLuk = zap.length;
  await s.evaluate(() => {
    const art = document.getElementById('article');
    const sekcja = (h) => '<h2>' + h + '</h2><p>Akapit sekcji o astrobiologii, z jednym zdaniem i kilkoma faktami ze źródeł.</p>';
    art.innerHTML = '<h1>Astrobiologia: jak szukamy życia poza Ziemią</h1><p>Astrobiologia bada, czy życie istnieje poza Ziemią. W 2026 roku trwa kilka misji.</p>'
      + ['Czym zajmuje się astrobiologia?', 'Dlaczego ekstremofile są ważne?', 'Co pokazały misje na Marsa?', 'Czy biosygnatury dowodzą życia?', 'Na co czekać w 2026 roku?'].map(sekcja).join('')
      + '<h2>Kluczowe wnioski</h2><ul><li>Pierwszy wniosek z 2026 roku.</li><li>Drugi wniosek.</li><li>Trzeci wniosek.</li><li>Czwarty wniosek.</li><li>Piąty wniosek.</li></ul>'
      + '<div class="meta-box"><div class="meta-label">Meta description (SEO)</div><p>Opis meta artykułu o astrobiologii.</p></div>';
    showArticleStats(art.innerHTML);
    kontekstArt.temat = 'Astrobiologia [atrapa:dlugi-akapit@luki-sekcje]';
    document.getElementById('use-web').checked = true;
    serpData = { topics: ['historia astrobiologii', 'panspermia', 'strefa zamieszkiwalna', 'badania w Polsce', 'pochodzenie życia'], phrases: [], avgWords: 900, avgH2: 6, context: '' };
    document.getElementById('gap-missing').innerHTML = _buildMissingHtml(serpData.topics);
    window.__rundaAWersji = versions.length;
    improveFromGaps();
  });
  await krok('Runda A poprawa z Luk', s.waitForFunction(() => versions.length > window.__rundaAWersji && !document.getElementById('gap-improve-btn').disabled, null, { timeout: 30000 }));
  const luki = await s.evaluate(() => {
    const art = document.getElementById('article');
    const akapity = [...art.querySelectorAll('p')].filter((p) => !p.closest('.meta-box')).map((p) => p.textContent.trim().split(/\s+/).length);
    return { akapity, np: [...art.querySelectorAll('p')].some((p) => /np\. NASA, publikują/.test(p.textContent)) };
  });
  const zapLuk = zap.slice(przedLuk).filter((z) => /Write ONLY the new HTML sections requested/.test(sys(z)));
  const uL = zapLuk.length ? usr(zapLuk[0]) : '';
  wynik('Runda A: Luki - prompt z 2 nowymi pytaniami (limit 7), 5-7 punktami wnioskow i akapitami ponizej 70 slow',
    zapLuk.length === 1 && /Phrase exactly 2 of the new H2 headings as questions/.test(uL) && /with 5 to 7 bullet points/.test(uL) && /Keep every paragraph under 70 words/.test(uL),
    uL.slice(-700));
  wynik('Runda A: Luki - zaden akapit po poprawie nie ma ponad 80 slow (dlugi akapit z modelu podzielony, "np. NASA" w calosci)',
    luki.akapity.length > 8 && Math.max(...luki.akapity) <= 80 && luki.np, JSON.stringify(luki));

  // 6. Linki: strona spoza tematu nie trafia na liste, odmiana slowa pasuje, bez dopasowan komunikat.
  const linki = await s.evaluate(() => {
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Astrobiologia</h1><p>Astrobiologii poświęcono wiele badań. Łazik Perseverance pobrał próbkę na Marsie.</p>'
      + '<p>Sonda Europa Clipper agencji NASA leci do Jowisza.</p>';
    const firma = { name: '🔗 Biuro rachunkowe - księgowość dla firm', url: 'https://www.example.com/pl/uslugi/ksiegowosc', content: 'Prowadzimy księgowość małych firm. Rozliczenia i deklaracje w całej Polsce.', icon: '🔗', words: 10, added: new Date(), selected: false };
    const nasa = { name: '🔗 Europa Clipper - NASA Science', url: 'https://science.nasa.gov/mission/europa-clipper/', content: 'Europa Clipper is a NASA mission to Jupiter.', icon: '🔗', words: 8, added: new Date(), selected: false };
    const astro = { name: '🔗 Astrobiologia w Polsce', url: 'https://astrobio.pl/', content: '', icon: '🔗', words: 0, added: new Date(), selected: false };
    const zapas = docs.slice();
    docs.length = 0; docs.push(firma, nasa, astro);
    buildLinkSuggestions();
    const nazwy = [...document.querySelectorAll('#links-list .link-sug-text strong')].map((x) => x.textContent);
    docs.length = 0; docs.push(firma);
    buildLinkSuggestions();
    // Porzadki tekstow (grupa B): pusty stan z tytulem i przyciskiem "Dodaj strone", komunikat w akapicie opisu.
    const sam = ((document.querySelector('#links-list .pusty-stan > p') || {}).textContent || '').trim();
    const calosc = document.getElementById('links-list').textContent.trim();
    docs.length = 0; zapas.forEach((d) => docs.push(d));
    return { nazwy, sam, calosc, wzor: _t('links-brak-dopasowan') };
  });
  wynik('Runda A: Linki - strona biura rachunkowego nie pasuje do artykulu o astrobiologii, strony NASA i astrobiologii tak (odmiana)',
    linki.nazwy.length === 2 && linki.nazwy.indexOf('Europa Clipper - NASA Science') !== -1 && linki.nazwy.indexOf('Astrobiologia w Polsce') !== -1
      && !linki.nazwy.some((n) => /Biuro rachunkowe/.test(n)), JSON.stringify(linki.nazwy));
  wynik('Runda A: Linki - bez pasujacych stron komunikat zamiast calej Bazy', linki.sam === linki.wzor && !/Biuro rachunkowe/.test(linki.calosc), linki.calosc);

  // 7. PDF: greka i symbole w krojach, znaki spoza krojow wypadaja, sigma w naglowku tabeli (Schibsted) z Literaty.
  await s.evaluate(() => new Promise((ok) => zaladujPdfMake(ok)));
  const pdf = await s.evaluate(() => {
    const el = document.createElement('div');
    el.innerHTML = '<h2>Sygnał 3σ z K2-18b</h2><p>Istotność 3σ, rozmiar 5 μm, próg ≥ 2 i ≤ 9, zmiana → wynik, 3‰. Кириллица Ж и 中文 znikają.</p>'
      + '<table><tr><th>Próg σ</th><th>Wartość</th></tr><tr><td>3σ</td><td>≈ 0,3%</td></tr></table>';
    const dd = dokumentPdf(trescPdf(el), 'Sygnał 3σ', 'opis', 'pl', wlasciwosciAI());
    const opisy = (window.pdfMake && window.pdfMake.znakiKrojow) || {};
    const pliki = { Literata: 'Literata-Regular.ttf', Schibsted: 'SchibstedGrotesk-SemiBold.ttf' };
    const zakres = (kroj) => { const z = opisy[pliki[kroj]]; if (!z) return null; const s = new Set();
      z.split(',').forEach((r) => { const [a, c] = r.split('-').map((x) => parseInt(x, 16)); for (let i = a; i <= (c || a); i++) s.add(i); }); return s; };
    const poza = [], teksty = [], literataWTh = [];
    const idz = (w, kroj, wTh) => {
      if (typeof w === 'string') {
        teksty.push(w);
        const z = zakres(kroj);
        for (const c of w) { const k = c.codePointAt(0); if (k !== 10 && (!z || !z.has(k))) poza.push(kroj + ':' + k.toString(16)); }
        return;
      }
      if (Array.isArray(w)) { w.forEach((x) => idz(x, kroj, wTh)); return; }
      if (!w || typeof w !== 'object') return;
      let kr = kroj;
      [].concat(w.style || []).forEach((st) => { if (dd.styles[st] && dd.styles[st].font) kr = dd.styles[st].font; });
      if (w.font) kr = w.font;
      const th = wTh || [].concat(w.style || []).indexOf('th') !== -1;
      if (th && w.font === 'Literata' && typeof w.text === 'string') literataWTh.push(w.text);
      if (w.text !== undefined && typeof w.text !== 'number') idz(w.text, kr, th);
      ['stack', 'ul', 'ol', 'columns'].forEach((p) => { if (w[p] !== undefined) idz(w[p], kr, th); });
      if (w.table && w.table.body) idz(w.table.body, kr, th);
    };
    idz(dd.content, (dd.defaultStyle && dd.defaultStyle.font) || 'Literata', false);
    const wszystko = teksty.join('|');
    return { poza: poza.slice(0, 12), opisy: Object.keys(opisy).length, literataWTh,
      greka: /3σ/.test(wszystko) && /5 μm/.test(wszystko) && /≥ 2 i ≤ 9/.test(wszystko) && /→/.test(wszystko) && /3‰/.test(wszystko) && /≈ 0,3%/.test(wszystko),
      obce: /[Ж中и]/.test(wszystko) };
  });
  wynik('Runda A: PDF - sigma, mikro, nierownosci, strzalka i promil zostaja, cyrylica i chinskie znaki wypadaja (zaden znak poza krojem)',
    pdf.opisy >= 2 && pdf.greka && !pdf.obce && !pdf.poza.length, JSON.stringify(pdf));
  wynik('Runda A: PDF - sigma w naglowku tabeli (Schibsted) jako odcinek Literaty', pdf.literataWTh.some((t) => /σ/.test(t)), JSON.stringify(pdf.literataWTh));

  wynik('Runda A: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'runda-a');
  await k.close();
}

// Runda B (2026-11-06, druga runda uwag agencji): kontrola faktow pyta, skad jest zdanie, nie tylko czy jest prawda.
// Kategoria "Z wiedzy AI" (pola formularza, kroki, wymagania bez zrodla), ogolnik tam, gdzie zrodlo podaje konkret
// (z fragmentem zrodla, ktory "Popraw wskazane zdania" wstawia w miejsce ogolnika), pochodzenie twierdzen (ze zrodel /
// z wiedzy modelu) i test w druga strone: fakty z Bazy, ktorych tekst nie uzyl, z "Dopisz do tekstu". Pisanie: wartosc
// ze zrodla zamiast ogolnika, listy pol i krokow tylko ze zrodel, ton zmienia funkcje zdan i plan sekcji, naglowki jako
// frazy bez marki (SALIENCE w tresci sekcji), Glos marki z funkcja zdan. Luki z tymi samymi regulami, oceny licza marke
// w tresci sekcji, AEO mowi o naglowkach z nazwa marki. Kazde sprawdzenie pada na main sprzed tej zmiany.
// Porzadki tekstow interfejsu (2026-11-07), grupa B: komunikaty z przyciskami, bledy w kodzie, przyciski usuwania.
async function scenariuszTekstyB(b) {
  // ── Wariant z kluczami w przegladarce, komputer ──
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const API = /api\.anthropic\.com/;
  const toasty = () => s.evaluate(() => [...document.querySelectorAll('.powiadomienie')].map((p) => ({
    tekst: ((p.querySelector('.powiadomienie-tekst') || {}).textContent || '').trim(),
    akcja: ((p.querySelector('.powiadomienie-akcja') || {}).textContent || '').trim(), klasa: p.className })));
  const bezToastow = () => s.evaluate(() => document.querySelectorAll('.powiadomienie').forEach((p) => p.remove()));
  const kliknijAkcje = async () => { await s.click('.powiadomienie .powiadomienie-akcja', { timeout: 3000 }).catch(() => {}); await s.waitForTimeout(250); };

  // 0. Przyciski usuwania dokumentu i slowa kluczowego mowia, co robia (byla etykieta "Zamknij").
  const usun = await s.evaluate(() => {
    addDoc('Cennik serwisu', 'Przegląd pompy ciepła trwa 90 minut i kosztuje 300 zł.', '📝');
    if (typeof syncMobileKbList === 'function') syncMobileKbList();
    keywords.push('pompa ciepła'); renderKws();
    const d = document.querySelector('#kb-list .kb-del'), m = document.querySelector('#kb-list-mobile .kb-del'), kw = document.querySelector('#kw-tags .kw-tag button');
    return { dok: d && d.getAttribute('aria-label'), dokTytul: d && d.title, mobilny: m && m.getAttribute('aria-label'), slowo: kw && kw.getAttribute('aria-label'),
      oczekiwane: [_t('kb-usun-dokument'), _t('kw-usun')] };
  });
  wynik('Teksty B: przyciski usuwania - "Usuń dokument" (lista na komputerze i telefonie) i "Usuń słowo kluczowe", nie "Zamknij"',
    usun.dok === usun.oczekiwane[0] && usun.dokTytul === usun.oczekiwane[0] && usun.mobilny === usun.oczekiwane[0] && usun.slowo === usun.oczekiwane[1], JSON.stringify(usun));

  // 49. Wspolny przycisk w powiadomieniu: dluzej na ekranie (bez przycisku "uwaga" znika po 6 s), klik wykonuje akcje i zamyka.
  await bezToastow();
  await s.evaluate(() => { window.__akcjaB = 0; pokazPowiadomienie('Test akcji', 'uwaga', 0, { etykieta: 'Zrób to', akcja: function () { window.__akcjaB++; } }); });
  await s.waitForTimeout(6800);
  const zAkcja = await toasty();
  await kliknijAkcje();
  const poKliku = await s.evaluate(() => ({ licznik: window.__akcjaB, zostalo: document.querySelectorAll('.powiadomienie').length }));
  wynik('Teksty B: powiadomienie z przyciskiem - dłużej niż 6 s na ekranie, klik wykonuje akcję i zamyka powiadomienie',
    zAkcja.length === 1 && zAkcja[0].akcja === 'Zrób to' && poKliku.licznik === 1 && poKliku.zostalo === 0, JSON.stringify({ zAkcja, poKliku }));

  // 1. Blad poprawy po Faktach: przedrostek ze spacja, pusta odpowiedz z wlasnym zdaniem (bylo "zdań.Nie udało się poprawić zdań.").
  await bezToastow();
  await s.route(API, (route) => {
    const z = route.request();
    if (z.method() === 'POST' && (z.postData() || '').indexOf('TEST-PUSTA-ODPOWIEDZ') !== -1) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: atrapa.CORS, body: JSON.stringify({ id: 'msg_pusta', type: 'message', role: 'assistant',
        model: 'atrapa', content: [{ type: 'text', text: '' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 1 } }) });
    }
    return route.fallback();
  });
  const pusta = await s.evaluate(async () => {
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Przegląd pompy ciepła</h1><h2>Ile trwa przegląd?</h2><p>Przegląd pompy ciepła trwa godzinę i kosztuje 300 zł.</p>';
    art.style.display = 'block';
    await redaktorPoFaktach({ btn: 'fakty-popraw-btn', ikona: 'pen-line', pracuje: 'fakty-poprawiam', napis: function () { return 'Popraw'; },
      system: 'TEST-PUSTA-ODPOWIEDZ', zadania: 'FINDINGS:\n1. "Przegląd pompy ciepła trwa godzinę."', wersja: 'ver-fakty', gotowe: 'fakty-poprawione', blad: 'fakty-poprawa-blad', ile: 1 });
    return { toast: [...document.querySelectorAll('.powiadomienie-tekst')].map((t) => t.textContent).join(' | '),
      oczekiwany: _t('fakty-poprawa-blad') + ' ' + _t('err-empty-response') };
  });
  await s.unroute(API);
  wynik('Teksty B: Fakty - błąd poprawy ze spacją po przedrostku i zdaniem o pustej odpowiedzi (bez "zdań.Nie")',
    pusta.toast === pusta.oczekiwany, JSON.stringify(pusta));

  // 2. Niedzialajacy link: pod nazwa zdanie ze slownika, kod HTTP tylko w podpowiedzi linku (takze stary zapis "HTTP 410").
  const link = await s.evaluate(() => {
    faktyDodatki = null;
    pokazWynikFaktow([{ rodzaj: 'link-martwy', cytat: 'https://example.com/oferta', powod: '', status: 404 },
      { rodzaj: 'link-martwy', cytat: 'https://example.com/stary', powod: 'HTTP 410' }], 'gotowe');
    return { uwagi: [...document.querySelectorAll('#fakty-wynik .fakty-uwaga[data-rodzaj="link-martwy"]')].map((u) => ({
      tekst: ((u.querySelector('.tekst-zwykly') || {}).textContent || '').trim(), tytul: ((u.querySelector('.fakty-adres a') || {}).title || '') })),
    oczekiwany: _t('fakty-powod-link-martwy') };
  });
  wynik('Teksty B: Fakty - niedziałający link bez "HTTP 404" w treści, kod w podpowiedzi linku',
    link.uwagi.length === 2 && link.uwagi.every((u) => u.tekst === link.oczekiwany) && / \(HTTP 404\)$/.test(link.uwagi[0].tytul) && / \(HTTP 410\)$/.test(link.uwagi[1].tytul),
    JSON.stringify(link));

  // 3. Ocena SEO z pamieci: wiersz "Ocena SEO (zapisana)" z przyciskiem w tresci panelu (naglowek w inspektorze ukryty).
  const seo = await s.evaluate(async () => {
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Pompa ciepła w domu</h1><h2>Ile kosztuje przegląd?</h2><p>Przegląd pompy ciepła trwa 90 minut i kosztuje 300 zł.</p>';
    art.style.display = 'block';
    seoCache = { articleHash: simpleHash(art.innerText || ''), result: { score: 64, items: [{ ok: true, text: 'Tytuł zawiera frazę' }] } };
    inspektorPokaz('seo');
    await new Promise((r) => setTimeout(r, 300));
    const w = document.querySelector('#seo-content .ocena-z-pamieci');
    const p = w && w.querySelector('button');
    const r = p ? p.getBoundingClientRect() : null;
    return { tekst: w ? w.textContent.replace(/\s+/g, ' ').trim() : '', widoczny: !!r && r.width > 0 && r.height > 0,
      oczekiwany: _t('seo-panel-title') + ' ' + _t('ocena-z-pamieci') + _t('msg-refresh') };
  });
  await s.click('#seo-content .ocena-z-pamieci button', { timeout: 3000 }).catch(() => {});
  await s.waitForTimeout(400);
  const seoPo = await s.evaluate(() => ({ otwarty: document.getElementById('seo-panel').classList.contains('show'), wiersz: !!document.querySelector('#seo-content .ocena-z-pamieci') }));
  wynik('Teksty B: ocena SEO z pamięci - "Ocena SEO (zapisana)" i widoczny przycisk "Oceń ponownie" w treści panelu, klik ocenia od nowa przy otwartym panelu',
    seo.tekst === seo.oczekiwany && seo.widoczny && seoPo.otwarty && !seoPo.wiersz, JSON.stringify({ seo, seoPo }));
  await s.evaluate(() => inspektorZamknij());

  // 4. Okno "brak zrodel": po zmianie jezyka tytul dalej mowi o niezaznaczonych dokumentach, przycisk zachowuje ikone.
  const zrodla = await s.evaluate(async () => {
    docs.forEach((d) => { d.selected = false; });
    document.getElementById('use-web').checked = false;
    document.getElementById('topic').value = 'Przegląd pompy ciepła';
    await generate();
    const pl = { tytul: document.getElementById('no-source-title').textContent, oczekiwany: _t('no-src-title-none') };
    ustawJezyk('en');
    const en = { tytul: document.getElementById('no-source-title').textContent, ikona: !!document.querySelector('#no-source-kb-btn svg'), oczekiwany: _t('no-src-title-none') };
    ustawJezyk('pl');
    closeNoSourceModal();
    docs.forEach((d) => { d.selected = true; });
    return { pl, en };
  });
  wynik('Teksty B: okno "brak źródeł" po zmianie języka mówi o niezaznaczonych dokumentach (nie "baza jest pusta"), przycisk z ikoną',
    zrodla.pl.tytul === zrodla.pl.oczekiwany && zrodla.en.tytul === zrodla.en.oczekiwany && zrodla.en.ikona, JSON.stringify(zrodla));

  // 5. Glos marki: kolejna analiza po bledzie pokazuje napis ladowania, nie stary blok bledu.
  const bv = await s.evaluate(() => {
    const l = document.getElementById('bv-loading');
    l.removeAttribute('data-i18n');
    l.innerHTML = '<div class="komunikat-bledu">Poprzedni błąd analizy</div>';
    document.getElementById('bv-articles').value = 'Piszemy prosto i konkretnie, z liczbami. '.repeat(20);
    analyzeBrandVoice();
    return { tekst: l.textContent.trim(), oczekiwany: _t('bv-loading') };
  });
  await s.waitForTimeout(800);
  await s.evaluate(() => { if (typeof closeBvModal === 'function') closeBvModal(); });
  wynik('Teksty B: Głos marki - kolejna analiza po błędzie pokazuje napis ładowania, nie stary błąd', bv.tekst === bv.oczekiwany, JSON.stringify(bv));

  // 6. MP3 i podcast przy glosie przegladarki: zdanie o silniku i przycisk "Zmien silnik".
  await bezToastow();
  const mp3 = await s.evaluate(() => {
    voiceCfg.engine = 'web';
    const b = document.createElement('button'); document.body.appendChild(b);
    ttsDownloadMp3(b);
    return { oczekiwany: _t('audio-mp3-silnik'), etykieta: _t('btn-zmien-silnik') };
  });
  const mp3T = await toasty();
  await kliknijAkcje();
  const mp3Okno = await s.evaluate(() => { const m = document.getElementById('voice-modal'); const d = getComputedStyle(m).display; if (typeof closeVoiceSettings === 'function') closeVoiceSettings(); voiceCfg.engine = 'openai'; return d; });
  wynik('Teksty B: MP3 przy głosie przeglądarki - zdanie o silniku (nie o kluczu OpenAI) i przycisk "Zmień silnik" otwiera ustawienia głosu',
    mp3T.length === 1 && mp3T[0].tekst === mp3.oczekiwany && mp3T[0].akcja === mp3.etykieta && mp3Okno === 'flex', JSON.stringify({ mp3T, mp3Okno }));
  await bezToastow();
  await s.evaluate(() => { openAudioPanel(); voiceCfg.audioEngine = 'web'; const b = document.createElement('button'); document.body.appendChild(b); audioDownload(b); });
  const auT = await toasty();
  await kliknijAkcje();
  const au = await s.evaluate(() => { const f = document.activeElement && document.activeElement.id; voiceCfg.audioEngine = 'eleven'; closeAudioPanel(); return { fokus: f, oczekiwany: _t('audio-mp3-silnik') }; });
  wynik('Teksty B: moduł Audio - pobranie MP3 przy głosie przeglądarki mówi o MP3, "Zmień silnik" przenosi do pola silnika',
    auT.length === 1 && auT[0].tekst === au.oczekiwany && au.fokus === 'au-engine', JSON.stringify({ auT, au }));

  // 11. Brak klucza: przycisk do kluczy (okno Klucze API) w powiadomieniu, w bloku, pod polem przerobki i w tematach demo.
  await bezToastow();
  const glos = await s.evaluate(async () => {
    const stary = voiceOAKey;
    voiceOAKey = function () { return ''; };
    try { await oaTTS('Test'); } catch (e) { /* 'no key' */ }
    voiceOAKey = stary;
    return { oczekiwany: _t('voice-no-key'), etykieta: _t('e1-podlacz') };
  });
  const glosT = await toasty();
  await kliknijAkcje();
  const okno = await s.evaluate(() => { const d = getComputedStyle(document.getElementById('keys-modal')).display; if (typeof closeKeysModal === 'function') closeKeysModal(); return d; });
  wynik('Teksty B: głos bez klucza OpenAI - powiadomienie z przyciskiem "Podłącz klucz", który otwiera okno Klucze API',
    glosT.length === 1 && glosT[0].tekst === glos.oczekiwany && glosT[0].akcja === glos.etykieta && okno !== 'none', JSON.stringify({ glosT, okno }));
  const bezKlucza = await s.evaluate(async () => {
    const stary = API_KEY;
    API_KEY = '';
    await runVisibility();
    const vis = document.getElementById('vis-results');
    const v = { tekst: vis.textContent.trim(), przycisk: ((vis.querySelector('button') || {}).textContent || '').trim() };
    vis.innerHTML = '';
    runRepurpose('linkedin');
    await new Promise((r) => setTimeout(r, 1100));
    const rp = ((document.getElementById('repurpose-klucz') || {}).textContent || '').trim();
    closeRepurposePanel();
    API_KEY = stary;
    propozycjeTematow = [{ temat: _t('tematy-demo-temat') + ' 1', dlaczego: _t('tematy-demo-dlaczego'), demo: true }];
    rysujPropozycje();
    const tematy = [...document.querySelectorAll('#tematy-wynik button')].map((x) => x.textContent.trim());
    propozycjeTematow = []; rysujPropozycje();
    return { v, rp, tematy, aiv: _t('aiv-no-key'), pelna: _t('btn-podlacz-klucz').replace('{DOSTAWCA}', 'Anthropic'), kopiuj: _t('tematy-kopiuj') };
  });
  wynik('Teksty B: bez klucza Anthropic - widoczność w AI ze zdaniem ze słownika i przyciskiem, przeróbka z przyciskiem pod polem, tematy demo bez "Kopiuj listę"',
    bezKlucza.v.tekst.indexOf(bezKlucza.aiv) === 0 && bezKlucza.v.przycisk === bezKlucza.pelna && bezKlucza.rp === bezKlucza.pelna
      && bezKlucza.tematy[0] === bezKlucza.pelna && bezKlucza.tematy.indexOf(bezKlucza.kopiuj) === -1, JSON.stringify(bezKlucza));

  // 12. "Wybierz pakiet" w bloku bledu dla konta, ktore moze kupic pakiet (nie tylko na wlasnych kluczach).
  const pakiet = await s.evaluate(() => {
    const stareO = window.otworzPakiet, stareM = window.mozeKupicPakiet;
    const e = new Error('limit'); e.pakiet = true; e.status = 402; e.zSerwera = true;
    window.otworzPakiet = function () {};
    window.mozeKupicPakiet = function () { return true; };
    const moze = blokBledu(e).indexOf(_t('btn-wybierz-pakiet')) !== -1;
    window.mozeKupicPakiet = function () { return false; };
    const nieMoze = blokBledu(e).indexOf(_t('btn-wybierz-pakiet')) !== -1;
    window.otworzPakiet = stareO; window.mozeKupicPakiet = stareM;
    return { moze, nieMoze };
  });
  wynik('Teksty B: limit pakietu - "Wybierz pakiet" w bloku błędu dla konta, które może kupić pakiet, bez przycisku dla pozostałych',
    pakiet.moze && !pakiet.nieMoze, JSON.stringify(pakiet));

  // 14. Pominiete sekcje w eksporcie: przycisk "Edytuj" w powiadomieniu wlacza edycje.
  await bezToastow();
  const eks = await s.evaluate(() => {
    if (editMode) toggleEdit();
    const art = document.getElementById('article');
    art.innerHTML = '<h1>Pompa ciepła</h1><h2>Serwis</h2><p data-brak="1">' + escapeHtml(tekstWJezyku('gap-brak-pokrycia', 'pl')) + '</p><h2>Koszty</h2><p>Przegląd kosztuje 300 zł.</p>';
    kopiaDoEksportu(art, 'docx');
    return _t('btn-edit');
  });
  const eksT = await toasty();
  await kliknijAkcje();
  const edycja = await s.evaluate(() => { const w = editMode; if (editMode) toggleEdit(); return w; });
  wynik('Teksty B: eksport z pominiętymi sekcjami - przycisk "Edytuj" w powiadomieniu włącza edycję',
    eksT.length === 1 && eksT[0].akcja === eks && edycja === true, JSON.stringify({ eksT, edycja }));

  // 15 i 61. Plik, ktorego nie da sie odczytac: "Wklej tekst" z nazwa pliku, blad odczytu bez surowego wyjatku.
  await bezToastow();
  await s.evaluate(() => processFile(new File(['slajdy'], 'Prezentacja oferty.pptx')));
  const pptxT = await toasty();
  await kliknijAkcje();
  const pptx = await s.evaluate(() => {
    const w = { okno: document.getElementById('text-modal').classList.contains('open'), nazwa: document.getElementById('m-name').value,
      fokus: document.activeElement && document.activeElement.id, etykieta: _t('btn-wklej-tekst') };
    closeTextModal();
    return w;
  });
  wynik('Teksty B: prezentacja - "Wklej tekst" w powiadomieniu otwiera okno tekstu z nazwą pliku',
    pptxT.length === 1 && pptxT[0].akcja === pptx.etykieta && pptx.okno && pptx.nazwa === 'Prezentacja oferty.pptx' && pptx.fokus === 'm-content', JSON.stringify({ pptxT, pptx }));
  await bezToastow();
  const plik = await s.evaluate(async () => {
    await processFile(new File(['to nie jest dokument docx'], 'Oferta.docx'));
    return { tekst: [...document.querySelectorAll('.powiadomienie-tekst')].map((t) => t.textContent).join(' | '), oczekiwany: _t('msg-plik-blad').replace('{name}', 'Oferta.docx') };
  });
  wynik('Teksty B: błąd odczytu pliku - zdanie z radą, bez surowego komunikatu wyjątku w nawiasie',
    plik.tekst === plik.oczekiwany && plik.tekst.indexOf('(') === -1, JSON.stringify(plik));

  // 15 i 41. Strona, ktorej nie da sie odczytac: blad zostaje (wczesniej znikal po 3 s), szczegoly zwiniete, "Wklej tekst".
  await s.route(API, (route) => {
    const z = route.request();
    if (z.method() === 'POST' && (z.postData() || '').indexOf('Fetch this page and then reply with the single word OK') !== -1) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: atrapa.CORS, body: JSON.stringify({ id: 'msg_fetch', type: 'message', role: 'assistant', model: 'atrapa',
        content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_fetch', input: { url: 'https://example.com/oferta' } },
          { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_allowed' } },
          { type: 'text', text: 'OK' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 1 } }) });
    }
    return route.fallback();
  });
  await s.evaluate(async () => { openUrlModal(); document.getElementById('u-url').value = 'https://example.com/oferta'; await saveUrl(); });
  await s.waitForTimeout(3600);
  const strona = await s.evaluate(() => ({ widac: getComputedStyle(document.getElementById('url-info')).display !== 'none', status: document.getElementById('url-status').textContent,
    szczegoly: ((document.querySelector('#url-info .url-blad-akcje details .tekst-pomoc') || {}).textContent || ''),
    przycisk: ((document.querySelector('#url-info .url-blad-akcje button') || {}).textContent || '').trim(),
    oczekiwany: _t('msg-blad-prefiks') + ' ' + _t('err-url-fetch') + ' ' + _t('err-fetch-blokada'), etykieta: _t('btn-wklej-tekst') }));
  await s.click('#url-info .url-blad-akcje button', { timeout: 3000 }).catch(() => {});
  await s.waitForTimeout(250);
  const wklej = await s.evaluate(() => {
    const w = { url: document.getElementById('url-modal').classList.contains('open'), tekst: document.getElementById('text-modal').classList.contains('open'),
      nazwa: document.getElementById('m-name').value, fokus: document.activeElement && document.activeElement.id };
    closeTextModal();
    if (document.getElementById('url-modal').classList.contains('open')) closeUrlModal();
    return w;
  });
  await s.unroute(API);
  wynik('Teksty B: strona, której nie da się odczytać - błąd zostaje dłużej niż 3 s, kod narzędzia w szczegółach, "Wklej tekst" otwiera okno tekstu z nazwą strony',
    strona.widac && strona.status === strona.oczekiwany && strona.szczegoly === 'url_not_allowed' && strona.przycisk === strona.etykieta
      && !wklej.url && wklej.tekst && wklej.nazwa === 'example.com/oferta' && wklej.fokus === 'm-content', JSON.stringify({ strona, wklej }));

  // 17 i 61. Bledy CMS: kod HTTP w szczegolach, w oknie publikacji przy zlym loginie przycisk do Integracji z CMS.
  const cms = await s.evaluate(() => {
    const d = document.createElement('div');
    d.innerHTML = htmlBleduCms(401, 'Sorry, you are not allowed to do that.', 'wp', true);
    const b401 = ((d.querySelector('button') || {}).textContent || '').trim();
    d.innerHTML = htmlBleduCms(418, '', 'wp');
    const s418 = d.querySelector('.stan-blad').textContent, det418 = ((d.querySelector('details .tekst-pomoc') || {}).textContent || ''), b418 = !!d.querySelector('button');
    d.innerHTML = htmlBleduCms(503, '', 'drupal', true);
    const s503 = d.querySelector('.stan-blad').textContent, b503 = !!d.querySelector('button');
    return { b401, s418, det418, b418, s503, b503, etykieta: _t('btn-ustawienia-cms') };
  });
  wynik('Teksty B: błędy CMS - kod HTTP w szczegółach technicznych, nie w zdaniu, w oknie publikacji przy złym loginie przycisk "Otwórz integrację z CMS"',
    cms.b401 === cms.etykieta && !/HTTP|418/.test(cms.s418) && cms.det418 === 'HTTP 418' && !cms.b418 && !/503/.test(cms.s503) && !cms.b503, JSON.stringify(cms));

  // 44. Pusty stan Luk: tytul, opis i "Wlacz analize" - zaznacza analize wynikow Google w briefie, bez generowania.
  const luki = await s.evaluate(() => {
    serpData = null; serpBlad = false;
    document.getElementById('use-serp').checked = false;
    const z = document.getElementById('brief-zaawansowane'); if (z) z.open = false;
    inspektorPokaz('luki');
    const n = document.getElementById('gap-no-serp');
    return { widac: getComputedStyle(n).display, tytul: ((n.querySelector('b') || {}).textContent || ''), opis: ((n.querySelector('p') || {}).textContent || ''),
      przycisk: ((n.querySelector('button') || {}).textContent || '').trim(), oczekiwane: [_t('gap-no-serp-tytul'), _t('gap-no-serp'), _t('gap-no-serp-btn')] };
  });
  await s.click('#gap-no-serp button', { timeout: 3000 }).catch(() => {});
  await s.waitForTimeout(300);
  const lukiPo = await s.evaluate(() => ({ serp: document.getElementById('use-serp').checked, zaaw: !!(document.getElementById('brief-zaawansowane') || {}).open,
    generuje: getComputedStyle(document.getElementById('spinner')).display !== 'none', fokus: document.activeElement && document.activeElement.id }));
  await s.evaluate(() => { document.getElementById('use-serp').checked = false; inspektorZamknij(); });
  wynik('Teksty B: pusty stan Luk - tytuł, opis i "Włącz analizę": zaznacza analizę wyników Google w briefie, bez generowania',
    luki.widac === 'flex' && luki.tytul === luki.oczekiwane[0] && luki.opis === luki.oczekiwane[1] && luki.przycisk === luki.oczekiwane[2]
      && lukiPo.serp && lukiPo.zaaw && !lukiPo.generuje && lukiPo.fokus === 'use-serp', JSON.stringify({ luki, lukiPo }));

  // 45. Pusty stan Linkow: tytul nad opisem, "Dodaj strone" przy braku stron firmy, bez przycisku przed artykulem.
  const linki = await s.evaluate(() => {
    const art = document.getElementById('article'), html = art.innerHTML;
    const stan = () => { const p = document.querySelector('#links-list .pusty-stan'); return p ? { tytul: ((p.querySelector('b') || {}).textContent || ''),
      opis: ((p.querySelector('p') || {}).textContent || ''), przycisk: ((p.querySelector('button') || {}).textContent || '').trim() } : null; };
    art.innerHTML = '';
    buildLinkSuggestions();
    const bezArt = stan();
    art.innerHTML = html;
    buildLinkSuggestions();
    const bezStron = stan();
    return { bezArt, bezStron, oczekiwane: [_t('links-pusty-tytul'), _t('msg-no-art-analyze'), _t('msg-no-urls'), _t('btn-add-page-txt')] };
  });
  wynik('Teksty B: pusty stan Linków - tytuł nad opisem, "Dodaj stronę" przy braku stron firmy, bez przycisku przed artykułem',
    !!linki.bezArt && linki.bezArt.tytul === linki.oczekiwane[0] && linki.bezArt.opis === linki.oczekiwane[1] && !linki.bezArt.przycisk
      && !!linki.bezStron && linki.bezStron.tytul === linki.oczekiwane[0] && linki.bezStron.opis === linki.oczekiwane[2] && linki.bezStron.przycisk === linki.oczekiwane[3],
    JSON.stringify(linki));

  // 60. Uciety artykul: rada takze w powiadomieniu (title odznaki na telefonie niewidoczny).
  await bezToastow();
  await generuj(s, 'Temat ucięty [atrapa:max-tokens@artykul]');
  await krok('Teksty B ucięty artykuł', czekajNaKoniec(s, 60000));
  const ucT = await toasty();
  const ucOcz = await s.evaluate(() => _t('msg-artykul-uciety'));
  wynik('Teksty B: ucięty artykuł - co zrobić, także w powiadomieniu typu uwaga', ucT.some((t) => t.tekst === ucOcz && /powiadomienie-uwaga/.test(t.klasa)), JSON.stringify(ucT));
  wynik('Teksty B: bez błędów JavaScript (wariant z kluczami)', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'teksty-b');
  await k.close();

  // 49. Telefon: przycisk powiadomienia w osobnym wierszu pod tekstem, z polem dotyku 44 px.
  const tel = await nowaStrona(b, 'pl', {}, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const uklad = await tel.s.evaluate(() => {
    pokazPowiadomienie(_t('msg-plik-pusty').replace('{name}', 'skan-umowy-serwisowej.pdf'), 'uwaga', 0, { etykieta: _t('btn-wklej-tekst'), akcja: function () {} });
    const p = document.querySelector('.powiadomienie'), t = p && p.querySelector('.powiadomienie-tekst'), a = p && p.querySelector('.powiadomienie-akcja');
    if (!a) return { mobilny: document.body.classList.contains('is-mobile'), brak: true };
    const rt = t.getBoundingClientRect(), ra = a.getBoundingClientRect(), rp = p.getBoundingClientRect();
    return { mobilny: document.body.classList.contains('is-mobile'), pod: ra.top >= rt.bottom - 1, wysokosc: Math.round(ra.height), tekstSzer: Math.round(rt.width),
      wRamce: ra.left >= rp.left && ra.right <= rp.right + 0.5, wyrownanie: Math.round(ra.left + parseFloat(getComputedStyle(a).paddingLeft) - rt.left) };
  });
  wynik('Teksty B: telefon - przycisk powiadomienia w osobnym wierszu pod tekstem (pole dotyku 44 px), tekst na całą szerokość, przycisk wyrównany do tekstu',
    uklad.mobilny && !uklad.brak && uklad.pod && uklad.wysokosc >= 44 && uklad.tekstSzer >= 250 && uklad.wRamce && Math.abs(uklad.wyrownanie) <= 2, JSON.stringify(uklad));
  if (bledow) await zrzut(tel.s, 'teksty-b-telefon');
  await tel.k.close();

  // ── Wariant z serwerem: usuniecie dokumentu z bazy na serwerze, konto bez subskrypcji ──
  const srv = await serwer();
  const px = await kontekstProxy(b);
  const sp = await zalogujProxy(px.k, srv.port, 'premium');
  const pytania = [];
  sp.on('dialog', (d) => pytania.push(d.message()));
  const dodany = await sp.evaluate(async () => {
    const o = await fetch('/api/baza', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ zakres: 'prywatna', nazwa: 'Cennik przeglądów', tresc: 'Przegląd pompy ciepła trwa 90 minut i kosztuje 300 zł. '.repeat(5) }) });
    await window.odswiezListeBazy();
    const d = (window._bazaSerwer || []).find((x) => x.nazwa === 'Cennik przeglądów');
    return { ok: o.ok, id: d && d.id, zakres: d && d.zakres };
  });
  await sp.route('**/api/baza/usun', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"blad testu"}' }));
  await sp.evaluate((d) => window.usunZBazySerwera(d.id, d.zakres), dodany);
  const bladUsun = await sp.evaluate(() => ({ toast: [...document.querySelectorAll('.powiadomienie-tekst')].map((t) => t.textContent).join(' | '), oczekiwany: _t('bazas-blad'),
    jest: (window._bazaSerwer || []).some((x) => x.nazwa === 'Cennik przeglądów') }));
  await sp.unroute('**/api/baza/usun');
  await sp.evaluate((d) => window.usunZBazySerwera(d.id, d.zakres), dodany);
  const poUsun = await sp.evaluate(() => (window._bazaSerwer || []).some((x) => x.nazwa === 'Cennik przeglądów'));
  wynik('Teksty B: baza na serwerze - usunięcie dopiero po pytaniu z nazwą dokumentu, błąd serwera z komunikatem, dokument zostaje',
    dodany.ok && !!dodany.id && pytania.length === 2 && pytania.every((q) => q.indexOf('Cennik przeglądów') !== -1) && bladUsun.toast.indexOf(bladUsun.oczekiwany) !== -1
      && bladUsun.jest && !poUsun, JSON.stringify({ dodany, pytania, bladUsun, poUsun }));
  await sp.route('**/api/platnosci/panel', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'brak subskrypcji', kod: 'brak-subskrypcji' }) }));
  const sub = await sp.evaluate(async () => {
    document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
    window.STAN_KONTA = Object.assign({}, window.STAN_KONTA || {}, { platnosci: Object.assign({}, (window.STAN_KONTA || {}).platnosci || {}, { wlaczone: true, mozeKupic: true, sprzedaz: true }) });
    window.otworzPanelPlatnosci();
    await new Promise((r) => setTimeout(r, 600));
    const p = document.querySelector('.powiadomienie');
    return { tekst: p ? p.querySelector('.powiadomienie-tekst').textContent : '', akcja: ((p && p.querySelector('.powiadomienie-akcja')) || {}).textContent || '',
      oczekiwany: _t('zakup-bl-brak-subskrypcji'), etykieta: _t('btn-wybierz-pakiet') };
  });
  await sp.unroute('**/api/platnosci/panel');
  wynik('Teksty B: konto bez subskrypcji - powiadomienie z przyciskiem "Wybierz pakiet"', sub.tekst === sub.oczekiwany && sub.akcja === sub.etykieta, JSON.stringify(sub));
  wynik('Teksty B: bez błędów JavaScript (wariant z serwerem)', !px.bledyJs.length, px.bledyJs.join(' | '));
  if (bledow) await zrzut(sp, 'teksty-b-serwer');
  await px.k.close();
}

async function scenariuszRundaB(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const zap = [];
  s.on('request', (z) => {
    if (z.method() !== 'POST' || !/anthropic\.com/.test(z.url())) return;
    try { zap.push(JSON.parse(z.postData() || '{}')); } catch (e) { /* inne cialo */ }
  });
  const sys = (z) => String((z && z.system) || '');
  const usr = (z) => { const m = ((z && z.messages) || [])[0]; return m ? (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)) : ''; };
  const jedna = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const pisze = (z) => /You are an expert content strategist|You are an SEO and content writer/.test(sys(z));
  const MARKA = 'TermoTest';
  // Baza: warunki serwisu z konkretnymi wartosciami (zadne zdanie nie pada w artykule atrapy).
  const BAZA = 'Przegląd pompy ciepła po sezonie trwa 90 minut i obejmuje sprawdzenie ciśnienia czynnika. '
    + 'Zgłoszenie przeglądu wymaga numeru seryjnego urządzenia i daty montażu. '
    + 'Jednostka zewnętrzna musi stać co najmniej 30 cm od ściany. '
    + 'Gwarancja obejmuje 5 lat pod warunkiem corocznego przeglądu. '
    + 'Serwis odpowiada na zgłoszenie w ciągu 2 dni roboczych.';
  await s.evaluate((marka) => { try { magazyn.setItem('cai-llms', JSON.stringify({ name: marka })); } catch (e) { /* bez magazynu */ } }, MARKA);

  // 1. Reguly pisania (funkcje promptu). Brak funkcji daje pusty tekst - sprawdzenie pada, reszta idzie dalej.
  const f = await s.evaluate((marka) => {
    const tony = ['Profesjonalny', 'Ekspercki', 'Przyjazny', 'Neutralny'];
    const rz = (o) => typeof blokRzetelnosci === 'function' ? blokRzetelnosci(Object.assign({ ton: 'Przyjazny', odbiorca: '', uzupelnia: false, frazy: [] }, o)) : '';
    return {
      konkret: typeof blokKonkretu === 'function' ? blokKonkretu() : '',
      fakty: typeof blokFaktow === 'function' ? blokFaktow(false) : '',
      tony: tony.map((t) => typeof blokTonu === 'function' ? blokTonu(t) : ''),
      plany: tony.map((t) => typeof blokPlanuTonu === 'function' ? blokPlanuTonu(t) : ''),
      naglowki: typeof blokNaglowkow === 'function' ? blokNaglowkow(['serwis pomp ciepła']) : '',
      naglowkiZMarka: typeof blokNaglowkow === 'function' ? blokNaglowkow(['serwis ' + marka.toLowerCase()]) : '',
      artykul: rz({}), prasowa: rz({ prasowa: true }),
      przepisywanie: typeof blokPrzepisywania === 'function' ? blokPrzepisywania() : '',
    };
  }, MARKA);
  wynik('Runda B: regula konkretu - wartosc ze zrodla zamiast ogolnika ("limity są inne"), przeglad zrodel przed koncem, zadnej wartosci spoza zrodel',
    /CONCRETE VALUES FROM THE SOURCES/.test(f.konkret) && /"limity są inne"/.test(f.konkret) && /scan the sources for limits, conditions and requirements/.test(f.konkret)
      && /never licenses a value the sources do not give/.test(f.konkret) && !!f.konkret && f.artykul.indexOf(f.konkret) !== -1, f.konkret.slice(0, 160));
  wynik('Runda B: listy pol, dokumentow i krokow tylko ze zrodel (formularz bez pol, ktore formularze "zwykle maja")',
    /Never complete a form, a checklist or a procedure/.test(f.fakty), f.fakty.slice(-240));
  const rozne = (a) => a.every((x, i) => !!x && a.every((y, j) => i === j || x !== y));
  wynik('Runda B: kazdy z 4 tonow ma wlasna funkcje zdan (rady, oceny, wyjasnienia zamiast samych parametrow) i wlasny plan sekcji',
    rozne(f.tony) && f.tony.every((t) => /TONE ALSO CHANGES WHAT THE SENTENCES DO/.test(t) && /reads like a product sheet/.test(t) && /never add a fact, a figure or a superlative/.test(t))
      && rozne(f.plany) && f.plany.every((p) => /TONE ALSO DECIDES THE PLAN OF THE ARTICLE/.test(p) && /Do not fall back on the generic sequence/.test(p))
      && /At least four sentences in ten speak to the reader's own situation/.test(f.tony[2]) && /decision guide/.test(f.plany[0])
      && /from mechanism to practice/.test(f.plany[1]) && /reference/.test(f.plany[3]),
    JSON.stringify(f.plany.map((p) => p.slice(44, 110))));
  wynik('Runda B: naglowki jako frazy wyszukiwania, nazwa marki z konfiguracji poza H2 i H3, chyba ze frazy kluczowe ja zawieraja',
    /HEADINGS ARE SEARCH QUERIES/.test(f.naglowki) && f.naglowki.indexOf('That includes "' + MARKA + '"') !== -1
      && /HEADINGS ARE SEARCH QUERIES/.test(f.naglowkiZMarka) && f.naglowkiZMarka.indexOf('That includes "') === -1, f.naglowki.slice(0, 160));
  wynik('Runda B: artykul dostaje naglowki bez marki i plan tonu, informacja prasowa nie (ma swoje: tytul wiadomosci, "O firmie")',
    /HEADINGS ARE SEARCH QUERIES/.test(f.artykul) && /TONE ALSO DECIDES THE PLAN/.test(f.artykul)
      && !!f.prasowa && !/HEADINGS ARE SEARCH QUERIES/.test(f.prasowa) && !/TONE ALSO DECIDES THE PLAN/.test(f.prasowa) && /TONE ALSO CHANGES WHAT THE SENTENCES DO/.test(f.prasowa),
    JSON.stringify({ artykul: f.artykul.length, prasowa: f.prasowa.length }));
  wynik('Runda B: poprawki (samokorekta, poprawa po ocenie) nie przenosza marki do naglowka',
    /Never move a brand, company or product-line name into a heading unless the keywords contain it/.test(f.przepisywanie), f.przepisywanie.slice(-240));

  // 2. Pochodzenie i fakty niewykorzystane z odpowiedzi modelu: liczby zgodne z lista, smieci odrzucone.
  const d = await s.evaluate(() => {
    if (typeof dodatkiFaktow !== 'function') return null;
    const u = (r) => ({ rodzaj: r, cytat: 'x', powod: 'y' });
    // lista ucieta na 12: 3 uwagi bez pokrycia, reszta sprzecznosci (nie mowia o pochodzeniu)
    const pelna = Array.from({ length: 12 }, (_, i) => u(i < 3 ? 'model' : 'sprzecznosc'));
    return {
      krotka: dodatkiFaktow({ pochodzenie: { zrodla: 20, model: 9 } }, [u('model'), u('liczba'), u('zakres'), u('ogolnik')], true).pochodzenie,
      pelna: dodatkiFaktow({ pochodzenie: { zrodla: 30, model: 7 } }, pelna, true).pochodzenie,
      zaMalo: dodatkiFaktow({ pochodzenie: { zrodla: 30, model: 1 } }, pelna, true).pochodzenie,
      smieci: dodatkiFaktow({ pochodzenie: { zrodla: '-3', model: 'abc' }, niewykorzystane: 'x' }, [], true),
      bezDrugiej: dodatkiFaktow({ niewykorzystane: [{ fakt: 'A', zrodlo: 'B', gdzie: 'C' }] }, [], false).niewykorzystane.length,
      zDruga: dodatkiFaktow({ niewykorzystane: [{ fakt: ' A \n b ', zrodlo: 'B', gdzie: 'C' }, { fakt: '' }, null, { fakt: 'F3' }, { fakt: 'F4' }, { fakt: 'F5' }, { fakt: 'F6' }, { fakt: 'F7' }] }, [], true).niewykorzystane,
    };
  });
  // "zakres" (twierdzenie szersze niz zrodlo) tez bez pokrycia: rozszerzenia zrodlo nie podaje. Ogolnik jest ze zrodla.
  wynik('Runda B: pochodzenie twierdzen - pelna lista mowi, ile jest z wiedzy modelu (liczba, model, brak, zakres); tylko lista ucieta na 12 bierze wieksza liczbe modelu',
    !!d && JSON.stringify(d.krotka) === '{"zrodla":20,"model":3}' && JSON.stringify(d.pelna) === '{"zrodla":30,"model":7}' && JSON.stringify(d.zaMalo) === '{"zrodla":30,"model":3}'
      && d.smieci.pochodzenie === null && d.smieci.niewykorzystane.length === 0,
    JSON.stringify(d));
  wynik('Runda B: fakty niewykorzystane - tylko przy Bazie (test w druga strone), najwyzej 5, bez pustych, tekst w jednym wierszu',
    !!d && d.bezDrugiej === 0 && d.zDruga.length === 5 && d.zDruga[0].fakt === 'A b' && d.zDruga[0].zrodlo === 'B' && d.zDruga[0].gdzie === 'C' && d.zDruga[4].fakt === 'F6',
    JSON.stringify(d && d.zDruga));

  const faktyOtworz = async () => {
    await s.evaluate(() => { const p = document.getElementById('fakty-panel'); if (p.style.display === 'block') p.style.display = 'none'; przelaczPanelFaktow(); });
    await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none'
      && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }).catch(() => {});
  };

  // 3. Artykul A: hybryda, ton przyjazny, Glos marki sprzed zmiany (bez funkcji zdan), bez Bazy (strony z sieci).
  await s.evaluate(() => {
    brandVoiceProfile = { summary: 'Krótko i rzeczowo.', style: 'Pisz krótkimi zdaniami.' };
    document.getElementById('ctype').value = 'Hybryda SEO + AIO';
    document.getElementById('tone').selectedIndex = 2;
  });
  const przedA = zap.length;
  await generuj(s, 'Serwis pompy ciepła po sezonie grzewczym', false);
  await krok('Runda B artykul A', czekajNaKoniec(s));
  const zapA = zap.slice(przedA).filter(pisze);
  const pA = zapA.length ? sys(zapA[0]) : '';
  wynik('Runda B: prompt artykulu (hybryda) - marka w tresci kazdej sekcji, nie w naglowku, FANOUT jako katy (nie lista sekcji), regula konkretu',
    zapA.length === 1 && /SALIENCE: Mention the main brand\/product by exact name in the text of every H2 section/.test(pA)
      && !/at least once in every H2 section \(not just in the headline\)/.test(pA) && pA.indexOf('That includes "' + MARKA + '"') !== -1
      && /NOT a list of sections or their order: the plan of the article follows the TONE/.test(pA) && /CONCRETE VALUES FROM THE SOURCES/.test(pA),
    JSON.stringify({ zapytan: zapA.length, salience: (pA.match(/SALIENCE:[^\n]{0,110}/) || [''])[0] }));
  wynik('Runda B: prompt artykulu - ton przyjazny z funkcja zdan i planem od sytuacji czytelnika',
    /At least four sentences in ten speak to the reader's own situation/.test(pA) && /around the reader's situation/.test(pA), pA.slice(-400));
  wynik('Runda B: Glos marki sprzed zmiany (profil bez funkcji zdan) dziala jak dotad',
    pA.indexOf('BRAND VOICE - apply this style: Pisz krótkimi zdaniami.') !== -1 && pA.indexOf('BRAND VOICE - what the sentences do') === -1, '');
  const przedFA = zap.length;
  await faktyOtworz();
  const zFA = zap.slice(przedFA).filter((z) => /You are a fact checker/.test(sys(z)));
  const fa = await s.evaluate(() => ({ stan: faktyStan, model: !!document.querySelector('#fakty-wynik .fakty-uwaga[data-rodzaj="model"]'),
    poch: !!document.querySelector('#fakty-wynik .fakty-pochodzenie'), niewyk: !!document.querySelector('#fakty-wynik .fakty-niewyk') }));
  wynik('Runda B: Fakty bez Bazy (same strony z sieci) - "Z wiedzy AI" i pochodzenie sa, testu w druga strone nie ma (fragmenty stron to nie cale zrodlo)',
    zFA.length === 1 && /"model"/.test(sys(zFA[0])) && /"pochodzenie"/.test(sys(zFA[0])) && !/"niewykorzystane"/.test(sys(zFA[0])) && !/ARTICLE SECTIONS/.test(usr(zFA[0]))
      && fa.stan === 'gotowe' && fa.model && fa.poch && !fa.niewyk, JSON.stringify(Object.assign({ zapytan: zFA.length }, fa)));

  // 4. Glos marki z probek: profil opisuje tez, co robia zdania.
  const przedBv = zap.length;
  const bv = await s.evaluate(async () => {
    brandVoiceProfile = null;
    openBvModal();
    document.getElementById('bv-articles').value = 'Pompa ciepła to decyzja na lata, więc najpierw mówimy, kiedy się opłaca, a kiedy nie. '
      + 'Przy starym domu radzimy zacząć od audytu. Montaż trwa dwa dni.';
    document.querySelector('#bv-input-area button[onclick="analyzeBrandVoice()"]').click();
    for (let i = 0; i < 80 && !brandVoiceProfile; i++) await new Promise((r) => setTimeout(r, 250));
    return brandVoiceProfile ? { funkcja: brandVoiceProfile.funkcja || '', zapisany: /funkcja/.test(magazyn.getItem('cai-bv') || '') } : null;
  });
  const zBv = zap.slice(przedBv).filter((z) => /You are a brand strategist/.test(sys(z)));
  wynik('Runda B: Glos marki - analiza probek opisuje tez, co robia zdania (rada, ocena, opis), profil zapisany z funkcja zdan',
    zBv.length === 1 && /"funkcja"/.test(sys(zBv[0])) && /what the sentences in the samples DO/.test(sys(zBv[0])) && zBv[0].max_tokens >= 900
      && !!bv && !!bv.funkcja && bv.zapisany, JSON.stringify({ zapytan: zBv.length, bv }));

  // 5. Artykul B: Artykul SEO, ton ekspercki, Baza z warunkami serwisu.
  await s.evaluate((baza) => {
    docs.push({ name: 'Serwis pomp ciepła - warunki', content: baza, icon: '📄', words: 52, added: new Date(), selected: true, url: null });
    document.getElementById('ctype').value = 'Artykuł SEO';
    document.getElementById('tone').selectedIndex = 1;
  }, BAZA);
  const przedB = zap.length;
  await generuj(s, 'Przegląd pompy ciepła krok po kroku', false);
  await krok('Runda B artykul B', czekajNaKoniec(s));
  const zapB = zap.slice(przedB).filter(pisze);
  const pB = zapB.length ? sys(zapB[0]) : '';
  wynik('Runda B: prompt artykulu (SEO) - marka w tresci sekcji, ton ekspercki z planem od mechanizmu, inny plan niz w tonie przyjaznym',
    zapB.length === 1 && /SALIENCE: Mention the main brand by exact name in the text of every H2 section, not in the H2 or H3 headings themselves/.test(pB)
      && !/at least once per H2 section\./.test(pB) && /from mechanism to practice/.test(pB) && !/around the reader's situation/.test(pB) && /around the reader's situation/.test(pA),
    JSON.stringify({ zapytan: zapB.length, salience: (pB.match(/SALIENCE:[^\n]{0,110}/) || [''])[0] }));
  wynik('Runda B: Glos marki z funkcja zdan trafia do promptu artykulu',
    !!bv && !!bv.funkcja && pB.indexOf('BRAND VOICE - what the sentences do (match this, not only the wording): ' + bv.funkcja) !== -1, '');

  // 6. Fakty z Baza: pochodzenie, "Z wiedzy AI", ogolnik z fragmentem zrodla, fakty niewykorzystane.
  const przedFB = zap.length;
  await faktyOtworz();
  const zFB = zap.slice(przedFB).filter((z) => /You are a fact checker/.test(sys(z)));
  const zfs = sys(zFB[0]), zfu = usr(zFB[0]);
  const fb = await s.evaluate(() => {
    const w = document.getElementById('fakty-wynik');
    const model = w.querySelector('.fakty-uwaga[data-rodzaj="model"]'), ogolnik = w.querySelector('.fakty-uwaga[data-rodzaj="ogolnik"]');
    const poch = w.querySelector('.fakty-pochodzenie');
    const pasek = poch && poch.querySelector('.fakty-poch-pasek');
    const lista = Array.isArray(faktyWynik) ? faktyWynik : [];
    const tekst = w.textContent;
    return {
      stan: faktyStan,
      naglowki: [...document.querySelectorAll('#article h2, #article h3')].filter((h) => !h.closest('.zrodla-box, .meta-box')).map((h) => h.textContent.replace(/\s+/g, ' ').trim()),
      model: model ? { etykieta: model.firstElementChild.textContent.trim(), ikona: !!model.querySelector('use[href="#i-bot"]') } : null,
      ogolnik: ogolnik ? { etykieta: ogolnik.firstElementChild.textContent.trim(), ikona: !!ogolnik.querySelector('use[href="#i-target"]'),
        zrodlo: ((ogolnik.querySelector('.fakty-w-zrodle') || {}).textContent || '').trim() } : null,
      poch: poch ? { tytul: ((poch.querySelector('.fakty-poch-tytul') || {}).textContent || '').trim(), legenda: [...poch.querySelectorAll('.fakty-poch-poz')].map((x) => x.textContent.trim()),
        czesci: [...poch.querySelectorAll('.fakty-poch-pasek > span')].map((x) => ({ klasa: x.className, grow: Number(getComputedStyle(x).flexGrow), szer: Math.round(x.getBoundingClientRect().width) })),
        aria: pasek ? (pasek.getAttribute('role') + '|' + pasek.getAttribute('aria-label')) : '',
        przedLista: tekst.indexOf('Skąd pochodzą informacje') !== -1 && tekst.indexOf('Skąd pochodzą informacje') < tekst.indexOf('Do sprawdzenia:') } : null,
      bezPokrycia: lista.filter((u) => ['liczba', 'model', 'brak', 'zakres'].indexOf(u.rodzaj) !== -1).length,
      doPoprawy: lista.filter((u) => ['liczba', 'model', 'ogolnik', 'brak', 'zakres', 'sprzecznosc', 'konflikt'].indexOf(u.rodzaj) !== -1 && String(u.cytat || '').trim() && (u.rodzaj !== 'ogolnik' || u.zrodlo)).length,
      tytulNiewyk: ((w.querySelector('.fakty-niewyk > .panel-podtytul') || {}).textContent || '').trim(),
      pozycje: [...w.querySelectorAll('.fakty-niewyk-item')].map((p) => ({ fakt: ((p.querySelector('.fakty-niewyk-fakt') || {}).textContent || '').trim(),
        zrodlo: ((p.querySelector('.fakty-niewyk-zrodlo') || {}).textContent || '').trim(), gdzie: ((p.querySelector('.fakty-niewyk-gdzie') || {}).textContent || '').trim(),
        zaznaczony: !!(p.querySelector('input[type=checkbox]') || {}).checked })),
      dopisz: ((document.getElementById('fakty-dopisz-btn') || {}).textContent || '').trim(),
      popraw: ((document.getElementById('fakty-popraw-btn') || {}).textContent || '').trim(),
      cytatOgolnika: ((lista.find((u) => u.rodzaj === 'ogolnik') || {}).cytat) || '',
      cytatModelu: ((lista.find((u) => u.rodzaj === 'model') || {}).cytat) || '',
    };
  });
  wynik('Runda B: prompt kontroli - pytanie o pochodzenie, kategorie "model" (pola formularza, kroki) i "ogolnik", pochodzenie, test w druga strone, bez furtki dla zdan bez liczb',
    zFB.length === 1 && /Check WHERE every statement comes from/.test(zfs) && /"model" {5}- a specific statement about what the article describes/.test(zfs)
      && /a form and its fields/.test(zfs) && /"ogolnik" {3}- a vague phrase where a source states the concrete value/.test(zfs)
      && /"pochodzenie":\{"zrodla":0,"model":0\}/.test(zfs) && /"niewykorzystane":\[\{"fakt"/.test(zfs) && /in these (eight|nine) categories/.test(zfs)
      && !/Common-knowledge statements with no figures are not findings/.test(zfs) && zFB[0].max_tokens === 11000,
    JSON.stringify({ zapytan: zFB.length, max: zFB.length ? zFB[0].max_tokens : 0 }));
  const sekcjeZap = ((zfu.split('ARTICLE SECTIONS (the headings of the article, in order):\n')[1] || '').split('\n\n---\n\n')[0] || '').split('\n').map((l) => l.replace(/^- /, ''));
  wynik('Runda B: kontrola dostaje naglowki sekcji artykulu (przed ARTICLE:), zeby fakt z Bazy wskazal, gdzie pasuje',
    fb.naglowki.length >= 3 && JSON.stringify(sekcjeZap) === JSON.stringify(fb.naglowki) && zfu.indexOf('\n\n---\n\nARTICLE SECTIONS') !== -1
      && zfu.indexOf('\n\n---\n\nARTICLE SECTIONS') < zfu.indexOf('\n\n---\n\nARTICLE:\n'), JSON.stringify({ zap: sekcjeZap.slice(0, 3), art: fb.naglowki.slice(0, 3) }));
  wynik('Runda B: Fakty - kategoria "Z wiedzy AI" z ikona modelu', fb.stan === 'gotowe' && !!fb.model && fb.model.etykieta === 'Z wiedzy AI' && fb.model.ikona, JSON.stringify(fb.model));
  wynik('Runda B: Fakty - "Ogólnik zamiast konkretu ze źródła" z fragmentem zrodla, ktory podaje wartosc',
    !!fb.ogolnik && fb.ogolnik.etykieta === 'Ogólnik zamiast konkretu ze źródła' && fb.ogolnik.ikona && fb.ogolnik.zrodlo.indexOf('W źródle: „Przegląd pompy ciepła po sezonie trwa 90 minut') === 0,
    JSON.stringify(fb.ogolnik));
  wynik('Runda B: Fakty - pochodzenie twierdzen nad lista: pasek z dwoch czesci i legenda z ikona, liczby zgodne z lista uwag',
    !!fb.poch && fb.poch.tytul === 'Skąd pochodzą informacje' && fb.poch.przedLista && fb.poch.legenda.length === 2 && /^Ze źródeł: \d+$/.test(fb.poch.legenda[0])
      && fb.poch.legenda[1] === 'Z wiedzy AI: ' + fb.bezPokrycia && fb.bezPokrycia >= 2 && fb.poch.czesci.length === 2 && fb.poch.czesci[1].grow === fb.bezPokrycia
      && fb.poch.czesci.every((c) => c.szer >= 6) && /^img\|Ze źródeł: \d+, Z wiedzy AI: \d+ \(\d+\)$/.test(fb.poch.aria),
    JSON.stringify({ poch: fb.poch, bezPokrycia: fb.bezPokrycia }));
  wynik('Runda B: Fakty - "Do dopisania ze źródeł (3)": fakty z Bazy z cytatem zrodla i sekcja artykulu, wszystkie zaznaczone',
    fb.tytulNiewyk === 'Do dopisania ze źródeł (3)' && fb.pozycje.length === 3 && fb.pozycje[0].fakt.indexOf('Zgłoszenie przeglądu wymaga numeru seryjnego') === 0
      && fb.pozycje.every((p) => p.zaznaczony && p.fakt && /^W źródle: „/.test(p.zrodlo) && fb.naglowki.indexOf(p.gdzie.replace(/^Pasuje do sekcji: /, '')) !== -1 && /^Pasuje do sekcji: /.test(p.gdzie)),
    JSON.stringify({ tytul: fb.tytulNiewyk, pozycje: fb.pozycje }));
  wynik('Runda B: Fakty - przyciski "Popraw wskazane zdania (N)" (z ogolnikiem i zdaniem z wiedzy modelu) i "Dopisz do tekstu (3)"',
    fb.doPoprawy >= 4 && fb.popraw === 'Popraw wskazane zdania (' + fb.doPoprawy + ')' && fb.dopisz === 'Dopisz do tekstu (3)', JSON.stringify({ popraw: fb.popraw, n: fb.doPoprawy, dopisz: fb.dopisz }));
  const kl = await s.evaluate(() => {
    const ch = [...document.querySelectorAll('#fakty-wynik .fakty-niewyk-check')];
    const btn = document.getElementById('fakty-dopisz-btn');
    const stan = () => ({ napis: btn ? btn.textContent.trim() : '', wyl: btn ? btn.disabled : null,
      skreslone: [...document.querySelectorAll('#fakty-wynik .fakty-niewyk-item')].filter((p) => getComputedStyle(p.querySelector('.fakty-niewyk-fakt')).textDecorationLine.indexOf('line-through') !== -1).length });
    const w = {};
    if (ch[2]) ch[2].closest('label').click();
    w.jeden = stan();
    ch.forEach((c) => { if (c.checked) c.click(); });
    w.zero = stan();
    if (ch[0]) ch[0].click();
    if (ch[1]) ch[1].click();
    w.dwa = stan();
    if (ch[2]) ch[2].click();
    return w;
  });
  wynik('Runda B: Fakty - odznaczenie faktu (takze klik w tekst) zmienia liczbe na przycisku i skresla fakt, bez zaznaczonych przycisk nieaktywny',
    JSON.stringify(kl) === JSON.stringify({ jeden: { napis: 'Dopisz do tekstu (2)', wyl: false, skreslone: 1 }, zero: { napis: 'Dopisz do tekstu (0)', wyl: true, skreslone: 3 },
      dwa: { napis: 'Dopisz do tekstu (2)', wyl: false, skreslone: 1 } }), JSON.stringify(kl));

  // 7. "Popraw wskazane zdania": ogolnik z linia SOURCE dostaje wartosc ze zrodla, zdanie z wiedzy modelu znika.
  const przedP = zap.length;
  await s.evaluate(() => { const btn = document.getElementById('fakty-popraw-btn'); if (btn) btn.click(); });
  await krok('Runda B poprawa zdan', s.waitForFunction(() => versions.some((v) => v.label.indexOf(_t('ver-fakty')) !== -1)
    && getComputedStyle(document.getElementById('fakty-loading')).display === 'none' && faktyStan === 'gotowe'
    && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }));
  const zP = zap.slice(przedP).filter((z) => /^You are a fact-checking editor/.test(sys(z)));
  const zPu = zP.length ? usr(zP[0]) : '';
  const linie = zPu.split('\n');
  const iOgolnika = fb.cytatOgolnika ? linie.findIndex((l) => l.indexOf('"' + jedna(fb.cytatOgolnika) + '" - ') !== -1) : -1;
  const art1 = await s.evaluate(() => (document.getElementById('article').innerText || '').replace(/\s+/g, ' '));
  wynik('Runda B: Popraw wskazane zdania - ogolnik z linia SOURCE (fragment zrodla), w tekscie wartosc ze zrodla, zdanie z wiedzy modelu znika',
    zP.length === 1 && /A finding with a SOURCE line: the source states the concrete value/.test(sys(zP[0])) && /YOU ARE REWRITING, NOT RESEARCHING/.test(sys(zP[0]))
      && iOgolnika >= 0 && /^ {3}SOURCE: "Przegląd pompy ciepła po sezonie trwa 90 minut/.test(linie[iOgolnika + 1] || '')
      && art1.indexOf('Przegląd pompy ciepła po sezonie trwa 90 minut') !== -1 && art1.indexOf(jedna(fb.cytatOgolnika)) === -1
      && !!fb.cytatModelu && art1.indexOf(jedna(fb.cytatModelu)) === -1,
    JSON.stringify({ zapytan: zP.length, linia: linie[iOgolnika + 1] || '', usr: zPu.slice(0, 200) }));

  // 8. "Dopisz do tekstu": tylko zaznaczone fakty, w sekcji wskazanej przez kontrole, nowa wersja i kontrola od nowa.
  const przedD = zap.length;
  const wybor = await s.evaluate(() => {
    const ch = [...document.querySelectorAll('#fakty-wynik .fakty-niewyk-check')];
    if (ch[1]) ch[1].click();
    const lista = (typeof faktyDodatki !== 'undefined' && faktyDodatki && faktyDodatki.niewykorzystane) || [];
    const w = { lista: lista.map((n) => ({ fakt: n.fakt, gdzie: n.gdzie })), napis: ((document.getElementById('fakty-dopisz-btn') || {}).textContent || '').trim() };
    const btn = document.getElementById('fakty-dopisz-btn');
    if (btn) btn.click();
    return w;
  });
  await krok('Runda B dopisanie faktow', s.waitForFunction(() => versions.some((v) => v.label.indexOf('Dopisane fakty') !== -1)
    && getComputedStyle(document.getElementById('fakty-loading')).display === 'none' && faktyStan === 'gotowe'
    && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }));
  const zD = zap.slice(przedD).filter((z) => /^You are an editor adding facts from the sources/.test(sys(z)));
  const zDu = zD.length ? usr(zD[0]) : '';
  const zFD = zap.slice(przedD).filter((z) => /You are a fact checker/.test(sys(z)));
  const l = wybor.lista;
  const po = await s.evaluate((lista) => {
    const art = document.getElementById('article');
    const sekcja = (tekst) => {
      const p = [...art.querySelectorAll('p')].find((x) => x.textContent.indexOf(tekst) !== -1);
      if (!p) return null;
      let e = p.previousElementSibling;
      while (e && !/^H[23]$/.test(e.tagName)) e = e.previousElementSibling;
      return e ? e.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    return { tekst: (art.innerText || '').replace(/\s+/g, ' '), wersje: versions.map((v) => v.label), zrodla: art.querySelectorAll('.zrodla-box li').length,
      sekcje: lista.map((n) => sekcja(n.fakt)) };
  }, l);
  wynik('Runda B: Dopisz do tekstu - jedno zapytanie redaktora z zaznaczonymi faktami (fakt, fragment zrodla, sekcja), bez odznaczonego i bez listy zrodel',
    l.length === 3 && wybor.napis === 'Dopisz do tekstu (2)' && zD.length === 1 && /State each fact exactly as its SOURCE passage does/.test(sys(zD[0])) && /Add nothing else/.test(sys(zD[0]))
      && zDu.indexOf('FACTS (from the knowledge base, missing from the article):\n1. FACT: ' + l[0].fakt + '\n   SOURCE: "') === 0
      && zDu.indexOf('\n   SECTION: "' + l[0].gdzie + '"') !== -1 && zDu.indexOf('\n2. FACT: ' + l[2].fakt) !== -1 && zDu.indexOf(l[1].fakt) === -1
      && /\n\nARTICLE \(HTML\):\n/.test(zDu) && !/zrodla-box/.test(zDu),
    JSON.stringify({ zapytan: zD.length, napis: wybor.napis, usr: zDu.slice(0, 260) }));
  wynik('Runda B: Dopisz do tekstu - fakty w tekscie we wskazanych sekcjach, odznaczonego nie ma, wersja "Dopisane fakty", lista zrodel zostaje, kontrola od nowa',
    l.length === 3 && po.tekst.indexOf(l[0].fakt) !== -1 && po.tekst.indexOf(l[2].fakt) !== -1 && po.tekst.indexOf(l[1].fakt) === -1
      && po.sekcje[0] === l[0].gdzie && po.sekcje[2] === l[2].gdzie && po.wersje.some((x) => /Dopisane fakty/.test(x)) && po.zrodla > 0 && zFD.length === 1,
    JSON.stringify({ sekcje: po.sekcje, gdzie: l.map((n) => n.gdzie), wersje: po.wersje, zrodla: po.zrodla, kontroli: zFD.length }));

  // 9. Wynik bez uwag z faktami niewykorzystanymi i stany bez dodatkow (blad, brak zrodel).
  const cz = await s.evaluate(() => {
    if (typeof pokazWynikFaktow !== 'function') return null;
    try { faktyDodatki = { pochodzenie: { zrodla: 12, model: 0 }, niewykorzystane: [{ fakt: 'Gwarancja obejmuje 5 lat.', zrodlo: 'Gwarancja obejmuje 5 lat pod warunkiem corocznego przeglądu.', gdzie: '' }] }; } catch (e) { return null; }
    const w = document.getElementById('fakty-wynik');
    pokazWynikFaktow([], 'gotowe');
    const t = w.textContent;
    const wynikCzysty = { czesci: w.querySelectorAll('.fakty-poch-pasek > span').length, opisModelu: /Informacji z wiedzy AI nie potwierdza/.test(t), pozycje: w.querySelectorAll('.fakty-niewyk-item').length,
      gdzie: w.querySelectorAll('.fakty-niewyk-gdzie').length, liczby: /Ze źródeł: 12/.test(t) && /Z wiedzy AI: 0/.test(t),
      kolejnosc: t.indexOf('Skąd pochodzą informacje') !== -1 && t.indexOf('Skąd pochodzą informacje') < t.indexOf('Bez zastrzeżeń') && t.indexOf('Bez zastrzeżeń') < t.indexOf('Do dopisania ze źródeł (1)') };
    pokazWynikFaktow([], 'blad');
    const blad = !w.querySelector('.fakty-pochodzenie, .fakty-niewyk');
    pokazWynikFaktow([], 'brak-zrodel');
    const brak = !w.querySelector('.fakty-pochodzenie, .fakty-niewyk');
    return { wynikCzysty, blad, brak };
  });
  wynik('Runda B: bez uwag - pochodzenie (sama czesc "ze zrodel", bez objasnienia), "Bez zastrzezen" i fakty niewykorzystane; po bledzie i bez zrodel bez dodatkow',
    !!cz && JSON.stringify(cz) === JSON.stringify({ wynikCzysty: { czesci: 1, opisModelu: false, pozycje: 1, gdzie: 0, liczby: true, kolejnosc: true }, blad: true, brak: true }),
    JSON.stringify(cz));

  // 10. AEO: naglowki z nazwa marki (informacyjnie, poza wynikiem), tylko gdy frazy kluczowe marki nie zawieraja.
  const aeo = await s.evaluate((marka) => {
    if (typeof renderAeoCheck !== 'function' || !kontekstArt) return null;
    const art = document.getElementById('article');
    const kopia = art.innerHTML, frazy = kontekstArt.frazy;
    art.innerHTML = '<h1>Przegląd pompy ciepła</h1><p>Przegląd pompy ciepła po sezonie trwa 90 minut i obejmuje sprawdzenie ciśnienia czynnika w instalacji, filtrów i odpływu skroplin.</p>'
      + '<h2>Która usługa ' + marka + ' najlepiej sprawdzi się po sezonie?</h2><p>Akapit sekcji.</p><h2>Jak przygotować pompę do przeglądu?</h2><p>Akapit sekcji.</p>'
      + '<h3>Co obejmuje pakiet ' + marka + ' Plus?</h3><p>Akapit sekcji.</p>';
    const c = document.getElementById('aeo-content');
    kontekstArt.frazy = ['przegląd pompy ciepła'];
    renderAeoCheck();
    // Grupa A (2026-11-07): objasnienie w rozwijce pod informacja, wiec tekst informacji to sam .aeo-marka-tekst.
    const nota = c.querySelector('.aeo-marka'), tekstNoty = c.querySelector('.aeo-marka-tekst');
    const w = { nota: tekstNoty ? tekstNoty.textContent.trim() : '', zNota: c.innerHTML.replace(nota ? nota.outerHTML : '', '') };
    ustawJezyk('en');
    renderAeoCheck();
    w.en = ((c.querySelector('.aeo-marka-tekst') || {}).textContent || '').trim();
    ustawJezyk('pl');
    kontekstArt.frazy = ['serwis ' + marka.toLowerCase()];
    renderAeoCheck();
    w.zFraza = !!c.querySelector('.aeo-marka');
    w.bezNoty = c.innerHTML;
    kontekstArt.frazy = frazy;
    art.innerHTML = kopia;
    return { nota: w.nota, en: w.en, zFraza: w.zFraza, tylkoNota: w.zNota === w.bezNoty };
  }, MARKA);
  wynik('Runda B: AEO - informacja o naglowkach z nazwa marki (z przykladem), po angielsku tez; ocena bez zmian; z marka we frazach bez informacji',
    !!aeo && aeo.nota === 'Marka w śródtytułach: 2, np. „Która usługa ' + MARKA + ' najlepiej sprawdzi się po sezonie?”'
      && aeo.en.indexOf('Brand in headings: 2, e.g. “Która usługa ' + MARKA) === 0 && !aeo.zFraza && aeo.tylkoNota, JSON.stringify(aeo));

  // 11. Luki: nowe sekcje z regula konkretu i naglowkami bez marki; plan calego artykulu ich nie dotyczy.
  const przedL = zap.length;
  await s.evaluate(() => {
    serpData = { topics: ['koszt przeglądu pompy', 'gwarancja pompy ciepła'], phrases: [], avgWords: 900, avgH2: 6, context: '' };
    document.getElementById('gap-missing').innerHTML = _buildMissingHtml(serpData.topics);
    window.__rundaBWersji = versions.length;
    improveFromGaps();
  });
  await krok('Runda B Luki', s.waitForFunction(() => versions.length > window.__rundaBWersji && !document.getElementById('gap-improve-btn').disabled, null, { timeout: 30000 }));
  const zL = zap.slice(przedL).filter((z) => /Write ONLY the new HTML sections requested/.test(sys(z)));
  wynik('Runda B: Luki - nowe sekcje z regula konkretu, naglowkami bez marki i funkcja zdan tonu, bez planu calego artykulu',
    zL.length === 1 && /CONCRETE VALUES FROM THE SOURCES/.test(sys(zL[0])) && /HEADINGS ARE SEARCH QUERIES/.test(sys(zL[0]))
      && /TONE ALSO CHANGES WHAT THE SENTENCES DO/.test(sys(zL[0])) && !/TONE ALSO DECIDES THE PLAN/.test(sys(zL[0])), 'zapytan: ' + zL.length);

  // 12. Oceny SEO i AIO: marka liczy sie w tresci sekcji, naglowek z marka to nie "salience".
  const przedO = zap.length;
  await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
  await krok('Runda B ocena SEO', s.waitForFunction(() => !!document.querySelector('#seo-content .seo-items'), null, { timeout: 15000 }));
  await s.evaluate(() => { aioOpen = false; toggleAioPanel(true); });
  await krok('Runda B ocena AIO', s.waitForFunction(() => !!document.querySelector('#aio-content .seo-items'), null, { timeout: 15000 }));
  const zSeo = zap.slice(przedO).filter((z) => /content SEO expert evaluating/.test(sys(z)) && /"items"/.test(sys(z)));
  const zAio = zap.slice(przedO).filter((z) => /You are an AIO \(AI Overview Optimization\) expert/.test(sys(z)));
  wynik('Runda B: oceny SEO i AIO licza marke w tresci sekcji, nie w naglowku',
    zSeo.length === 1 && /a brand name inside an H2 or H3 heading does not count/.test(sys(zSeo[0]))
      && zAio.length === 1 && /mentioned in the text of every H2 section \(not in the headings, which should read as search queries\)/.test(sys(zAio[0])),
    JSON.stringify({ seo: zSeo.length, aio: zAio.length }));

  // 13. Interfejs po angielsku.
  const en = await s.evaluate(() => {
    if (typeof pokazWynikFaktow !== 'function') return '';
    ustawJezyk('en');
    try { faktyDodatki = { pochodzenie: { zrodla: 5, model: 2 }, niewykorzystane: [{ fakt: 'The warranty lasts 5 years.', zrodlo: 'Gwarancja obejmuje 5 lat.', gdzie: 'Jak przygotować pompę do przeglądu?' }] }; } catch (e) { /* bez zmiennej */ }
    pokazWynikFaktow([{ rodzaj: 'model', cytat: 'Formularz wymaga imienia i telefonu.', powod: '' }, { rodzaj: 'ogolnik', cytat: 'Limity są inne.', zrodlo: 'Maksymalnie 30 cm.', powod: '' }], 'gotowe');
    const t = document.getElementById('fakty-wynik').textContent;
    ustawJezyk('pl');
    return t;
  });
  wynik('Runda B: Fakty po angielsku - kategorie, pochodzenie, fakty niewykorzystane i przyciski ze slownika',
    /From the AI's knowledge/.test(en) && /No source states this\. The sentence comes from the AI's knowledge/.test(en) && /Vague where the source is specific/.test(en)
      && /Where the information comes from/.test(en) && /From your sources: 5/.test(en) && /To add from your sources \(1\)/.test(en) && /Add to the article \(1\)/.test(en)
      && /Fix the flagged sentences \(2\)/.test(en) && /In the source: “Maksymalnie 30 cm\.”/.test(en) && /Fits the section: Jak przygotować/.test(en), en.slice(0, 400));

  wynik('Runda B: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'runda-b');
  await k.close();
}

// Srodtytuly (2026-10-12, zrzut Marcina z produkcji): H2 z text-wrap balance dzielil sie na dwa wiersze po polowie
// kolumny ("Czym zajmuje się astrobiologia i / czym różni się od egzobiologii?", 360 z 669 px), co wygladalo jak blad.
// Teraz pierwszy wiersz dwuwierszowego srodtytulu siega dalej (srednio co najmniej 78% szerokosci), na komputerze
// i na telefonie. PDF: po H2 i H3 wiecej miejsca niz miedzy akapitami, nad naglowkiem wiecej niz pod nim.
// Porzadki tekstow interfejsu (2026-11-07), grupa A: rozwijki „Jak to dziala?”, uklad tekstow pomocy, telefon.
async function scenariuszTekstyA(b) {
  // ── 1. Wariant keys na komputerze (PL, potem EN) ──
  const st = {};
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', st);
  // Rozwijki w HTML: [klucz tresci, etykieta]. Tekst bazowy (klucz bez -jak) stoi tuz nad rozwijka.
  const STATYCZNE = [
    ['toggle-web-hint-jak', 'pomoc-jak-to-dziala'], ['fog-goal-jak', 'pomoc-jak-to-dziala'], ['trk-ga4-note-jak', 'pomoc-jak-to-zrobic'],
    ['wp-hint-jak', 'pomoc-jak-to-zrobic'], ['cms-drupal-hint-short-jak', 'pomoc-jak-to-zrobic'], ['llms-desc-jak', 'pomoc-jak-to-zrobic'],
    ['aiv-modal-desc-jak', 'pomoc-jak-to-dziala'], ['vis-desc-jak', 'pomoc-jak-to-dziala'], ['ozn-grafika-pytanie-opis-jak', 'pomoc-jak-to-dziala'],
  ];
  // Zwraca liste usterek (pusta = wszystko na miejscu).
  const rozwijki = (strona, lista) => strona.evaluate((lista) => {
    const tekstKlucza = (kl) => { const t = document.createElement('div'); t.innerHTML = _t(kl); return t.textContent; };
    return lista.map(([kl, et]) => {
      const p = document.querySelector('details.rozwijka.rozwijka-jak > p.tekst-pomoc[data-i18n="' + kl + '"]');
      if (!p) return kl + ': brak';
      const d = p.parentElement, sm = d.querySelector(':scope > summary'), przed = d.previousElementSibling, baza = kl.replace(/-jak$/, '');
      const zle = [];
      if (d.open) zle.push('otwarta');
      if (!sm || sm.textContent.trim() !== _t(et) || !sm.querySelector('svg.ikona')) zle.push('etykieta');
      if (p.textContent !== tekstKlucza(kl)) zle.push('tresc');
      // toggle-web-hint bywa podmieniony na toggle-web-hint-pusta (pusta Baza), stad dopasowanie poczatku klucza
      if (!przed || ((przed.getAttribute('data-i18n') || '').indexOf(baza) !== 0 && !przed.querySelector('[data-i18n^="' + baza + '"]'))) zle.push('miejsce');
      if (d.querySelectorAll('p').length !== 1) zle.push('akapity');
      return zle.length ? kl + ': ' + zle.join(',') : '';
    }).filter(Boolean);
  }, lista);
  const rPl = await rozwijki(s, STATYCZNE);
  wynik('Teksty A: rozwijki „Jak to dziala?” i „Jak to zrobic?” pod tekstami w HTML (zamkniete, etykieta z ikona, tresc <klucz>-jak)', !rPl.length, rPl.join(' | '));

  // Klawiatura: rozwijka w karcie Zrodla (widoczna na starcie) otwiera sie Enterem i zamyka spacja.
  const SUM = '.field.zrodla > details.rozwijka-jak > summary';
  const klaw = {};
  if (await s.$(SUM)) {
    await s.focus(SUM);
    klaw.fokus = await s.evaluate((sel) => document.activeElement === document.querySelector(sel), SUM);
    await s.keyboard.press('Enter');
    klaw.enter = await s.$eval(SUM, (x) => x.parentElement.open && x.nextElementSibling.getBoundingClientRect().height > 0);
    await s.keyboard.press('Space');
    klaw.spacja = await s.$eval(SUM, (x) => !x.parentElement.open);
  }
  wynik('Teksty A: rozwijka w karcie Zrodla otwiera sie i zamyka z klawiatury (Enter, spacja)', !!(klaw.fokus && klaw.enter && klaw.spacja), JSON.stringify(klaw));

  // Konto na wlasnych kluczach: pomoc przelacznika i druga linia o koszcie jak dotad, pod nimi jedna rozwijka.
  const zr = await s.evaluate(() => {
    const widac = (x) => !!x && getComputedStyle(x).display !== 'none' && x.getClientRects().length > 0;
    document.body.classList.add('konto-wlasne');
    const pole = document.querySelector('.field.zrodla');
    const roz = pole ? [...pole.querySelectorAll('details.rozwijka')] : [];
    const pomoc = pole && pole.querySelector('label[for="use-web"] .toggle-hint:not(.koszt-wlasny)');
    const koszt = pole && pole.querySelector('label[for="use-web"] .koszt-wlasny');
    const w = { rozwijek: roz.length, pomoc: widac(pomoc) ? pomoc.getAttribute('data-i18n') : '', koszt: widac(koszt) ? koszt.getAttribute('data-i18n') : '',
      podSpodem: roz.length === 1 && widac(koszt) && roz[0].getBoundingClientRect().top >= koszt.getBoundingClientRect().bottom - 1 };
    document.body.classList.remove('konto-wlasne');
    return w;
  });
  wynik('Teksty A: karta Zrodla na koncie na wlasnych kluczach - pomoc przelacznika i linia o koszcie zostaja, pod nimi jedna rozwijka',
    zr.rozwijek === 1 && /^toggle-web-hint(-pusta)?$/.test(zr.pomoc) && zr.koszt === 'toggle-web-koszt-wlasne' && zr.podSpodem, JSON.stringify(zr));

  // Przelaczniki oznaczen AI: opis miejsca w <small> pod etykieta (okno publikacji: przed przypomnieniem).
  const oznaczenia = () => s.evaluate(() => ['rp', 'cms', 'grafika', 'audio'].map((n) => {
    const sm = document.querySelector('label.ozn-wiersz small[data-i18n="ozn-' + n + '-opis"]');
    if (!sm) return n + ': brak';
    const lab = sm.closest('label.ozn-wiersz'), et = lab.querySelector('b[data-i18n="ozn-' + n + '-przelacznik"]'), zle = [];
    if (sm.textContent !== _t('ozn-' + n + '-opis')) zle.push('tresc');
    if (!lab.querySelector('input[type="checkbox"][data-oznaczenie]')) zle.push('przelacznik');
    if (!et || et.nextElementSibling !== sm || et.textContent !== _t('ozn-' + n + '-przelacznik')) zle.push('pod-etykieta');
    if (n === 'cms' && sm.nextElementSibling !== document.getElementById('ozn-cms-przypomnienie')) zle.push('przed-przypomnieniem');
    return zle.length ? n + ': ' + zle.join(',') : '';
  }).filter(Boolean));
  // Segmenty ocen i filtry Historii bez title (opis jest pod przelacznikiem i pod polem Typ tresci).
  const tytuly = () => s.evaluate(() => {
    const el = [...document.querySelectorAll('[data-ins-ocena], .htag-filter')];
    return { zTytulem: el.filter((x) => x.title || x.hasAttribute('data-i18n-title')).map((x) => x.textContent.trim() + ': ' + x.title),
      oceny: document.querySelectorAll('[data-ins-ocena]').length, filtry: document.querySelectorAll('.htag-filter').length };
  });
  const oPl = await oznaczenia(), tPl = await tytuly();
  await s.evaluate(() => ustawJezyk('en'));
  const rEn = await rozwijki(s, STATYCZNE), oEn = await oznaczenia(), tEn = await tytuly();
  const etEn = await s.evaluate(() => [_t('pomoc-jak-to-dziala'), _t('pomoc-jak-to-zrobic')]);
  await s.evaluate(() => ustawJezyk('pl'));
  wynik('Teksty A: po ustawJezyk("en") rozwijki po angielsku (How does it work? / Show me how, tresc ze slownika EN)',
    !rEn.length && etEn[0] === 'How does it work?' && etEn[1] === 'Show me how', rEn.join(' | ') + ' ' + JSON.stringify(etEn));
  wynik('Teksty A: przelaczniki oznaczen AI (przerobki, publikacja, Grafika, Audio) z opisem w <small> pod etykieta, PL i EN',
    !oPl.length && !oEn.length, JSON.stringify({ oPl, oEn }));
  wynik('Teksty A: segmenty SEO/AIO/AEO/GEO i filtry Historii bez title (PL i EN)',
    !tPl.zTytulem.length && !tEn.zTytulem.length && tPl.oceny === 4 && tPl.filtry >= 4, JSON.stringify({ tPl, tEn }));

  // Kontrola faktow: najwyzej dwie rozwijki - pod opisem poprawy i pod notka o sieci (wspolna dla obu brzmien).
  const fakty = () => s.evaluate(() => {
    if (typeof pokazWynikFaktow !== 'function') return null;
    const w = document.getElementById('fakty-wynik');
    const kopia = { s: faktyWzgledemSieci, t: trybUzupelniania, z: zrodlaSieciowe.slice() };
    const uwagi = [{ rodzaj: 'ogolnik', cytat: 'Limity są inne.', zrodlo: 'Maksymalnie 30 cm.', powod: '' }];
    const opis = () => [...w.querySelectorAll('details.rozwijka')].map((d) => {
      const p = d.querySelector(':scope > p.tekst-pomoc'), sm = d.querySelector(':scope > summary'), przed = d.previousElementSibling;
      return { jak: d.classList.contains('rozwijka-jak'), otwarta: d.open, et: sm ? sm.textContent.trim() : '', ikona: !!(sm && sm.querySelector('svg.ikona')),
        tresc: p ? p.textContent : '', przed: przed ? przed.textContent : '' };
    });
    const f = {};
    try {
      faktyWzgledemSieci = true; trybUzupelniania = false;
      pokazWynikFaktow(uwagi, 'gotowe');
      f.wzgledemSieci = opis();
      faktyWzgledemSieci = false; trybUzupelniania = true;
      zrodlaSieciowe.length = 0; zrodlaSieciowe.push({ url: 'https://example.com/pompy', title: 'Pompy' });
      pokazWynikFaktow(uwagi, 'gotowe');
      f.trybSieci = opis();
    } finally {
      faktyWzgledemSieci = kopia.s; trybUzupelniania = kopia.t;
      zrodlaSieciowe.length = 0; kopia.z.forEach((z) => zrodlaSieciowe.push(z));
      w.innerHTML = '';
    }
    f.oczekiwane = { et: _t('pomoc-jak-to-dziala'), popraw: [_t('fakty-popraw-opis'), _t('fakty-popraw-jak')],
      siec: [_t(liczbaDokumentow() ? 'fakty-wzgledem-sieci-baza' : 'fakty-wzgledem-sieci'), _t('fakty-wzgledem-sieci-jak')],
      tryb: [_t('fakty-tryb-uzupelniania'), _t('fakty-tryb-uzupelniania-jak')] };
    return f;
  });
  const faktyOk = (f) => !!f && [['wzgledemSieci', 'siec'], ['trybSieci', 'tryb']].every(([n, o]) => {
    const r = f[n], e = f.oczekiwane;
    return r.length === 2 && r.every((x) => x.jak && !x.otwarta && x.ikona && x.et === e.et)
      && r[0].przed === e.popraw[0] && r[0].tresc === e.popraw[1] && r[1].przed === e[o][0] && r[1].tresc === e[o][1];
  });
  const fPl = await fakty();
  await s.evaluate(() => ustawJezyk('en'));
  const fEn = await fakty();
  await s.evaluate(() => ustawJezyk('pl'));
  wynik('Teksty A: Kontrola faktow - rozwijki pod opisem poprawy i pod notka o sieci (dwie w panelu), PL i EN',
    faktyOk(fPl) && faktyOk(fEn) && fEn.oczekiwane.et === 'How does it work?', JSON.stringify({ fPl, fEn }).slice(0, 900));

  // Artykul z marka w srodtytule: ocena AEO z rozwijka pod informacja o marce.
  await s.evaluate(() => { try { magazyn.setItem('cai-llms', JSON.stringify({ name: 'TermoTest' })); } catch (e) { /* bez magazynu */ } });
  await generuj(s, 'Przegląd pompy ciepła po sezonie', false);
  await krok('Teksty A: artykul', czekajNaKoniec(s));
  const aeo = await s.evaluate(() => {
    if (typeof renderAeoCheck !== 'function' || !kontekstArt) return null;
    const art = document.getElementById('article'), c = document.getElementById('aeo-content');
    const kopia = art.innerHTML, frazy = kontekstArt.frazy;
    art.innerHTML = '<h1>Przegląd pompy ciepła</h1><p>Przegląd pompy ciepła po sezonie trwa 90 minut i obejmuje sprawdzenie ciśnienia czynnika.</p>'
      + '<h2>Która usługa TermoTest sprawdzi się po sezonie?</h2><p>Akapit sekcji.</p>';
    kontekstArt.frazy = ['przegląd pompy ciepła'];
    const opis = () => {
      const n = c.querySelector('.aeo-marka'), d = n && n.querySelector('details.rozwijka-jak'), t = n && n.querySelector('.aeo-marka-tekst');
      const sm = d && d.querySelector(':scope > summary'), p = d && d.querySelector(':scope > p.tekst-pomoc');
      return { tekst: t ? t.textContent : '', et: sm ? sm.textContent.trim() : '', jak: p ? p.textContent : '',
        ok: !!d && !d.open && d.previousElementSibling === t && !!sm && sm.textContent.trim() === _t('pomoc-jak-to-dziala') && !!p && p.textContent === _t('aeo-marka-naglowki-jak') };
    };
    renderAeoCheck();
    const pl = opis();
    ustawJezyk('en');
    renderAeoCheck();
    const en = opis();
    ustawJezyk('pl');
    kontekstArt.frazy = frazy; art.innerHTML = kopia; renderAeoCheck();
    return { pl, en };
  });
  wynik('Teksty A: ocena AEO - pod informacja o marce w srodtytulach rozwijka „Jak to dziala?” (PL i EN)',
    !!aeo && aeo.pl.ok && aeo.en.ok && /TermoTest/.test(aeo.pl.tekst) && aeo.en.et === 'How does it work?', JSON.stringify(aeo));

  // Wersje po poprawce: na komputerze pelna nazwa (krotka tylko na telefonie). Etykieta: klucz albo [klucz, dopisek].
  const wersje = (strona, etykiety) => strona.evaluate(async (etykiety) => {
    if (document.body.classList.contains('is-mobile')) ustawWidokMobilny('wynik');
    const art = document.getElementById('article');
    const nazwa = (e) => Array.isArray(e) ? _t(e[0]) + e[1] : _t(e);
    versions = []; activeVersion = 0;
    etykiety.forEach((e) => addVersion(art.innerHTML, nazwa(e)));
    await new Promise((r) => setTimeout(r, 150));
    const bt = [...document.querySelectorAll('#versions-bar .ver-btn')], b2 = bt[1];
    const pe = b2 && b2.querySelector('.ver-pelna'), kr = b2 && b2.querySelector('.ver-krotka');
    const w = { widac: b2 ? b2.innerText.trim() : '', title: b2 ? b2.title : '', aria: b2 ? b2.getAttribute('aria-label') : '', pelna: nazwa(etykiety[1]),
      pierwszy: bt[0] ? bt[0].innerText.trim() : '', pierwszyTitle: bt[0] ? bt[0].title : '', pierwszyPelna: nazwa(etykiety[0]), oryginal: _t('ver-original'),
      pelnaWidac: !!pe && getComputedStyle(pe).display !== 'none', krotkaWidac: !!kr && getComputedStyle(kr).display !== 'none',
      samokorekta: document.getElementById('versions-bar').classList.contains('wersje-samokorekty'),
      uciete: bt.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.innerText.trim()) };
    versions = []; activeVersion = 0; renderVersionsBar();
    return w;
  }, etykiety);
  const wKomp = await wersje(s, ['ver-original', 'ver-fakty']);
  wynik('Teksty A: komputer - wersja po poprawce z pelna nazwa (krotka nazwa schowana), bez podpisu „Samokorekta”',
    wKomp.widac === wKomp.pelna && wKomp.pelnaWidac && !wKomp.krotkaWidac && wKomp.title === wKomp.pelna && !wKomp.samokorekta, JSON.stringify(wKomp));

  // Siec: na komputerze opis stanu zostaje w title, pomoc pod wartoscia schowana.
  const siecKomp = await s.evaluate(() => {
    pokazStanSieci({ szukan: 2, cytowan: 0 }, 0);
    const o = document.getElementById('stat-siec-opis'), w = document.getElementById('stat-siec-wrap');
    return { jest: !!o, tekst: o ? o.textContent : '', title: w ? w.title : '', schowany: !!o && getComputedStyle(o).display === 'none' };
  });

  // Blad serwera: w panelu SEO (poza miejscem artykulu) bez rady, w miejscu artykulu rada w drugim akapicie.
  st.blad = '500'; st.gdzie = 'anthropic';
  await s.evaluate(() => { seoOpen = false; toggleSeoPanel(true); });
  await krok('Teksty A: blad w panelu SEO', s.waitForFunction(() => !!document.querySelector('#seo-content .komunikat-bledu'), null, { timeout: 30000 }));
  const radaPanel = await s.evaluate(() => {
    const kb = document.querySelector('#seo-content .komunikat-bledu');
    return kb ? { rada: kb.textContent.indexOf(_t('err-server-500-jak')) !== -1, akapity: kb.querySelectorAll(':scope > p').length } : null;
  });
  await generuj(s, 'Test rady przy błędzie serwera', false);
  await krok('Teksty A: blad 500 w artykule', czekajNaKoniec(s));
  st.blad = null;
  const radaArt = await s.evaluate(() => {
    const kb = document.querySelector('#article .komunikat-bledu');
    if (!kb) return null;
    const ps = [...kb.querySelectorAll(':scope > p')], rada = _t('err-server-500-jak');
    return { akapity: ps.length, pierwszy: ps[0] ? ps[0].textContent : '', drugi: ps[1] ? ps[1].textContent : '', drugiPomoc: !!ps[1] && ps[1].classList.contains('tekst-pomoc'),
      wSzczegolach: [...kb.querySelectorAll('details')].some((d) => d.textContent.indexOf(rada) !== -1), rada, zdanie: _t('err-server-500') };
  });
  wynik('Teksty A: blad 500 w miejscu artykulu - pod zdaniem rada err-server-500-jak (p.tekst-pomoc, poza Szczegolami), w panelu SEO bez rady',
    !!radaArt && radaArt.akapity === 2 && radaArt.drugiPomoc && radaArt.drugi === radaArt.rada && radaArt.pierwszy.indexOf(radaArt.zdanie) !== -1 && !radaArt.wSzczegolach
      && !!radaPanel && !radaPanel.rada && radaPanel.akapity === 1, JSON.stringify({ radaArt, radaPanel }));

  // Audio, transkrypcja: za duzy plik widac od razu pod nazwa pliku, rada w drugiej linii (bez rozwijki).
  const trans = await s.evaluate(() => {
    if (typeof audioFileLabel !== 'function' || typeof LIMIT_PLIKU_TRANSKRYPCJI === 'undefined') return null;
    if (typeof openAudioPanel === 'function') openAudioPanel();
    const typ = document.getElementById('au-type');
    if (typ) { typ.value = 'transcription'; audioSetType(); }
    const i = document.getElementById('au-file');
    const f = new File([new Uint8Array(LIMIT_PLIKU_TRANSKRYPCJI + 4096)], 'nagranie.mp3', { type: 'audio/mpeg' });
    const dt = new DataTransfer(); dt.items.add(f); i.files = dt.files;
    audioFileLabel();
    const widac = (x) => !!x && !x.hidden && getComputedStyle(x).display !== 'none' && x.getClientRects().length > 0;
    const stan = () => {
      const bl = document.getElementById('au-plik-blad'), r = document.getElementById('au-plik-rada');
      return { blad: widac(bl) ? bl.textContent : '', rada: widac(r) ? r.textContent : '', nazwa: (document.getElementById('au-fname') || {}).textContent || '',
        oczekiwane: [_t('err-transkrypcja-za-duzy').replace('{mb}', rozmiarPlikuMb(f.size)), _t('err-transkrypcja-za-duzy-jak')] };
    };
    const pl = stan();
    ustawJezyk('en');
    const en = stan();
    ustawJezyk('pl');
    i.value = ''; audioFileLabel();
    const pusty = stan();
    const u = document.querySelector('.au-plik [data-i18n="au-upusc"]');
    const upusc = !!u && getComputedStyle(u).display !== 'none';
    if (typeof closeAudioPanel === 'function') closeAudioPanel();
    return { pl, en, pusty, upusc };
  });
  const transOk = (x) => !!x.blad && x.blad === x.oczekiwane[0] && x.rada === x.oczekiwane[1] && x.nazwa === 'nagranie.mp3';
  wynik('Teksty A: Audio, za duzy plik do transkrypcji - pod nazwa pliku zdanie o limicie i rada err-transkrypcja-za-duzy-jak (PL i po zmianie na EN), bez nich po usunieciu pliku',
    !!trans && transOk(trans.pl) && transOk(trans.en) && trans.en.rada !== trans.pl.rada && !trans.pusty.blad && !trans.pusty.rada, JSON.stringify(trans));
  wynik('Teksty A: komputer - bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'teksty-a-komputer');
  await k.close();

  // ── 2. Telefon 320 px (wariant keys) ──
  const tel = {};
  const m = await nowaStrona(b, 'pl', tel, { viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  const dotyk = await m.s.evaluate(() => {
    const x = document.querySelector('.field.zrodla > details.rozwijka-jak > summary');
    if (!x) return null;
    const r = x.getBoundingClientRect();
    return { h: Math.round(r.height), prawa: Math.round(r.right), szer: document.documentElement.clientWidth };
  });
  wynik('Teksty A: telefon 320 px - rozwijka w karcie Zrodla ma pole dotyku co najmniej 44 px i miesci sie w ekranie',
    !!dotyk && dotyk.h >= 44 && dotyk.prawa <= dotyk.szer, JSON.stringify(dotyk));
  const upuscTel = await m.s.evaluate(() => {
    const u = document.querySelector('.au-plik [data-i18n="au-upusc"]'), n = document.getElementById('au-fname');
    return { schowany: !!u && getComputedStyle(u).display === 'none', nazwa: !!n && getComputedStyle(n).display !== 'none' };
  });
  wynik('Teksty A: Audio - napis „albo upusc nagranie tutaj” tylko na komputerze, na telefonie zostaje nazwa pliku',
    !!trans && trans.upusc && upuscTel.schowany && upuscTel.nazwa, JSON.stringify({ komputer: trans && trans.upusc, upuscTel }));
  await m.s.evaluate(() => { document.getElementById('topic').value = 'Przegląd pompy ciepła po sezonie'; document.getElementById('use-web').checked = true; generate(); });
  await krok('Teksty A: artykul na telefonie', czekajNaKoniec(m.s));
  const wTel = await wersje(m.s, [['ver-original', ' (72/65)'], 'ver-poprawiony-hybryda']);
  wynik('Teksty A: telefon 320 px - wersje po poprawce: pierwsze slowo („Oryginał” | „Poprawione”), pelna nazwa w title i aria-label, bez podpisu „Samokorekta”, nic nie uciete',
    wTel.widac === wTel.pelna.split(' ')[0] && wTel.widac !== wTel.pelna && wTel.title === wTel.pelna && wTel.aria === wTel.pelna && !wTel.samokorekta && !wTel.uciete.length
      && wTel.pierwszy === wTel.oryginal && wTel.pierwszyTitle === wTel.pierwszyPelna, JSON.stringify(wTel));
  const siecTel = await m.s.evaluate(async () => {
    pokazStanSieci({ szukan: 2, cytowan: 0 }, 0);
    przelaczStatystyki(true);
    await new Promise((r) => setTimeout(r, 400));
    const o = document.getElementById('stat-siec-opis'), w = document.getElementById('stat-siec-wrap'), v = document.getElementById('stat-siec');
    const r = o ? o.getBoundingClientRect() : null, rv = v.getBoundingClientRect();
    const wynikTel = { tekst: o ? o.innerText.trim() : '', title: w.title, widac: !!r && r.height > 0, pod: !!r && r.top >= rv.bottom - 1,
      miesci: !!r && r.right <= document.documentElement.clientWidth, oczekiwane: _t('siec-bez-zrodel-opis').replace('{q}', '2') };
    przelaczStatystyki(false);
    return wynikTel;
  });
  wynik('Teksty A: telefon - w arkuszu statystyk opis stanu „Siec:” jako pomoc pod wartoscia, na komputerze zostaje title',
    siecTel.widac && siecTel.pod && siecTel.miesci && siecTel.tekst === siecTel.oczekiwane && siecTel.title === siecTel.oczekiwane
      && siecKomp.jest && siecKomp.schowany && siecKomp.tekst === siecKomp.title && !!siecKomp.title, JSON.stringify({ siecTel, siecKomp }));
  wynik('Teksty A: telefon - bez bledow JavaScript', !m.bledyJs.length, m.bledyJs.join(' | '));
  if (bledow) await zrzut(m.s, 'teksty-a-telefon');
  await m.k.close();

  // ── 3. Wariant proxy (konto na serwerze), telefon 320 px ──
  const srv = await serwer();
  const { k: kp, bledyJs: bledyP } = await kontekstProxy(b, { viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  const p = await zalogujProxy(kp, srv.port, 'premium');
  const rBaza = await rozwijki(p, [['bazas-desc-jak', 'pomoc-jak-to-dziala']]);
  wynik('Teksty A: proxy - okno bazy wiedzy na serwerze z rozwijka pod bazas-desc', !rBaza.length, rBaza.join(' | '));
  // Konto: rysujKonto rysuje od razu, a stan z serwera przychodzi pozniej - odczyt w tym samym wywolaniu.
  const konto = await p.evaluate(() => {
    if (typeof window.otworzKonto !== 'function') return null;
    const opisz = () => {
      const t = document.getElementById('konto-tresc');
      return [['konto-klucze-opis-jak', 'konto-klucze-opis'], ['konto-oznaczenia-opis-jak', 'konto-oznaczenia-opis']].map(([kl, baza]) => {
        const d = [...t.querySelectorAll('details.rozwijka-jak')].find((x) => (x.querySelector(':scope > p.tekst-pomoc') || {}).textContent === _t(kl));
        if (!d) return kl + ': brak';
        const przed = d.previousElementSibling, zle = [];
        if (d.open) zle.push('otwarta');
        if (d.querySelector(':scope > summary').textContent.trim() !== _t('pomoc-jak-to-dziala')) zle.push('etykieta');
        if (!przed || przed.textContent !== _t(baza)) zle.push('miejsce');
        return zle.length ? kl + ': ' + zle.join(',') : '';
      }).filter(Boolean);
    };
    const s0 = window.STAN_KONTA;
    const wynikKonta = {};
    try {
      window.STAN_KONTA = Object.assign({}, s0 || {}, { zrodloKluczy: 'wlasne' });
      window.otworzKonto();
      wynikKonta.pl = opisz();
      window.zamknijKonto();
      ustawJezyk('en');
      window.STAN_KONTA = Object.assign({}, s0 || {}, { zrodloKluczy: 'wlasne' });
      window.otworzKonto();
      wynikKonta.en = opisz();
      wynikKonta.etEn = _t('pomoc-jak-to-dziala');
      window.zamknijKonto();
    } finally {
      ustawJezyk('pl');
      window.STAN_KONTA = s0;
    }
    return wynikKonta;
  });
  wynik('Teksty A: proxy - okno Konto z rozwijkami pod opisem kluczy w ciasteczku i pod opisem oznaczen AI (PL i EN)',
    !!konto && !konto.pl.length && !konto.en.length && konto.etEn === 'How does it work?', JSON.stringify(konto));
  const karta = await p.evaluate(() => {
    if (typeof window.rysujKartyKluczyModulow !== 'function') return null;
    const f = window.kontoBezKlucza;
    window.kontoBezKlucza = () => true;
    let w = null;
    try {
      window.rysujKartyKluczyModulow();
      const c = document.getElementById('img-klucz');
      if (c) {
        const d = [...c.querySelectorAll('details')], ost = d[0] && d[0].lastElementChild;
        w = { rozwijek: d.length, ostatni: ost ? ost.tagName + '.' + ost.className : '', tekst: ost ? ost.textContent : '', oczekiwany: _t('a8-grafika-opis-jak'),
          poKrokach: !!ost && !!ost.previousElementSibling && ost.previousElementSibling.matches('ol.byok-kroki') };
      }
    } finally {
      window.kontoBezKlucza = f;
      window.rysujKartyKluczyModulow();
    }
    return w;
  });
  wynik('Teksty A: proxy - karta klucza Grafiki: cena i weryfikacja organizacji jako ostatni akapit rozwijki z krokami, bez drugiej rozwijki',
    !!karta && karta.rozwijek === 1 && karta.ostatni === 'P.tekst-pomoc' && karta.tekst === karta.oczekiwany && karta.poKrokach, JSON.stringify(karta));
  // Kreator: podpowiedzi tematu (te same klasy co w kroku pierwszego artykulu) w kolumnie 288 px (320 px bez marginesow).
  const podp = await p.evaluate(() => {
    const d = document.createElement('div');
    d.className = 'byok-podpowiedzi';
    d.style.cssText = 'position:absolute;left:16px;top:0;width:288px';
    d.innerHTML = '<span class="tekst-pomoc">' + escapeHtml(_t('byok-podpowiedzi')) + '</span>'
      + [1, 2, 3].map((i) => '<button type="button" class="btn-secondary btn-maly">' + escapeHtml(_t('byok-podpowiedz-' + i)) + '</button>').join('');
    document.body.appendChild(d);
    const r = d.getBoundingClientRect();
    const w = [...d.querySelectorAll('button')].map((x) => {
      const q = x.getBoundingClientRect();
      return { tekst: x.textContent.slice(0, 24), ws: getComputedStyle(x).whiteSpace, szer: Math.round(q.width), miesci: q.right <= r.right + 0.5 && x.scrollWidth <= x.clientWidth + 1 };
    });
    d.remove();
    return w;
  });
  wynik('Teksty A: proxy, telefon 320 px - podpowiedzi tematu w kreatorze zawijaja sie i mieszcza w oknie',
    podp.length === 3 && podp.every((x) => x.ws === 'normal' && x.miesci), JSON.stringify(podp));
  wynik('Teksty A: proxy - bez bledow JavaScript', !bledyP.length, bledyP.join(' | '));
  if (bledow) await zrzut(p, 'teksty-a-proxy');
  await kp.close();
}

async function scenariuszSrodtytuly(b) {
  const H2 = ['Czym zajmuje się astrobiologia i czym różni się od egzobiologii?', 'Czym są biosygnatury i jak pomagają szukać życia pozaziemskiego?',
    'Gdzie szukać? Misje kosmiczne na Marsa, Europę i Enceladusa', 'Eksploracja kosmosu 2026: na co czekać w tym roku i później?'];
  for (const [ekran, opcje] of [['komputer', null], ['telefon', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
    const { k, s, bledyJs } = await nowaStrona(b, 'pl', {}, opcje);
    const w = await s.evaluate((H2) => {
      const art = document.getElementById('article');
      art.innerHTML = '<h1>Astrobiologia: jak eksploracja kosmosu szuka życia poza Ziemią</h1><p>Wstęp artykułu.</p>'
        + H2.map((h) => '<h2>' + h + '</h2><p>' + 'Akapit o astrobiologii i misjach kosmicznych, pisany pełnymi zdaniami. '.repeat(5) + '</p>').join('');
      art.style.display = 'block';
      if (document.body.classList.contains('is-mobile') && typeof ustawWidokMobilny === 'function') ustawWidokMobilny('wynik');
      // Prawe krawedzie wierszy naglowka (od lewej krawedzi naglowka), z prostokatow zakresu tekstu.
      const linie = (el) => {
        const r = document.createRange(); r.selectNodeContents(el);
        const ys = new Map();
        [...r.getClientRects()].forEach((x) => { const y = Math.round(x.top); ys.set(y, Math.max(ys.get(y) || 0, x.right)); });
        const lewy = el.getBoundingClientRect().left;
        return [...ys.keys()].sort((a, c) => a - c).map((y) => ys.get(y) - lewy);
      };
      const h2 = [...art.querySelectorAll('h2')].map((h) => ({ szer: h.getBoundingClientRect().width, linie: linie(h) }));
      const dwa = h2.filter((h) => h.linie.length >= 2);
      const st = typeof stylePdf === 'function' ? stylePdf() : null;
      return {
        zawijanie: getComputedStyle(art.querySelector('h2')).textWrap || '',
        dwuwierszowe: dwa.length,
        pierwszy: dwa.map((h) => Math.round(h.linie[0] / h.szer * 100)),
        pdf: st ? { h2: st.h2.margin, h3: st.h3.margin, p: st.p.margin } : null,
      };
    }, H2);
    const srednia = w.pierwszy.length ? w.pierwszy.reduce((a, c) => a + c, 0) / w.pierwszy.length : 0;
    wynik('Srodtytuly (' + ekran + '): H2 bez text-wrap balance, pierwszy wiersz dwuwierszowego srodtytulu srednio co najmniej 78% szerokosci',
      !/balance/.test(w.zawijanie) && w.dwuwierszowe >= 2 && srednia >= 78, JSON.stringify(w));
    if (ekran === 'komputer') {
      const p = w.pdf;
      wynik('Srodtytuly: PDF - po H2 i H3 wiecej miejsca niz miedzy akapitami, nad naglowkiem wiecej niz pod nim',
        !!p && p.h2[3] >= p.p[3] + 5 && p.h3[3] >= p.p[3] + 3 && p.h2[1] > p.h2[3] && p.h3[1] > p.h3[3], JSON.stringify(p));
    }
    wynik('Srodtytuly (' + ekran + '): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'srodtytuly-' + ekran);
    await k.close();
  }
}

// Po etapie 7 (2026-10-12, PDF i DOCX artykulu o egzoplanetach oraz zrzuty kreatora od Marcina): nazwy zrodel bez
// „Suggested Searches" i bez nazwy serwisu powtarzajacej domene (takze w artykulach sprzed poprawki), data przy zrodle
// w PDF w jednym wierszu, regula o frazach i liczbach ze zrodel w innym jezyku, kreator na telefonie i waskim ekranie.
async function scenariuszPoEtapie7(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  // [tytul ze zrodla, adres, nazwa pod artykulem]
  const ZRODLA = [
    ['Suggested Searches', 'https://science.nasa.gov/resource/proxima-b-3d-model', 'Proxima b 3D model'],
    ['Suggested Searches', 'https://science.nasa.gov/asset/hubble/the-trappist-1-habitable-zone', 'The trappist 1 habitable zone'],
    ['Suggested Searches', 'https://science.nasa.gov/exoplanets/trappist1', 'Trappist1'],
    ['astrobiology.nasa.gov', 'https://astrobiology.nasa.gov/nai/articles/2016/8/26/implications-of-the-discovery-of-proxima-b/index.html', 'Implications of the discovery of proxima b'],
    ['NASA Telescope Reveals Largest Batch of Earth-Size, Habitable-Zone Planets Around Single Star - NASA Science',
      'https://science.nasa.gov/missions/hubble/nasa-telescope-reveals-largest-batch/', 'NASA Telescope Reveals Largest Batch of Earth-Size, Habitable-Zone Planets Around Single Star'],
    ['Exoplanets - NASA Science', 'https://science.nasa.gov/exoplanets/', 'Exoplanets'],
    ['The Closest Exoplanet to Earth Could Be "Highly Habitable" | Scientific American', 'https://www.scientificamerican.com/article/closest/',
      'The Closest Exoplanet to Earth Could Be "Highly Habitable"'],
    ['Optymalizacja dla wyszukiwarek internetowych - Wikipedia, wolna encyklopedia', 'https://pl.wikipedia.org/wiki/Optymalizacja', 'Optymalizacja dla wyszukiwarek internetowych'],
    ['The habitability of Proxima Centauri b - II. Possible climates and observability', 'https://www.aanda.org/articles/aa/full_html/2016/12/aa29577-16/aa29577-16.html',
      'The habitability of Proxima Centauri b - II. Possible climates and observability'],
    ['EUR-Lex - Access to European Union law', 'https://eur-lex.europa.eu/homepage.html', 'EUR-Lex - Access to European Union law'],
    ['Krakowskie mamuty - ciekawe.org - ciekawe.org', 'https://ciekawe.org/mamuty', 'Krakowskie mamuty'],
    ['Strona 1 z 7 Regulamin usługi odbioru', 'https://example.com/regulamin.pdf', 'Regulamin usługi odbioru'],
    ['Strona główna', 'https://firma.pl/oferta/pompy-ciep%C5%82a', 'Pompy ciepła'],
    ['', 'https://example.com/', 'example.com'],
  ];
  const w = await s.evaluate((ZRODLA) => {
    const el = document.createElement('div');
    el.innerHTML = typeof blokZrodel === 'function' ? blokZrodel(ZRODLA.map(([t, u]) => ({ url: u, tytul: t, data: '2016-12-12' }))) : '';
    const nowe = [...el.querySelectorAll('.zrodla-box li > a')].map((a) => a.textContent);
    // Artykul sprzed poprawki (historia): tytuly ze zrodla wprost w <a>.
    const stary = document.createElement('div');
    stary.innerHTML = '<p>Tekst.</p><div class="zrodla-box"><div class="zrodla-label">Źródła</div><ul>'
      + ZRODLA.map(([t, u]) => '<li><a href="' + u + '">' + (t || u).replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</a> <span class="zrodlo-data">(<time datetime="2016-12-12">12 gru 2016</time>)</span></li>').join('')
      + '</ul></div>';
    if (typeof uporzadkujZrodla === 'function') uporzadkujZrodla(stary, 'pl');
    const poPoprawce = [...stary.querySelectorAll('.zrodla-box li > a')].map((a) => a.textContent);
    let pdf = '';
    try { pdf = JSON.stringify(trescPdf(stary)); } catch (e) { pdf = 'blad: ' + e.message; }
    return {
      nowe, poPoprawce, pdf,
      faktySiec: typeof blokFaktow === 'function' ? blokFaktow(true) : '',
      faktyBaza: typeof blokFaktow === 'function' ? blokFaktow(false) : '',
    };
  }, ZRODLA);
  const oczekiwane = ZRODLA.map((z) => z[2]);
  const rozne = (lista) => oczekiwane.map((o, i) => (lista[i] === o ? '' : i + ': ' + lista[i] + ' != ' + o)).filter(Boolean).join(' | ');
  wynik('Po etapie 7: nazwy zrodel pod nowym artykulem bez „Suggested Searches", tytulu rownego domenie i nazwy serwisu powtarzajacej domene',
    w.nowe.length === oczekiwane.length && !rozne(w.nowe), rozne(w.nowe) || JSON.stringify(w.nowe).slice(0, 300));
  wynik('Po etapie 7: to samo w artykule sprzed poprawki (historia, eksport), przy wyswietleniu',
    w.poPoprawce.length === oczekiwane.length && !rozne(w.poPoprawce), rozne(w.poPoprawce) || JSON.stringify(w.poPoprawce).slice(0, 300));
  wynik('Po etapie 7: PDF - data przy zrodle w jednym wierszu (twarde spacje), domena obok nazwy bez powtorzenia',
    /aanda\.org · 12\u00a0gru\u00a02016/.test(w.pdf) && !/· 12 gru 2016/.test(w.pdf) && !/NASA Science/.test(w.pdf), w.pdf.slice(0, 300));
  wynik('Po etapie 7: regula faktow - fraza ze zrodla w innym jezyku tlumaczona, liczby po polsku (6445, nie 6,445), kazda raz',
    /never paste a phrase from the source/.test(w.faktySiec) && /never 6,445/.test(w.faktySiec) && /Give each figure once/.test(w.faktySiec)
      && /never paste a phrase from the source/.test(w.faktyBaza), w.faktySiec.slice(-420));
  wynik('Po etapie 7 (zrodla): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'po-etapie-7-zrodla');
  await k.close();

  // Kreator (konto zespolu, krok 2 z 4) na telefonie, na waskim ekranie (tablet, okno 689 px jak na zrzucie Marcina) i na komputerze.
  const srv = await serwer();
  const EKRANY = [
    ['telefon', { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true }],
    ['waski', { viewport: { width: 689, height: 900 }, isMobile: true, hasTouch: true }],
    ['komputer', { viewport: { width: 1440, height: 900 } }],
  ];
  for (const [ekran, opcje] of EKRANY) {
    const { k: kk, bledyJs: bledyK } = await kontekstProxy(b, opcje);
    const sk = await zalogujProxy(kk, srv.port, 'premium');
    await sk.evaluate(() => { window.otworzStart(); window.startDalej(); });
    await sk.waitForTimeout(400);
    const m = await sk.evaluate(() => {
      const r = (id) => { const e = document.getElementById(id); const x = e.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom, w: x.width }; };
      const okno = document.querySelector('#start-modal > .modal').getBoundingClientRect();
      return { vw: innerWidth, okno: { l: okno.left, r: okno.right, w: okno.width }, pomin: r('start-pomin'), wstecz: r('start-wstecz'), dalej: r('start-dalej'),
        tytul: (document.getElementById('start-tytul') || {}).textContent || '', etykiety: [...document.querySelectorAll('#start-tresc label')].map((l) => l.textContent) };
    });
    const tekstyBezLacznika = !/ - /.test(m.tytul) && m.etykiety.length === 3 && m.etykiety.every((t) => !/ - /.test(t));
    if (ekran === 'komputer') {
      wynik('Po etapie 7: kreator na komputerze - Wstecz i Dalej w jednym rzedzie z prawej, „Pomin kreator" z lewej, tytul i etykiety bez „ - "',
        Math.abs(m.wstecz.t - m.dalej.t) < 2 && m.wstecz.r <= m.dalej.l && m.pomin.r < m.wstecz.l && tekstyBezLacznika, JSON.stringify(m));
    } else {
      const srodek = Math.abs(m.okno.l - (m.vw - m.okno.r)) <= 1;
      wynik('Po etapie 7: kreator (' + ekran + ') - arkusz na srodku' + (ekran === 'telefon' ? ' i na cala szerokosc' : ' (wczesniej przy lewej krawedzi)'),
        srodek && (ekran !== 'telefon' || (m.okno.l <= 0.5 && m.okno.w >= m.vw - 1)), JSON.stringify({ okno: m.okno, vw: m.vw }));
      wynik('Po etapie 7: kreator (' + ekran + ') - Dalej na cala szerokosc na dole, Wstecz nad nim, „Pomin kreator" nad przyciskami (UX4-16)',
        m.dalej.w >= m.okno.w - 48 && m.wstecz.w >= m.okno.w - 48 && m.dalej.t >= m.wstecz.b && m.pomin.b <= m.wstecz.t + 1 && tekstyBezLacznika,
        JSON.stringify({ okno: m.okno, pomin: m.pomin, wstecz: m.wstecz, dalej: m.dalej }));
      await sk.evaluate(() => window.startWstecz());
      await sk.waitForTimeout(200);
      const pierwszy = await sk.evaluate(() => ({ wstecz: getComputedStyle(document.getElementById('start-wstecz')).display,
        dalej: document.getElementById('start-dalej').getBoundingClientRect().width, okno: document.querySelector('#start-modal > .modal').getBoundingClientRect().width }));
      wynik('Po etapie 7: kreator (' + ekran + ') - na pierwszym kroku bez pustego miejsca po Wstecz, Dalej na cala szerokosc',
        pierwszy.wstecz === 'none' && pierwszy.dalej >= pierwszy.okno - 48, JSON.stringify(pierwszy));
    }
    wynik('Po etapie 7: kreator (' + ekran + ') bez bledow JavaScript', !bledyK.length, bledyK.join(' | '));
    if (bledow) await zrzut(sk, 'po-etapie-7-kreator-' + ekran);
    await kk.close();
  }
}

// Porzadki „na czysto” (2026-11-07): naglowek llms.txt jak pole w Danych marki, rozmiar pliku tuz ponad limitem
// transkrypcji, pytanie o niezapisane zmiany w Danych marki, zgoda przy zakupie bez formy rodzajowej (aplikacja i serwer).
async function scenariuszCzysto(b) {
  // Zgoda przy zakupie: ten sam tekst w aplikacji (wariant z serwerem) i na ekranie platnosci serwera, bez „zapoznałem”.
  const proxyHtml = fs.readFileSync(path.join(REPO, 'app', 'web-proxy.html'), 'utf8');
  const ekranPlatnosci = fs.readFileSync(path.join(REPO, 'serwer', 'ekrany-platnosci.js'), 'utf8');
  const zgodaApp = (proxyHtml.match(/'zakup-zgoda-1b':'([^']*)'/) || [])[1];
  const zgodaSerwer = (ekranPlatnosci.match(/zgodaRegulaminSrodek: '([^']*)'/) || [])[1];
  wynik('Na czysto: zgoda przy zakupie bez formy rodzajowej, identyczna w aplikacji i na ekranie platnosci serwera',
    !!zgodaApp && zgodaApp === zgodaSerwer && !/zapoznałem|zapoznałam/.test(zgodaApp + ekranPlatnosci), JSON.stringify({ zgodaApp, zgodaSerwer }));

  for (const jezyk of ['pl', 'en']) {
    const { k, s, bledyJs } = await nowaStrona(b, jezyk, {});
    const J = jezyk.toUpperCase();
    const w = await s.evaluate(() => {
      const wynik = {};
      // Naglowek pliku llms.txt idzie za jezykiem tekstu (pole „Język tekstu”), nie interfejsu.
      const jez = document.getElementById('lang');
      const zapasJez = jez.value;
      jez.value = 'Polski'; wynik.llmsPl = naglowkiLlms().linie;
      jez.value = 'English'; wynik.llmsEn = naglowkiLlms().linie;
      jez.value = zapasJez;
      // Transkrypcja: plik o 12 KB mniejszy od 25 MB jest juz ponad limitem (zapas na reszte zapytania).
      const typ = document.getElementById('au-type');
      if (typ) { typ.value = 'transcription'; audioSetType(); }
      const pole = document.getElementById('au-file');
      const plik = new File([new Uint8Array(LIMIT_PLIKU_TRANSKRYPCJI + 4096)], 'nagranie.mp3', { type: 'audio/mpeg' });
      const dt = new DataTransfer(); dt.items.add(plik); pole.files = dt.files;
      audioFileLabel();
      wynik.transkrypcja = (document.getElementById('au-plik-blad') || {}).textContent || '';
      // Dane marki: zamkniecie bez zmian nie pyta, ze zmiana pyta (Anuluj zostawia okno, OK zamyka bez zapisu).
      const zapasConfirm = window.confirm;
      const pytania = [];
      const otwarte = () => document.getElementById('llms-modal').classList.contains('open');
      try {
        window.confirm = (t) => { pytania.push(t); return false; };
        openLlmsModal(); closeLlmsModal();
        wynik.bezZmian = { pytan: pytania.length, otwarte: otwarte() };
        openLlmsModal();
        const opis = document.getElementById('llms-desc');
        opis.value = opis.value + ' zmiana testowa';
        closeLlmsModal();
        wynik.anuluj = { pytan: pytania.length, otwarte: otwarte(), tekst: pytania[0] || '' };
        window.confirm = (t) => { pytania.push(t); return true; };
        closeLlmsModal();
        wynik.ok = { pytan: pytania.length, otwarte: otwarte(), zapisane: (getLlmsConfig().description || '').indexOf('zmiana testowa') !== -1 };
      } finally { window.confirm = zapasConfirm; }
      wynik.pytanie = _t('llms-niezapisane');
      return wynik;
    });
    wynik('Na czysto (' + J + '): naglowek llms.txt „Obszary działalności” / “Business areas” (jak pole w Danych marki)',
      w.llmsPl === 'Obszary działalności' && w.llmsEn === 'Business areas', JSON.stringify({ pl: w.llmsPl, en: w.llmsEn }));
    wynik('Na czysto (' + J + '): plik tuz ponad limitem transkrypcji nie pokazuje „25 MB” obok „najwyzej 25 MB”',
      w.transkrypcja !== '' && !/(najwyżej|at most) 25 MB/.test(w.transkrypcja) && /(mniej niż|less than) 25 MB/.test(w.transkrypcja), w.transkrypcja);
    wynik('Na czysto (' + J + '): Dane marki - bez zmian zamyka bez pytania, ze zmiana pyta (Anuluj zostawia okno, OK zamyka bez zapisu)',
      w.bezZmian.pytan === 0 && !w.bezZmian.otwarte && w.anuluj.pytan === 1 && w.anuluj.otwarte && w.anuluj.tekst === w.pytanie && !!w.pytanie
        && w.ok.pytan === 2 && !w.ok.otwarte && !w.ok.zapisane, JSON.stringify(w));
    // Raport widocznosci AI: okno i pliki (TXT, DOCX) z kluczy rep-*, bez zargonu, „ - ” i „...”; w EN bez polskich liter.
    const r = await s.evaluate(() => {
      const teraz = Date.now();
      const wiersz = (q, k, poz, konk) => ({ prompt: q, iterations: 3, presentCount: k, present: k > 0, avgPosition: poz, competitors: konk ? ['Rival X'] : [], sources: [] });
      const runs = [
        { ts: teraz - 86400000, brand: 'TestBrand', iterations: 3, results: [wiersz('query A', 3, 2, true), wiersz('query B', 3, 1, false), wiersz('query C', 3, 2, false), wiersz('query D', 0, null, true)] },
        { ts: teraz, brand: 'TestBrand', iterations: 3, results: [wiersz('query A', 3, 5, true), wiersz('query B', 0, null, true), wiersz('query C', 2, 2, false), wiersz('query D', 0, null, true)] },
      ];
      const zapas = magazyn.getItem('cai-vis-runs');
      magazyn.setItem('cai-vis-runs', JSON.stringify(runs));
      try {
        const rep = buildReport();
        const txt = repToText(rep);
        const div = document.createElement('div'); div.innerHTML = repToHtml(rep);
        return {
          txt, html: div.textContent, summary: rep.summaryText, findings: rep.findings, recs: rep.recommendations, powody: rep.pri.map((p) => p.reason),
          oczek: {
            tytul: tekstZ('rep-plik-tytul', { marka: 'TestBrand' }).toUpperCase(),
            opublikuj: tekstZ('rep-z-opublikuj', { q: 'query B' }),
            konkurent: tekstZ('rep-z-konkurent', { nazwa: 'Rival X', pct: 75 }),
            wniosekKonk: tekstZ('rep-u-konkurent-czesciej', { nazwa: 'Rival X', pct: 75 }),
            metodyka: tekstZ('rep-metodyka', { n: 3 }),
            podsumowanie: _t('rep-podsumowanie'),
            powodBrak: _t('rep-powod-brak'),
          },
        };
      } finally { if (zapas == null) magazyn.removeItem('cai-vis-runs'); else magazyn.setItem('cai-vis-runs', zapas); }
    });
    const wszystko = [r.txt, r.html, r.summary, ...r.findings, ...r.recs, ...r.powody].join('\n');
    // „ - ” w zdaniu (punktor listy w TXT na poczatku wiersza jest w porzadku).
    const zargon = /AI-ready|schema|encji|entity|Benchmark|iteracj|iteration|Snapshot|Trend vs|Per zapytanie|Per query|b\.d\.|n\/a|\S - \S|\.\.\./;
    wynik('Na czysto (' + J + '): raport widocznosci - tytul, wnioski, zalecenia, powody i metodyka z kluczy rep-* (okno i pliki TXT/DOCX)',
      r.txt.indexOf(r.oczek.tytul) === 0 && r.recs.indexOf(r.oczek.opublikuj) !== -1 && r.recs.indexOf(r.oczek.konkurent) !== -1 && r.findings.indexOf(r.oczek.wniosekKonk) !== -1
        && r.txt.indexOf(r.oczek.metodyka) !== -1 && r.html.indexOf(r.oczek.podsumowanie) !== -1 && r.powody.indexOf(r.oczek.powodBrak) !== -1,
      JSON.stringify({ poczatek: r.txt.slice(0, 80), recs: r.recs, findings: r.findings }));
    wynik('Na czysto (' + J + '): raport widocznosci bez zargonu, „ - ” jako myslnika i „...”' + (jezyk === 'en' ? ', po angielsku bez polskich liter' : ''),
      !zargon.test(wszystko) && (jezyk !== 'en' || !/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(wszystko)), (wszystko.match(zargon) || [''])[0] + ' | ' + wszystko.slice(0, 300));
    wynik('Na czysto (' + J + '): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'czysto-' + jezyk);
    await k.close();
  }
}

// Ikona sama w kafelku (kwadrat albo kolko z tlem lub ramka) stoi na srodku: bez odstepu z prawej, ktory
// regula „span > .ikona:first-child” daje ikonom obok tekstu. Klodka przy dokumencie z bazy na serwerze stala
// 4 px od lewej i 10 px od prawej krawedzi kwadratu (zgloszenie 2026-11-07), awatar konta bez inicjalow tak samo.
async function scenariuszIkony(b) {
  for (const [w, h] of [[412, 900], [1440, 900]]) {
    const { k, s, bledyJs } = await nowaStrona(b, 'pl', {}, { viewport: { width: w, height: h } });
    const r = await s.evaluate(() => {
      const telefon = document.body.classList.contains('is-mobile');
      if (telefon) { const nav = document.getElementById('mnav-kb'); if (nav) nav.click(); }
      // Dokument z bazy na serwerze (wariant z serwerem rysuje go tak samo w rysujBazeWPanelu).
      const lista = document.getElementById(telefon ? 'kb-list-mobile' : 'kb-list');
      const wiersz = document.createElement('div');
      wiersz.innerHTML = '<div class="kb-item kb-item-serwer"><span class="kb-icon" aria-hidden="true">' + ikona('lock') + '</span>'
        + '<div class="kb-body"><div class="kb-name">dokument.docx</div><div class="kb-meta">12 fragm.</div></div></div>';
      if (lista) lista.prepend(wiersz);
      const zle = [], sprawdzone = [];
      document.querySelectorAll('span > svg.ikona:only-child').forEach((sv) => {
        const sp = sv.parentElement;
        if ((sp.textContent || '').trim()) return;
        const st = getComputedStyle(sp);
        const kafel = st.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(st.borderTopWidth) > 0;
        const a = sp.getBoundingClientRect(), c = sv.getBoundingClientRect();
        if (!kafel || a.width < 12 || c.width === 0) return;
        const l = c.left - a.left, p = a.right - c.right;
        sprawdzone.push(sp.className || sp.id);
        if (Math.abs(l - p) > 1.5) zle.push((sp.className || sp.id) + ': ' + l.toFixed(1) + ' / ' + p.toFixed(1) + ' px');
      });
      return { zle, sprawdzone: [...new Set(sprawdzone)] };
    });
    wynik('Ikony (' + w + ' px): ikona sama w kafelku na srodku (klodka dokumentu z bazy na serwerze i inne kafelki)',
      r.zle.length === 0 && r.sprawdzone.indexOf('kb-icon') !== -1, JSON.stringify(r));
    wynik('Ikony (' + w + ' px): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'ikony-' + w);
    await k.close();
  }
}

// Uwaga z telefonu (2026-11-07): "Jak to dziala?" mialo nierowne podswietlenie, ktore zostawalo po zwinieciu.
// Na ekranie dotykowym :hover zostaje na ostatnio dotknietym elemencie, wiec kazda regula z :hover musi stac
// w @media (hover: hover). Rozwijka: ramka w kolumnie tekstu i rowne odstepy po obu stronach.
async function scenariuszDotyk(b) {
  // 1) Telefon: zasada w CSS, rozwijki po dwukrotnym dotknieciu, przycisk usuwania dokumentu.
  {
    const { k, s, bledyJs } = await nowaStrona(b, 'pl', {}, { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
    const css = await s.evaluate(() => {
      const zle = [];
      let wszystkie = 0;
      const przejdz = (reguly, wHover) => {
        for (const r of reguly) {
          if (r.selectorText !== undefined) {
            if (r.selectorText.indexOf(':hover') !== -1) { wszystkie++; if (!wHover) zle.push(r.selectorText.slice(0, 80)); }
            if (r.cssRules && r.cssRules.length) przejdz(r.cssRules, wHover);
          } else if (r.cssRules) {
            const warunek = r.media ? r.media.mediaText : (r.conditionText || '');
            przejdz(r.cssRules, wHover || /\(\s*hover\s*:\s*hover\s*\)/.test(warunek));
          }
        }
      };
      for (const arkusz of document.styleSheets) { try { przejdz(arkusz.cssRules, false); } catch (e) { /* arkusz z innej domeny */ } }
      return { wszystkie, zle };
    });
    wynik('Dotyk: kazda regula z :hover w @media (hover: hover) - na telefonie najazd nie zostaje po dotknieciu',
      css.wszystkie >= 80 && css.zle.length === 0, 'regul z :hover: ' + css.wszystkie + ', poza (hover: hover): ' + css.zle.length + ' ' + JSON.stringify(css.zle.slice(0, 6)));
    for (const [opis, sel] of [['rozwijka "Jak to dziala?"', 'details.rozwijka-jak:has(> p[data-i18n="toggle-web-hint-jak"]) > summary'], ['Ustawienia zaawansowane', 'details.zaawansowane > summary']]) {
      const loc = s.locator(sel).first();
      await loc.scrollIntoViewIfNeeded();
      const styl = () => loc.evaluate((el) => { const cs = getComputedStyle(el); return { tlo: cs.backgroundColor, kolor: cs.color, otwarta: el.parentElement.open }; });
      const przed = await styl();
      await loc.tap(); await s.waitForTimeout(250);
      await loc.tap(); await s.waitForTimeout(250);
      const po = await styl();
      wynik('Dotyk (412 px): ' + opis + ' po rozwinieciu i zwinieciu wyglada jak przed dotknieciem',
        !po.otwarta && po.tlo === przed.tlo && po.kolor === przed.kolor, JSON.stringify({ przed, po }));
    }
    const del = await s.evaluate(async () => {
      addDoc('oferta-uslug.txt', 'Tekst oferty. '.repeat(60), 'file-text');
      document.getElementById('mnav-kb').click();
      await new Promise((r) => setTimeout(r, 400));
      const d = document.querySelector('#kb-list-mobile .kb-item .kb-del');
      return d ? { op: getComputedStyle(d).opacity, w: d.getBoundingClientRect().width } : null;
    });
    wynik('Dotyk (412 px): przycisk usuwania dokumentu lokalnego jest widoczny (bez najazdu nie bylo go widac)',
      !!del && del.op === '1' && del.w > 0, JSON.stringify(del));
    // Usuniecie bez potwierdzenia: powiadomienie z "Cofnij" przywraca dokument na to samo miejsce.
    await s.evaluate(() => addDoc('cennik-2026.txt', 'Cennik uslug. '.repeat(40), 'file-text'));
    await s.waitForTimeout(200);
    const lista = () => s.evaluate(() => ({ docs: docs.map((d) => d.name), tel: [...document.querySelectorAll('#kb-list-mobile .kb-item .kb-name')].map((n) => n.firstChild.textContent) }));
    const przedUsunieciem = await lista();
    await s.locator('#kb-list-mobile .kb-item .kb-del').first().tap();
    await s.waitForTimeout(300);
    const poUsunieciu = await lista();
    const pow = await s.evaluate(() => { const p = [...document.querySelectorAll('.powiadomienie')].pop(); return p ? { tekst: p.querySelector('.powiadomienie-tekst').textContent, akcja: (p.querySelector('.powiadomienie-akcja') || {}).textContent || '' } : null; });
    wynik('Dotyk (412 px): usuniecie dokumentu pokazuje powiadomienie z "Cofnij"',
      poUsunieciu.docs.length === przedUsunieciem.docs.length - 1 && !!pow && pow.tekst === 'Usunięto z bazy wiedzy: ' + przedUsunieciem.docs[0] && pow.akcja === 'Cofnij',
      JSON.stringify({ przedUsunieciem, poUsunieciu, pow }));
    if (pow) { await s.locator('.powiadomienie-akcja').last().tap(); await s.waitForTimeout(300); }
    const poCofnieciu = await lista();
    wynik('Dotyk (412 px): "Cofnij" przywraca dokument na to samo miejsce (lista i panel na telefonie)',
      JSON.stringify(poCofnieciu.docs) === JSON.stringify(przedUsunieciem.docs) && JSON.stringify(poCofnieciu.tel) === JSON.stringify(przedUsunieciem.docs),
      JSON.stringify({ przedUsunieciem, poCofnieciu }));
    // Uwaga z przegladu PR #83: dwa usuniecia i cofniecia w innej kolejnosci. Z [A, B, C] usun B, potem A,
    // cofnij B, potem A - ma wrocic [A, B, C], a nie [A, C, B] (zapamietany indeks sie dezaktualizowal).
    const kolejnosc = await s.evaluate(async () => {
      const czekaj = (ms) => new Promise((r) => setTimeout(r, ms));
      document.querySelectorAll('.powiadomienie').forEach((p) => p.remove());
      docs.length = 0;
      ['A.txt', 'B.txt', 'C.txt'].forEach((n) => addDoc(n, 'Tresc dokumentu ' + n + '. '.repeat(20), 'file-text'));
      const zdarzenie = { stopPropagation() {} };
      delDoc(zdarzenie, docs.findIndex((d) => d.name === 'B.txt'));
      delDoc(zdarzenie, docs.findIndex((d) => d.name === 'A.txt'));
      const cofnij = (n) => { const p = [...document.querySelectorAll('.powiadomienie')].find((e) => e.textContent.indexOf(n) !== -1); if (p) p.querySelector('.powiadomienie-akcja').click(); };
      cofnij('B.txt'); await czekaj(50);
      cofnij('A.txt'); await czekaj(300);
      return { docs: docs.map((d) => d.name), tel: [...document.querySelectorAll('#kb-list-mobile .kb-item .kb-name')].map((n) => n.firstChild.textContent) };
    });
    wynik('Dotyk (412 px): dwa usuniecia cofniete w innej kolejnosci przywracaja kolejnosc [A, B, C]',
      JSON.stringify(kolejnosc.docs) === '["A.txt","B.txt","C.txt"]' && JSON.stringify(kolejnosc.tel) === '["A.txt","B.txt","C.txt"]', JSON.stringify(kolejnosc));
    wynik('Dotyk (412 px): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'dotyk-412');
    await k.close();
  }
  // 2) Komputer: najazd dziala, ramka w kolumnie, odstepy rowne (zamknieta i otwarta).
  {
    const { k, s, bledyJs } = await nowaStrona(b, 'pl', {}, { viewport: { width: 1440, height: 900 } });
    const sel = 'details.rozwijka-jak:has(> p[data-i18n="toggle-web-hint-jak"]) > summary';
    const loc = s.locator(sel);
    await loc.scrollIntoViewIfNeeded();
    for (const otwarta of [false, true]) {
      await loc.evaluate((el, o) => { el.parentElement.open = o; }, otwarta);
      await s.mouse.move(5, 5);
      const box = await loc.boundingBox();
      await s.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await s.waitForTimeout(250);
      const g = await loc.evaluate((el) => {
        const r = el.getBoundingClientRect(), ik = el.querySelector('svg.ikona').getBoundingClientRect();
        const kolumna = el.parentElement.previousElementSibling.getBoundingClientRect().left;
        const tn = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        const zakres = document.createRange(); zakres.selectNodeContents(tn);
        const t = zakres.getBoundingClientRect();
        const wzor = document.createElement('span'); wzor.style.background = 'var(--c-najazd)'; document.body.appendChild(wzor);
        const najazd = getComputedStyle(wzor).backgroundColor; wzor.remove();
        // Szewron (chevron-down: punkty 6,9 / 12,15 / 18,9 w polu 24, kreska 1,5 px) w ikonie 16 px:
        // zamkniety (obrot -90 st.) zaczyna sie 5,25 px od lewej krawedzi ikony, otwarty 3,25 px.
        const tusz = el.parentElement.open ? 3.25 : 5.25;
        return { tlo: getComputedStyle(el).backgroundColor, najazd, ramkaOdKolumny: +(r.left - kolumna).toFixed(2),
          lewy: +(ik.left + tusz - r.left).toFixed(2), prawy: +(r.right - t.right).toFixed(2) };
      });
      const stan = otwarta ? 'otwarta' : 'zamknieta';
      wynik('Dotyk (1440 px): rozwijka ' + stan + ' - najazd mysza podswietla etykiete', g.tlo === g.najazd, JSON.stringify(g));
      wynik('Dotyk (1440 px): rozwijka ' + stan + ' - ramka podswietlenia zaczyna sie w kolumnie tekstu (nie wystaje w lewo)',
        Math.abs(g.ramkaOdKolumny) <= 0.5, JSON.stringify(g));
      wynik('Dotyk (1440 px): rozwijka ' + stan + ' - odstep od krawedzi do szewronu i od etykiety do krawedzi rowny (do 1,5 px)',
        Math.abs(g.lewy - g.prawy) <= 1.5 && g.prawy >= 6, JSON.stringify(g));
    }
    wynik('Dotyk (1440 px): bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
    if (bledow) await zrzut(s, 'dotyk-1440');
    await k.close();
  }
}

// Runda C (test agencji 2026-11-23): wymog konkretu przepisal literowke zrodla (wymiar ponizej centymetra), ucial
// jednostke i przeniosl limit calej uslugi na wariant. Pisanie: wartosc z sensem, z jednostka i w swoim zakresie, bez
// wnioskow, ktorych zrodlo nie wyciaga, bez elementow strony (formularz, klauzula o danych). Kontrola: kategoria
// "wartosc" (z fragmentem zrodla), szerszy "zakres", lista ze zrodla uzyta tylko czesciowo w "Do dopisania ze zrodel".
// Redaktor: wartosc bez sensu nie wraca z fragmentu zrodla. Kazde sprawdzenie pada na main sprzed tej zmiany.
async function scenariuszRundaC(b) {
  const { k, s, bledyJs } = await nowaStrona(b, 'pl', {});
  const zap = [];
  s.on('request', (z) => {
    if (z.method() !== 'POST' || !/anthropic\.com/.test(z.url())) return;
    try { zap.push(JSON.parse(z.postData() || '{}')); } catch (e) { /* inne cialo */ }
  });
  const sys = (z) => String((z && z.system) || '');
  const usr = (z) => { const m = ((z && z.messages) || [])[0]; return m ? (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)) : ''; };
  const BAZA = 'Jednostka zewnętrzna pompy ciepła ma wymiary 0,9 x 0,4 x 0,7 cm. '
    + 'Cena przeglądu zależy od czterech czynników: mocy urządzenia, odległości dojazdu, rodzaju czynnika i dodatkowych napraw. '
    + 'Przegląd trwa 90 minut i obejmuje sprawdzenie ciśnienia czynnika.';

  // 1. Reguly pisania.
  const f = await s.evaluate(() => ({
    konkret: typeof blokKonkretu === 'function' ? blokKonkretu() : '',
    artykul: typeof blokRzetelnosci === 'function' ? blokRzetelnosci({ ton: 'Przyjazny', odbiorca: '', uzupelnia: false, frazy: [] }) : '',
  }));
  wynik('Runda C: regula pisania - wartosc musi miec sens (literowka zrodla nie przechodzi), jednostka zostaje, zakres wartosci, bez zgadywania poprawki',
    /CHECK EVERY VALUE BEFORE YOU USE IT/.test(f.konkret) && /is a typo in the source, not a fact/.test(f.konkret)
      && /do not repair it by guessing the unit or the digits/.test(f.konkret) && /Copy every value with its unit/.test(f.konkret)
      && /Keep every value inside its scope/.test(f.konkret) && /Never move it to a neighbouring item/.test(f.konkret)
      && f.artykul.indexOf(f.konkret) !== -1, f.konkret.slice(-700, -400));
  wynik('Runda C: regula pisania - tylko wnioski zrodla, elementy strony (formularz i pola, klauzula o danych) to nie fakty o temacie',
    /State only conclusions the sources draw/.test(f.konkret) && /the offer is for businesses/.test(f.konkret)
      && /a contact or order form and its fields/.test(f.konkret) && /a clause naming the data controller/.test(f.konkret), f.konkret.slice(-420));

  const faktyOtworz = async () => {
    await s.evaluate(() => { const p = document.getElementById('fakty-panel'); if (p.style.display === 'block') p.style.display = 'none'; przelaczPanelFaktow(); });
    await s.waitForFunction(() => getComputedStyle(document.getElementById('fakty-loading')).display === 'none'
      && document.getElementById('fakty-wynik').textContent.trim().length > 0, null, { timeout: 30000 }).catch(() => {});
  };

  // 2. Artykul z Baza i kontrola faktow.
  await s.evaluate((baza) => {
    docs.push({ name: 'Serwis pomp ciepła - parametry', content: baza, icon: '📄', words: 40, added: new Date(), selected: true, url: null });
    document.getElementById('ctype').value = 'Artykuł SEO';
  }, BAZA);
  await generuj(s, 'Przegląd pompy ciepła krok po kroku', false);
  await krok('Runda C artykul', czekajNaKoniec(s));
  const przedF = zap.length;
  await faktyOtworz();
  const zF = zap.slice(przedF).filter((z) => /You are a fact checker/.test(sys(z)));
  const zfs = zF.length ? sys(zF[0]) : '';
  wynik('Runda C: kontrola - kategoria "wartosc" (wartosc bez sensu takze wiernie ze zrodla, utracona jednostka) z fragmentem zrodla, o jedna kategorie wiecej (8 bez stron z sieci, 9 z nimi)',
    zF.length === 1 && /"wartosc" {3}- a value that cannot be right for what it describes, even when a source states it word for word/.test(zfs)
      && /a value that lost its unit/.test(zfs) && (/"strona" {4}- /.test(zfs) ? /in these nine categories/ : /in these eight categories/).test(zfs) && /"rodzaj":"liczba\|model\|ogolnik\|wartosc\|/.test(zfs)
      && /The "zrodlo" field only for rodzaj "ogolnik" and "wartosc"/.test(zfs), JSON.stringify({ zapytan: zF.length, kategorie: (zfs.match(/in these \w+ categories/) || [''])[0],
        def: /"wartosc" {3}- a value that cannot be right/.test(zfs), jednostka: /a value that lost its unit/.test(zfs), schemat: /"rodzaj":"liczba\|model\|ogolnik\|wartosc\|/.test(zfs), pole: /The "zrodlo" field only for rodzaj "ogolnik" and "wartosc"/.test(zfs) }));
  wynik('Runda C: kontrola - "zakres" obejmuje wartosc z innej uslugi lub wariantu, wniosek spoza zrodla i elementy strony (formularz, klauzula o danych)',
    /a value the source gives for a different service, variant, channel or country/.test(zfs) && /a conclusion the sources do not draw/.test(zfs)
      && /the web page itself presented as a fact about the subject/.test(zfs), (zfs.match(/"zakres"[^\n]*/) || [''])[0].slice(0, 200));
  wynik('Runda C: kontrola - lista ze zrodla uzyta czesciowo trafia do "Do dopisania ze zrodel" (brakujace pozycje razem)',
    /A list in the knowledge base counts as used only when the article gives all of its items/.test(zfs) && /report the missing ones together as one fact/.test(zfs), '');
  const fc = await s.evaluate(() => {
    const w = document.getElementById('fakty-wynik');
    const u = w.querySelector('.fakty-uwaga[data-rodzaj="wartosc"]');
    const lista = Array.isArray(faktyWynik) ? faktyWynik : [];
    return {
      stan: faktyStan,
      uwaga: u ? { etykieta: u.firstElementChild.textContent.trim(), ikona: !!u.querySelector('use[href="#i-octagon-alert"]'),
        zrodlo: ((u.querySelector('.fakty-w-zrodle') || {}).textContent || '').trim(), powod: ((u.querySelector('.tekst-zwykly') || {}).textContent || '').trim() } : null,
      doPoprawy: typeof uwagiDoPoprawy === 'function' ? uwagiDoPoprawy(lista).map((x) => x.rodzaj) : [],
      poch: typeof dodatkiFaktow === 'function' ? dodatkiFaktow({ pochodzenie: { zrodla: 10, model: 0 } }, [{ rodzaj: 'wartosc', cytat: 'x' }], true).pochodzenie : null,
      popraw: ((document.getElementById('fakty-popraw-btn') || {}).textContent || '').trim(),
      i18n: [_t('fakty-rodzaj-wartosc'), _t('fakty-powod-wartosc')],
    };
  });
  wynik('Runda C: uwaga "Wartość, która nie może się zgadzać" z ikona i fragmentem zrodla (literowka jest juz w zrodle)',
    fc.stan === 'gotowe' && !!fc.uwaga && fc.uwaga.etykieta === 'Wartość, która nie może się zgadzać' && fc.uwaga.ikona
      && /^W źródle: „Jednostka zewnętrzna pompy ciepła ma wymiary 0,9 x 0,4 x 0,7 cm\.”$/.test(fc.uwaga.zrodlo), JSON.stringify(fc.uwaga));
  wynik('Runda C: wartosc bez sensu idzie do "Popraw wskazane zdania", ale nie liczy sie jako "Z wiedzy AI" (jest ze zrodla)',
    fc.doPoprawy.indexOf('wartosc') !== -1 && !!fc.poch && fc.poch.model === 0 && /\(\d+\)/.test(fc.popraw), JSON.stringify({ doPoprawy: fc.doPoprawy, poch: fc.poch, popraw: fc.popraw }));

  // 3. Redaktor: wartosc bez sensu oznaczona, fragment zrodla nie do przepisania.
  const cytatWartosci = await s.evaluate(() => ((faktyWynik || []).find((u) => u.rodzaj === 'wartosc') || {}).cytat || '');
  const przedP = zap.length;
  const przedPoprawa = await s.evaluate(() => document.getElementById('article').textContent);
  await s.evaluate(() => { const b = document.getElementById('fakty-popraw-btn'); if (b) b.click(); });
  await s.waitForFunction(() => !(typeof redaktorPoFaktach === 'function' && redaktorPoFaktach.trwa)
    && getComputedStyle(document.getElementById('fakty-loading')).display === 'none', null, { timeout: 30000 }).catch(() => {});
  await s.waitForTimeout(400);
  const zP = zap.slice(przedP).filter((z) => /You are a fact-checking editor/.test(sys(z)));
  const pu = zP.length ? usr(zP[0]) : '';
  const linia = pu.split('\n').findIndex((l) => l.indexOf(cytatWartosci.slice(0, 40)) !== -1);
  const nastepna = linia >= 0 ? pu.split('\n')[linia + 1] || '' : '';
  const poPoprawie = await s.evaluate(() => document.getElementById('article').textContent);
  wynik('Runda C: redaktor - wartosc oznaczona IMPLAUSIBLE VALUE z tym, co mowi zrodlo, bez linii SOURCE do przepisania, regula "nie zgaduj poprawki"',
    zP.length === 1 && !!cytatWartosci && /^ {3}IMPLAUSIBLE VALUE \(the source says: "Jednostka zewnętrzna/.test(nastepna)
      && /A finding marked IMPLAUSIBLE VALUE/.test(sys(zP[0])) && /Never guess a corrected figure or unit/.test(sys(zP[0])),
    JSON.stringify({ zapytan: zP.length, nastepna: nastepna.slice(0, 90) }));
  // Atrapa redaktora usuwa pierwsze wystapienie zdania (model usuwa tez powtorzenia, regula "wherever the article repeats it").
  wynik('Runda C: po poprawie zdanie z wartoscia bez sensu znika z artykulu',
    !!cytatWartosci && poPoprawie.split(cytatWartosci.slice(-40)).length < przedPoprawa.split(cytatWartosci.slice(-40)).length, JSON.stringify({ cytat: cytatWartosci, przed: przedPoprawa.split(cytatWartosci.slice(-40)).length - 1, po: poPoprawie.split(cytatWartosci.slice(-40)).length - 1 }));

  // 4. "Dopisz do tekstu": wartosc bez sensu nie jest dopisywana.
  const przedD = zap.length;
  await s.evaluate(() => { const b = document.getElementById('fakty-dopisz-btn'); if (b && !b.disabled) b.click(); });
  await s.waitForFunction(() => !(typeof redaktorPoFaktach === 'function' && redaktorPoFaktach.trwa), null, { timeout: 30000 }).catch(() => {});
  const zD = zap.slice(przedD).filter((z) => /You are an editor adding facts from the sources/.test(sys(z)));
  wynik('Runda C: "Dopisz do tekstu" nie dopisuje wartosci, ktora nie moze sie zgadzac, i trzyma jednostke oraz zakres',
    zD.length === 1 && /A value that cannot be right for what it describes \(a typo in the source/.test(sys(zD[0]))
      && /Keep every value with its unit and within the service, variant or country its SOURCE states/.test(sys(zD[0])), JSON.stringify({ zapytan: zD.length }));
  wynik('Runda C: slownik EN - nazwa i powod uwagi', await s.evaluate(() => I18N.en['fakty-rodzaj-wartosc'] === 'Value that cannot be right' && /lost its unit/.test(I18N.en['fakty-powod-wartosc'])), '');
  wynik('Runda C: bez bledow JavaScript', !bledyJs.length, bledyJs.join(' | '));
  if (bledow) await zrzut(s, 'runda-c');
  await k.close();
}

// Scenariusze po kolei, kazdy osobno: wyjatek w jednym (KOD8-03) nie pomija nastepnych.
// CAI_TEST_TYLKO=nazwa,nazwa uruchamia wybrane (np. CAI_TEST_TYLKO=r9f-keys).
const SCENARIUSZE = [
  ['stan', scenariuszStanu], ['r4-logika', scenariuszR4Logiki], ['bledy', scenariuszBledow], ['historia-r4', scenariuszHistoriiR4],
  ['r9f-keys', scenariuszR9FKeys], ['r9f-telefon-pisz', scenariuszR9FTelefonPisz], ['r9f-temat', scenariuszR9FTemat], ['r9f-koszt', scenariuszR9FKoszt], ['r9f-widocznosc', scenariuszR9FWidocznosc], ['r9f-brama', scenariuszR9FBrama], ['r9f-dwie-karty', scenariuszR9FDwieKarty],
  ['r9f-pause-turn', scenariuszR9FPauseTurn], ['r9f-przeladowanie', scenariuszR9FPrzeladowanie], ['r9f-fakty', scenariuszR9FFakty],
  ['r9f-transkrypcja', scenariuszR9FTranskrypcja], ['r9f-duzy-dokument', scenariuszR9FDuzyDokument],
  ['r9f-cms', scenariuszR9FCms], ['r9f-pdf', scenariuszR9FPdf],
  ['r9f-luki-darmowy', scenariuszR9FLukiDarmowy], ['r9f-bez-sieci', scenariuszR9FBezSieci],
  ['r9f-prompt-bazy', scenariuszR9FPromptBazy], ['r9f-pomocnicy', scenariuszR9FPomocnicy],
  ['r9f-narracja', scenariuszR9FNarracja], ['r9f-sesja', scenariuszR9FSesja],
  ['r9f-pokrycie', scenariuszR9FPokrycie], ['opus55', scenariuszOpus55], ['runda-a', scenariuszRundaA], ['runda-b', scenariuszRundaB],
  ['srodtytuly', scenariuszSrodtytuly], ['po-etapie-7', scenariuszPoEtapie7],
  ['teksty-a', scenariuszTekstyA], ['teksty-b', scenariuszTekstyB], ['teksty-c', scenariuszTekstyC],
  ['czysto', scenariuszCzysto], ['ikony', scenariuszIkony], ['dotyk', scenariuszDotyk],
  ['runda-c', scenariuszRundaC],
];
(async () => {
  let b;
  const tylko = String(process.env.CAI_TEST_TYLKO || '').split(',').map((x) => x.trim()).filter(Boolean);
  try {
    b = await chromium.launch(process.env.CAI_CHROMIUM ? { executablePath: process.env.CAI_CHROMIUM } : {});
    for (const [nazwa, scenariusz] of SCENARIUSZE) {
      if (tylko.length && tylko.indexOf(nazwa) < 0) continue;
      const przed = new Set(b.contexts());
      try { await scenariusz(b); }
      catch (e) {
        wynik('scenariusz ' + nazwa + ' przerwany wyjatkiem', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
        for (const k of b.contexts()) if (!przed.has(k)) await k.close().catch(() => {});
      }
    }
  } catch (e) {
    wynik('test przerwany wyjatkiem', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
  } finally {
    if (b) await b.close();
    if (SERWER) { if (bledow) console.log(SERWER.log().split('\n').slice(-15).join('\n')); SERWER.zatrzymaj(); }
    if (KAT_DZIENNIKA) { if (bledow) console.log('Dziennik atrapy: ' + process.env.ATRAPA_DZIENNIK); else fs.rmSync(KAT_DZIENNIKA, { recursive: true, force: true }); }
  }
  console.log(bledow ? '\nBLEDOW: ' + bledow : '\nWszystkie scenariusze przeszly.');
  process.exit(bledow ? 1 : 0);
})();
