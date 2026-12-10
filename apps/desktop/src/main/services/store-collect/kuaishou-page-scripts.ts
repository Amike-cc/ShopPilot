import { KUAISHOU_FIELDS } from '@shared/kuaishou-collect'

/**
 * 快手经营页的页面脚本（只读）。
 *
 * 为什么单独成文件：采集器、样例页验证、以后的排查工具都要用**同一份**读数脚本。
 * 复制一份到测试里迟早会和线上版本漂移（改了一个选择器、测试还在测旧字符串），
 * 所以这里只保留"生成脚本文本"这一件事，采集器与验证工具都从这里拿。
 *
 * 约束（与 P2.0/P2.1 结论一致）：
 *  - 只查 DOM、只读文本，不点、不写、不碰接口；
 *  - 标签用**精确文本**匹配（页面有「商品成交金额」这类重复表头，模糊匹配会读错）；
 *  - 值从标签向上最多 6 层找"比标签更长的文本"，截断 40 字（卡片里还有「较上周期」对照行）；
 *  - 日期优先从「实时」向上找包含「近7日」与「-」的容器。
 */

const NEWLINE = String.fromCharCode(10)

export function kuaishouStateScript(): string {
  const labels = KUAISHOU_FIELDS.map(field => field.label)
  const controls = ['实时', '近1日', '近7日', '近30日']
  return [
    '(function(){',
    'var LABELS=' + JSON.stringify(labels) + ';',
    'var CONTROLS=' + JSON.stringify(controls) + ';',
    'function vis(el){var cs=getComputedStyle(el);if(cs.display==="none"||cs.visibility==="hidden"||Number(cs.opacity)===0)return false;var r=el.getBoundingClientRect();return r.width>0&&r.height>0}',
    'function byExact(text){var all=document.querySelectorAll("div,span");for(var i=0;i<all.length;i++){var el=all[i];if((el.textContent||"").trim()===text&&vis(el))return el}return null}',
    'var controlStates=CONTROLS.map(function(label){var el=byExact(label);if(!el)return {label:label,found:false};var cs=getComputedStyle(el);return {label:label,found:true,color:cs.color,bg:cs.backgroundColor,hover:el.matches(":hover")}});',
    'var dateText="";var node=byExact("实时");for(var i=0;i<6&&node;i++){var text=String(node.innerText||"").trim();if(text.indexOf("近7日")>=0&&text.indexOf("-")>=0){dateText=text;break}node=node.parentElement}',
    'var fields=LABELS.map(function(label){var el=byExact(label);if(!el)return {label:label,found:false,raw:null};var n=el;for(var i=0;i<6&&n;i++){var text=String(n.innerText||"").trim();if(text.length>label.length){var candidate=text.replace(label,"").trim();if(candidate&&candidate.length<=40)return {label:label,found:true,raw:candidate}}n=n.parentElement}return {label:label,found:false,raw:null}});',
    'return {url:location.href,clientW:document.documentElement.clientWidth,clientH:document.documentElement.clientHeight,dateText:dateText,controls:controlStates,fields:fields};',
    '})()'
  ].join(NEWLINE)
}

export function kuaishouPointScript(label: string): string {
  return [
    '(function(){',
    'var label=' + JSON.stringify(label) + ';',
    'var all=document.querySelectorAll("div,span");',
    'for(var i=0;i<all.length;i++){var el=all[i];if((el.textContent||"").trim()!==label)continue;var r=el.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;var x=Math.round(r.left+r.width/2);var y=Math.round(r.top+r.height/2);var hit=document.elementFromPoint(x,y);if(!hit||!(hit===el||el.contains(hit)))return {ok:false,reason:"NOT_HIT"};return {ok:true,x:x,y:y}}',
    'return {ok:false,reason:"NOT_FOUND"}',
    '})()'
  ].join(NEWLINE)
}
