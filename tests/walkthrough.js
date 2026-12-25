// 瀏覽器走查：在本機模擬站的主控台貼上後執行 await walk()，以真正的按鈕點擊跑完五項任務。
window.walk=async(stopAt='')=>{
 const w=ms=>new Promise(r=>setTimeout(r,ms));
 const b=(t,sel='button')=>{const x=[...document.querySelectorAll(sel)].find(e=>e.offsetParent&&!e.disabled&&(e.getAttribute('aria-label')||e.textContent).trim().startsWith(t));if(!x)throw Error('找不到按鈕：'+t);x.click()};
 const opt=(name,ok)=>{for(let i=0;i<4;i++){const k=Object.keys(model).find(k=>model[k].name===name);if(draft[k]===model[k].goal)return;const o=[...document.querySelectorAll('#kiosk .opt')].find(e=>e.firstChild.textContent===name).querySelectorAll('button');(mode[1]==='a'?o[model[k].goal>draft[k]?1:0]:o[model[k].goal]).click()}};
 const stop=x=>{if(stopAt===x)throw Error('停在 '+x)};
 for(let i=0;i<20&&!hostsReady;i++)await w(100);$('host').selectedIndex=1;$('age').value=25;$('gender').value='女';$('familiar').value='普通';$('consent').checked=true;$('startButton').click();await w(800);
 b('開始此任務');stop('home');b('辣味雞腿堡 套餐');await w(350);b('OREO','.pick');b('黃金地瓜','.pick');stop('meal');b('無糖綠茶','.pick');b('加入訂單');stop('cart');b('送出本項');
 b('開始此任務');b('取消餐點');b('BLT 嫩脆雞腿堡 套餐');b('脆皮雞腿','.pick');b('辣','.flavor button');b('田園沙拉','.pick');b('零卡可樂','.pick');b('加入訂單');b('送出本項');
 b('開始此任務');b('客製化漢堡');await w(350);['番茄醬','番茄（兩片）','厚切培根','環保餐具'].forEach(opt);stop('edit');b('客製完成');b('客製化飲料');opt('冰塊');await w(350);stop('drink');b('客製完成');stop('cart3');b('送出本項');
 b('開始此任務');b('電子優惠券');await w(350);stop('coupon');b('掃描器','#hardware button');b('返回訂單');b('送出本項');
 b('開始此任務');b('訂單完成');b('信用卡');b('個人發票');await w(350);stop('checkout');b('確認付款');stop('card');b('刷卡機','#hardware button');stop('paid');b('列印發票');await w(900);stop('invoice');b('返回首頁');b('完成操作');stop('survey');
 new Set([...document.querySelectorAll('#questionForm input[type=radio]')].map(x=>x.name)).forEach(n=>{const r=document.querySelectorAll('[name='+n+']');r[r.length-1].checked=true});
 b('送出問卷');await w(600);
 return {id:lastRun.id,correct:lastRun.completed_correctly,wrong:lastRun.total_wrong,tasks:lastRun.tasks.map(t=>[t.clicks,t.wrong,t.missing]),status:$('saveStatus').textContent};
};
