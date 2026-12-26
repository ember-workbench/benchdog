#!/usr/bin/env node
// Renders docs/site/social-card.png, the image that link previews show (og:image), from the landing page:
// its logo, its name, its title and the drawing of the app. So the image has no text of its own.
// After an edit of the title or the drawing, run it with the Playwright library of the machine:
//
//   node scripts/social-card.mjs
/* global document, getComputedStyle -- the functions of evaluate run in the page */
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const site = new URL('../docs/site/', import.meta.url)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'dark' })
await page.goto(new URL('index.html', site).href)
await page.evaluate(() => {
  const name = document.querySelector('.wb-tool').textContent.trim()
  const accent = getComputedStyle(document.querySelector('.wb-page'))
  const title = document.querySelector('h1').textContent.replace(/\s+/g, ' ').trim()
  const app = document.querySelector('.stage .fg').cloneNode(true)
  // 1040px is the width of the drawing, and 1088px is the width between the edges of the card.
  app.style.margin = '0'
  app.style.zoom = String(1088 / 1040)
  const card = document.createElement('div')
  card.className = 'wb-page'
  card.style.cssText = `position: fixed; inset: 0; z-index: 99; overflow: hidden; padding: 52px 56px 0; background: #1b1c1e;
    --a: ${accent.getPropertyValue('--a')}; --at: ${accent.getPropertyValue('--at')}`
  card.innerHTML = `<div style="display: flex; align-items: center; gap: 14px; font: 600 26px/1 Inter, sans-serif">
      <img src="logo.svg" alt="" width="44" height="44" /><span></span></div>
    <p style="margin: 26px 0 36px; max-width: 1040px; font: 500 58px/1.08 Inter, sans-serif; letter-spacing: -0.03em; text-wrap: balance; color: #ededee"></p>
    <div class="stage" style="margin: 0"></div>`
  card.querySelector('span').textContent = name
  card.querySelector('p').textContent = title
  card.querySelector('.stage').append(app)
  document.body.append(card)
})
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(500)
await page.screenshot({ path: fileURLToPath(new URL('social-card.png', site)) })
await browser.close()
console.log('social-card: wrote docs/site/social-card.png')
