const fs=require('fs'),path=require('path'),assert=require('node:assert/strict'),os=require('os');
let chromium;
try { ({chromium}=require('playwright')); } catch {
  ({chromium}=require(path.join(process.env.APPDATA,'npm/node_modules/@playwright/cli/node_modules/playwright')));
}
(async()=>{
 const {createRouterServer}=await import('../src/server.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qr-ui-')),configPath=path.join(dir,'config.json');
 fs.writeFileSync(configPath,JSON.stringify({providers:['A','B'].map(id=>({type:'gemini-cli',id,name:'Provider '+id,cliCommand:process.execPath,cliArgs:['-e',"let s='';process.stdin.on('data',b=>s+=b);process.stdin.on('end',()=>process.stdout.write('Kết quả '+(s.includes('project123') && s.includes('Nội dung nhớ lâu')?'đã nhớ':'mới')+'\\n[[QR_MEMORY]]\\nTóm tắt'));"]}))}));
 const {server,state,configStore,memory}=createRouterServer({configPath});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({headless:true});
 try{
 const page=await browser.newPage({viewport:{width:408,height:715}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4500);
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.testClipboard=text}}}));
 await page.goto(url+'/?mini=1');
 await page.waitForSelector('#activity.ok');
 await page.waitForSelector('#useMemoryRow:not([hidden])',{state:'attached'});
 const shortcutStatus=async(registered,phase)=> {
  const r=await fetch(url+'/api/shortcut/status',{method:'POST',body:JSON.stringify({registered,phase})});
  assert.equal(r.status,200);
 };
 await shortcutStatus(true,'');
 await page.waitForFunction(()=>document.querySelector('#shortcutStatus').textContent.includes('Sẵn sàng'));
 await shortcutStatus(false,'review');
 await page.waitForFunction(()=>document.querySelector('#shortcutStatus').textContent.includes('chờ duyệt'));
 await page.click('#memoryPanel summary');
 const other=memory.importClaude({title:'Other',context_summary:'unrelated'});
 await page.waitForFunction(()=>document.querySelector('#thread').options.length===2);
 assert.equal(await page.inputValue('#thread'),'');
 memory.change(other,{remove:true});
 await page.waitForFunction(()=>document.querySelector('#thread').options.length===1);
 await page.click('#memoryPanel summary');
 await page.click('#direct summary');
 await page.check('#useMemory');
 await page.fill('#prompt','project123');
 await page.click('#send');
 await page.waitForSelector('#copyDraft:visible');
 await page.waitForFunction(()=>document.querySelector('#thread').value.length>0);
 assert.equal(await page.textContent('#reply'),'Kết quả mới');
 await page.click('#copyDraft');
 assert((await page.evaluate(()=>window.testClipboard)).includes('Tóm tắt'));
 await page.click('#memoryPanel summary');
 await page.fill('#threadName','Nhóm A');
 await page.fill('#notes','Nội dung nhớ lâu');
 await page.click('#saveNotes');
 await page.waitForFunction(()=>document.querySelector('#thread option:checked').textContent.startsWith('Nhóm A'));
 await page.click('[data-view="providers"]');
 await page.click('[data-act=up][data-id=B]');
 await page.waitForFunction(()=>document.querySelector('[data-act=up]').dataset.id==='B');
 assert.equal(configStore.get().providers[0].id,'B');
 await page.click('[data-view="control"]');
 await page.fill('#prompt','Tiếp tục');
 await page.click('#send');
 await page.waitForFunction(()=>document.querySelector('#reply').textContent==='Kết quả đã nhớ');
 assert.equal(state.history[0].activeProviderId,'B');
 await page.waitForFunction(()=>document.querySelectorAll('#turns details').length===2);
 await page.setViewportSize({width:345,height:710});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth));

 await page.locator('#turns summary').first().click();
 await page.locator('#turns button').first().click();
 await page.waitForSelector('#outputModal:not(.hidden)');
 await page.click('#btnCloseOutputModal');
 page.on('dialog',d=>d.accept());await page.click('#forget');
 await page.waitForFunction(()=>document.querySelector('#thread').options.length===1);
 assert.deepEqual(errors,[]);
 console.log('UI OK: two CLI providers, priority, summary, notes, recall, output, delete, small screen');
 }finally{
 for(const out of state.savedOutputs.values())fs.rmSync(out.filePath,{force:true});
 fs.rmSync(dir,{recursive:true,force:true});await browser.close();server.close();
 }
})().catch(e=>{console.error(e);process.exit(1)});
