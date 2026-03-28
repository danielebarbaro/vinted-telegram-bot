import puppeteer from 'puppeteer-core';
import { spawn, execSync } from 'child_process';
import path from 'path';
import http from 'http';

let browser = null;
let page = null;
let chromeProcess = null;

const VINTED_DOMAIN = process.env.VINTED_DOMAIN || 'https://www.vinted.it';
const BROWSER_DATA_DIR = process.env.BROWSER_DATA_DIR || './browser-data';
const DEBUG_PORT = 9222;

function findChromePath() {
  const paths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];

  for (const p of paths) {
    try {
      execSync(`test -f "${p}"`);
      return p;
    } catch {}
  }

  return null;
}

function getDebuggerUrl() {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${DEBUG_PORT}/json/version`, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data).webSocketDebuggerUrl);
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Browser lifecycle
// ---------------------------------------------------------------------------

export async function launchBrowser() {
  if (browser) return page;

  const chromePath = findChromePath();
  if (!chromePath) {
    throw new Error('Chrome/Chromium not found. Install Google Chrome.');
  }

  console.log(`[browser] Launching Chrome: ${chromePath}`);

  // Launch Chrome as a normal process with remote debugging
  chromeProcess = spawn(chromePath, [
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${path.resolve(BROWSER_DATA_DIR)}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
  ], { stdio: 'ignore', detached: false });

  // Wait for Chrome's debug port to be ready
  let wsUrl;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    try {
      wsUrl = await getDebuggerUrl();
      if (wsUrl) break;
    } catch {}
  }

  if (!wsUrl) {
    throw new Error('Chrome did not start in time. Check if another instance is running.');
  }

  // Connect Puppeteer to the already-running Chrome (no automation flags injected)
  browser = await puppeteer.connect({
    browserWSEndpoint: wsUrl,
    defaultViewport: null,
  });

  const pages = await browser.pages();
  page = pages[0] || await browser.newPage();
  return page;
}

export async function closeBrowser() {
  if (browser) {
    browser.disconnect();
    browser = null;
    page = null;
  }
  if (chromeProcess) {
    chromeProcess.kill();
    chromeProcess = null;
  }
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

export async function openHomepage() {
  const p = await launchBrowser();
  await p.goto(VINTED_DOMAIN, { waitUntil: 'networkidle2', timeout: 30_000 });
}

export async function takeScreenshot() {
  const p = await launchBrowser();
  const screenshotPath = `/tmp/vinted_screenshot_${Date.now()}.png`;
  await p.screenshot({ path: screenshotPath, fullPage: false });
  return screenshotPath;
}

// ---------------------------------------------------------------------------
// Category helpers
// ---------------------------------------------------------------------------

export async function fetchCategories() {
  const p = await launchBrowser();

  // Vai alla pagina di creazione item per caricare le categorie
  await p.goto(`${VINTED_DOMAIN}/items/new`, { waitUntil: 'networkidle2', timeout: 30_000 });
  await sleep(3000);

  // Prova a estrarre le categorie dal DOM o dallo stato React/Rails
  const categories = await p.evaluate(() => {
    // Metodo 1: Cerca nello store Rails
    const storeEl = document.querySelector('[data-js-react-on-rails-store="MainStore"]');
    if (storeEl) {
      try {
        const store = JSON.parse(storeEl.textContent);
        if (store?.catalogs) return store.catalogs;
      } catch {}
    }

    // Metodo 2: Cerca nel __NEXT_DATA__
    const nextData = document.querySelector('script#__NEXT_DATA__');
    if (nextData) {
      try {
        const data = JSON.parse(nextData.textContent);
        if (data?.props?.pageProps?.catalogs) return data.props.pageProps.catalogs;
      } catch {}
    }

    return null;
  });

  return categories;
}

// ---------------------------------------------------------------------------
// Listing creation — DOM-based (come fa SellerAider)
// ---------------------------------------------------------------------------

export async function createListing({ title, description, price, categoryPath, photosPaths }) {
  const p = await launchBrowser();

  // 1. Naviga alla pagina di creazione
  console.log('[vinted] Navigating to /items/new ...');
  await p.goto(`${VINTED_DOMAIN}/items/new`, { waitUntil: 'networkidle2', timeout: 30_000 });
  await sleep(3000);

  // 2. Upload foto
  console.log(`[vinted] Uploading ${photosPaths.length} photos ...`);
  await uploadPhotos(p, photosPaths);

  // 3. Compila titolo
  console.log('[vinted] Filling title ...');
  await fillField(p, 'title', title);

  // 4. Compila descrizione
  console.log('[vinted] Filling description ...');
  await fillField(p, 'description', description);

  // 5. Seleziona categoria
  console.log('[vinted] Selecting category ...');
  await selectCategory(p, categoryPath);

  // 6. Compila prezzo
  console.log('[vinted] Filling price ...');
  await fillField(p, 'price', price);

  // 7. Screenshot del risultato (non invia il form automaticamente)
  await sleep(2000);
  const screenshotPath = await takeScreenshot();

  return { success: true, screenshotPath };
}

// ---------------------------------------------------------------------------
// DOM interaction helpers
// ---------------------------------------------------------------------------

async function uploadPhotos(p, photoPaths) {
  // Cerca l'input file (nascosto) nella pagina
  const fileInput = await p.$('input[type="file"][accept*="image"]');
  if (!fileInput) {
    // Prova a cliccare sull'area di upload per forzare la comparsa dell'input
    const uploadArea = await p.$('[data-testid="photo-upload"], [class*="photo-upload"], [class*="dropzone"]');
    if (uploadArea) await uploadArea.click();
    await sleep(1000);
  }

  const input = await p.$('input[type="file"]');
  if (!input) {
    throw new Error('Impossibile trovare il campo upload foto. Fai uno screenshot per debug.');
  }

  // Carica tutti i file in una volta
  await input.uploadFile(...photoPaths);
  await sleep(2000 + photoPaths.length * 1000); // aspetta il processing
}

async function fillField(p, fieldName, value) {
  // Strategia multi-selettore: prova vari selettori comuni di Vinted
  const selectors = getSelectorsForField(fieldName);

  for (const selector of selectors) {
    const el = await p.$(selector);
    if (el) {
      // Pulisci il campo
      await el.click({ clickCount: 3 });
      await sleep(200);
      await el.press('Backspace');
      await sleep(200);

      // Scrivi carattere per carattere (più naturale)
      await el.type(String(value), { delay: randomDelay(30, 80) });
      await sleep(500);
      return true;
    }
  }

  console.warn(`[vinted] Campo "${fieldName}" non trovato con nessun selettore`);
  return false;
}

async function selectCategory(p, categoryPath) {
  // categoryPath è un array tipo ["Donna", "Abbigliamento", "Top e magliette"]
  if (!categoryPath || categoryPath.length === 0) return false;

  // Clicca sul campo categoria
  const categoryButton = await p.$(
    '[data-testid="catalog-select"], [class*="category"] button, [class*="catalog"] button, button[class*="select"]'
  );
  
  if (categoryButton) {
    await categoryButton.click();
    await sleep(1000);
  }

  // Naviga la gerarchia delle categorie
  for (const cat of categoryPath) {
    await sleep(500);
    
    // Cerca il testo della categoria nei bottoni/link visibili
    const found = await p.evaluate((catName) => {
      const elements = document.querySelectorAll('button, a, li, [role="option"], [role="menuitem"]');
      for (const el of elements) {
        if (el.textContent.trim().toLowerCase().includes(catName.toLowerCase())) {
          el.click();
          return true;
        }
      }
      return false;
    }, cat);

    if (!found) {
      console.warn(`[vinted] Categoria "${cat}" non trovata nel DOM`);
      return false;
    }
    await sleep(1000);
  }

  return true;
}

function getSelectorsForField(fieldName) {
  const map = {
    title: [
      '#title',
      'input[name="title"]',
      '[data-testid="title-input"] input',
      '[class*="title"] input',
      'input[placeholder*="titolo"]',
      'input[placeholder*="Titolo"]',
      'input[placeholder*="title"]',
    ],
    description: [
      '#description',
      'textarea[name="description"]',
      '[data-testid="description-input"] textarea',
      '[class*="description"] textarea',
      'textarea[placeholder*="descrizione"]',
      'textarea[placeholder*="Descrizione"]',
      'textarea[placeholder*="description"]',
      'textarea',
    ],
    price: [
      '#price',
      'input[name="price"]',
      '[data-testid="price-input"] input',
      '[class*="price"] input',
      'input[placeholder*="prezzo"]',
      'input[placeholder*="Prezzo"]',
      'input[placeholder*="price"]',
      'input[inputmode="decimal"]',
      'input[type="number"]',
    ],
  };
  return map[fieldName] || [];
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randomDelay(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
