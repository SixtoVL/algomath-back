import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import puppeteer from 'puppeteer'
import type { Browser } from 'puppeteer'

const require = createRequire(import.meta.url)
const katexDir = path.dirname(require.resolve('katex/dist/katex.min.css'))

const PRINT_CSS = `
  :root {
    --shiki-light: #24292e; --shiki-light-bg: #ffffff;
    --shiki-light-font-style: normal; --shiki-light-font-weight: normal;
    --shiki-light-text-decoration: none;
  }
  * { box-sizing: border-box; }
  body {
    font-family: system-ui, 'Segoe UI', Roboto, sans-serif;
    font-size: 12pt; line-height: 1.6; color: #111;
    margin: 0; padding: 0;
  }
  h1, h2, h3, h4 { line-height: 1.25; break-after: avoid; }
  pre, blockquote, table, figure { break-inside: avoid; }
  pre {
    padding: 12pt; overflow-x: visible; white-space: pre-wrap;
    border: 1pt solid #ddd; border-radius: 6pt; background: #fafafa;
  }
  pre code { font-family: ui-monospace, Consolas, monospace; font-size: 9.5pt; }
  code:not(pre code) {
    font-family: ui-monospace, Consolas, monospace; font-size: 0.9em;
    background: #f4f4f4; padding: 1pt 4pt; border-radius: 3pt;
  }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { border: 1pt solid #ccc; padding: 5pt 8pt; text-align: left; }
  th { background: #f4f4f4; }
  a { color: #1d4ed8; text-decoration: none; }
  .shiki, .shiki span {
    color: var(--shiki-light) !important;
    background-color: var(--shiki-light-bg) !important;
  }
`

export interface PdfInput {
  title: string
  html: string
}

let browserPromise: Promise<Browser> | null = null

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none'],
    })
  }
  return browserPromise
}

export async function closePdfBrowser(): Promise<void> {
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null)
    await browser?.close().catch(() => undefined)
    browserPromise = null
  }
}

function buildDocument(input: PdfInput, assetBase: string): string {
  const escaped = input.title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><base href="${assetBase}"><link rel="stylesheet" href="/katex.min.css"><title>${escaped}</title></head><body><h1>${escaped}</h1>${input.html}</body></html>`
}

let assetServer: ReturnType<typeof createServer> | null = null
let assetBaseUrl = ''

async function getAssetBase(): Promise<string> {
  if (assetBaseUrl) return assetBaseUrl
  const MIME: Record<string, string> = {
    '.css': 'text/css',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
  }
  assetServer = createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url ?? '').split('?')[0])
      const safe = path.basename(urlPath)
      const filePath = urlPath.startsWith('/fonts/')
        ? path.join(katexDir, 'fonts', safe)
        : path.join(katexDir, 'katex.min.css')
      const data = await fs.readFile(filePath)
      const ext = path.extname(filePath).toLowerCase()
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' })
      res.end(data)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolve) => assetServer?.listen(0, '127.0.0.1', resolve))
  const address = assetServer?.address() as AddressInfo | null
  assetBaseUrl = `http://127.0.0.1:${address?.port ?? 0}/`
  return assetBaseUrl
}

export async function renderTopicPdf(input: PdfInput): Promise<Buffer> {
  const browser = await getBrowser()
  const base = await getAssetBase()
  const page = await browser.newPage()
  try {
    await page.setContent(buildDocument(input, base), {
      waitUntil: 'load',
      timeout: 30000,
    })
    await page.addStyleTag({ content: PRINT_CSS })
    await page.emulateMediaType('print')
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '18mm', bottom: '18mm', left: '15mm', right: '15mm' },
    })
    return Buffer.from(pdf)
  } finally {
    await page.close().catch(() => undefined)
  }
}
