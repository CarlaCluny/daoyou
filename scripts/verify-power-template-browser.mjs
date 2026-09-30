import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import puppeteer from '/root/.npm/_npx/4b4c857f6efdfb61/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js';
const fixtures=JSON.parse(await fs.readFile('output/admin-ui-fixtures.json','utf8'));
assert.equal(fixtures.testOnly,true);assert.equal(fixtures.origin,'http://localhost:38209');
const browser=await puppeteer.launch({executablePath:'/root/.cache/puppeteer/chrome/linux-152.0.7977.75/chrome-linux64/chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
const page=await browser.newPage();page.setDefaultTimeout(20000);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
async function cookie(actor){await page.deleteCookie(...await page.cookies());await page.setCookie(...actor.cookie.split('; ').map(raw=>{const i=raw.indexOf('=');return {name:raw.slice(0,i),value:raw.slice(i+1),url:fixtures.origin,httpOnly:true,sameSite:'Lax'};}));}
async function click(text){const h=await page.evaluateHandle(t=>[...document.querySelectorAll('button')].find(x=>x.getClientRects().length&&x.textContent.trim()===t),text);assert.ok(h.asElement(),text);await h.asElement().click();}
async function overflow(){const v=await page.evaluate(()=>({w:innerWidth,d:document.documentElement.scrollWidth,dialog:[...document.querySelectorAll('dialog[open]')].map(x=>[x.clientWidth,x.scrollWidth])}));assert.ok(v.d<=v.w+1,JSON.stringify(v));for(const [a,b] of v.dialog)assert.ok(b<=a+1,JSON.stringify(v));}
try{
await page.goto(fixtures.origin+'/admin/power-templates');await page.waitForFunction(()=>location.pathname==='/login');console.log('PASS anonymous protected');
await cookie(fixtures.normal);await page.goto(fixtures.origin+'/admin/power-templates');await page.waitForFunction(()=>!location.pathname.startsWith('/admin'));console.log('PASS normal protected');
await cookie(fixtures.admin);
for(const width of [390,430,768,1440]){
await page.setViewport({width,height:900});await page.goto(fixtures.origin+'/admin/power-templates');
await page.waitForFunction(()=>document.querySelectorAll('select option').length===36);
await click('搜索玩家');await page.waitForFunction(()=>document.body.innerText.includes('隔离界面道友'));
const h=await page.evaluateHandle(id=>[...document.querySelectorAll('button')].find(x=>x.textContent.includes(id)),fixtures.normal.cultivatorId);await h.asElement().click();
await click('预览满配方案');await page.waitForSelector('dialog[open]');await page.waitForFunction(()=>document.querySelector('dialog[open]')?.innerText.includes('洗髓'));
await overflow();await page.screenshot({path:'output/power-template-candidate/ui-'+width+'.png'});console.log('PASS layout and preview '+width);
await click('返回调整');
}
assert.deepEqual(errors,[]);console.log('PASS no browser errors');
}finally{await browser.close();}
