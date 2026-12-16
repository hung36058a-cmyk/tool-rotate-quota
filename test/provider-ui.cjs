const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  ({ chromium } = require(path.join(process.env.APPDATA,'npm/node_modules/@playwright/cli/node_modules/playwright')));
}

(async () => {
  const { createRouterServer } = await import('../src/server.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-provider-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, '{"providers":[]}');
  const { server, configStore } = createRouterServer({ configPath });
  const browser = await chromium.launch({headless:true});
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const page = await browser.newPage({ viewport: { width: 380, height: 700 } });
    page.on('pageerror', console.error);
    page.setDefaultTimeout(5000);
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.click('[data-view="providers"]');
    await page.waitForSelector('#providerList .empty');
    await page.click('#btnAddProvider');
    await page.fill('#fName','Custom');
    await page.selectOption('#fType','anthropic-api');
    await page.fill('#fBaseUrl','https://example.test');
    assert.equal(await page.textContent('#urlPreview'), 'Gửi tới https://example.test/v1/messages');
    await page.fill('.k-secret','fake-test-key');
    await page.uncheck('.k-enabled');
    await page.click('#providerForm [type=submit]');
    await page.waitForSelector('.key-pill.k-err');
    await page.click('[data-act=test]');
    await page.check('.k-enabled');
    await page.selectOption('#fType','openai-compat');
    assert.equal(await page.inputValue('#fBaseUrl'),'https://example.test');
    await page.fill('#fBaseUrl','https://example.test/v1/chat/completions/');
    page.once('dialog', d => d.accept());
    await page.click('#providerForm [type=submit]');
    await page.waitForSelector('#providerModal',{state:'hidden'});
    const [saved] = configStore.get().providers;
    assert.equal(saved.baseUrl,'https://example.test/v1');
    assert.equal(saved.type,'openai-compat');
    assert.equal(saved.apiKeys[0].key,'fake-test-key');
    assert.equal(saved.apiKeys[0].enabled,true);
    page.once('dialog', d => d.dismiss());
    await page.click('[data-act=delete]');
    assert.equal(configStore.get().providers.length,1);
    page.once('dialog', d => d.accept());
    await page.click('[data-act=delete]');
    await page.waitForSelector('#providerList .empty');
    assert.equal(configStore.get().providers.length,0);
    console.log('Provider UI OK');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(err => { console.error(err); process.exit(1); });
