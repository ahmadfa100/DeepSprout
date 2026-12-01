import vm from 'node:vm';
import fs from 'node:fs';
import {seed,snapshotForTests,dispatch} from '../../../src/DeepSprout.Web/wwwroot/src/workspaces/store.js';
export function fixture(){
 const values=new Map();let failing='';const storage={getItem:k=>values.get(k)||null,setItem(k,v){if(failing==='*'||failing===k)throw new Error('QuotaExceededError');values.set(k,String(v));},removeItem:k=>values.delete(k)};globalThis.localStorage=storage;snapshotForTests(seed());
 return {values,storage,fail:k=>{failing=k;},register:(name='Personal A')=>dispatch('member.register',{name,email:name.replaceAll(' ','').toLowerCase()+'@round2a.test',consent:true})};
}
export function page(storage){
 const context=vm.createContext({console,URL,URLSearchParams,Date,Math,JSON,Promise,localStorage:storage,sessionStorage:{getItem:()=>null,setItem(){}},location:{search:'',pathname:'/src/pages/member/onboarding/onboarding.html',href:'http://localhost/src/pages/member/onboarding/onboarding.html',hostname:'localhost'},document:{getElementById:()=>null,readyState:'loading',currentScript:{src:'http://localhost/src/js/data/account.js'},body:null,addEventListener(){},querySelectorAll:()=>[]},CustomEvent:class{constructor(type){this.type=type;}},addEventListener(){},dispatchEvent(){},fetch:async url=>({ok:true,json:async()=>JSON.parse(fs.readFileSync(new URL('../../../src/DeepSprout.Web/wwwroot/'+new URL(url).pathname.replace(/^\//,''),import.meta.url),'utf8'))})});context.window=context;
 for(const file of ['js/data/personal-access.js','js/utils/storage.js','js/data/account.js'])vm.runInContext(fs.readFileSync(new URL('../../../src/DeepSprout.Web/wwwroot/src/'+file,import.meta.url),'utf8'),context);return context;
}
export function setupJournal(account) {
 if (!account.profile().goal) account.mutate({type:'setup.save',
   goal:{id:'reduce-scrolling',label:'Spend less time on short-video feeds'},
   setup:{availableDays:'3',offlineInterests:['walking']}});
}
