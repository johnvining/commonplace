// Builds the "Save to Commonplace" bookmarklet for logged-in sites:
// it runs on the article page (where the reader's session works),
// strips the DOM down to content + meta, and POSTs the HTML to the
// scoped-token save endpoint. The token can save articles and nothing
// else; rotating it kills every copy of this bookmarklet.
//
// The script is a plain string (no function.toString, so bundling
// cannot break it) with origin/token embedded via JSON.stringify.
// Keep it free of template literals and closing-script sequences.
export function buildSaveBookmarklet(origin: string, token: string): string {
  const script = [
    '(function(){',
    'var ORIGIN=' + JSON.stringify(origin) + ';',
    'var TOKEN=' + JSON.stringify(token) + ';',
    'var old=document.getElementById("commonplace-save-overlay");',
    'if(old)old.remove();',
    'var box=document.createElement("div");',
    'box.id="commonplace-save-overlay";',
    'box.style.cssText="position:fixed;top:16px;right:16px;z-index:2147483647;max-width:340px;padding:12px 14px;background:#1c1c1e;color:#f5f5f5;font:14px/1.45 -apple-system,Helvetica,Arial,sans-serif;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.35);cursor:pointer";',
    'box.textContent="Saving to Commonplace...";',
    'box.onclick=function(){box.remove()};',
    'document.body.appendChild(box);',
    'function show(msg,path){box.textContent="";var s=document.createElement("span");s.textContent=msg;box.appendChild(s);',
    'if(path){var a=document.createElement("a");a.href=ORIGIN+path;a.target="_blank";a.rel="noreferrer";a.textContent=" Open";a.style.color="#8ab4ff";a.onclick=function(e){e.stopPropagation()};box.appendChild(a);}}',
    'try{',
    'var clone=document.documentElement.cloneNode(true);',
    'var strip=clone.querySelectorAll("script,style,link,iframe,noscript,svg,form,button,input,select,textarea");',
    'for(var i=0;i<strip.length;i++)strip[i].remove();',
    'var walker=document.createTreeWalker(clone,128);var comments=[];',
    'while(walker.nextNode())comments.push(walker.currentNode);',
    'for(var j=0;j<comments.length;j++)comments[j].remove();',
    'var html="<!doctype html>\\n"+clone.outerHTML;',
    'if(html.length>3500000){',
    'var cands=document.querySelectorAll("article,main,[role=main]");var best=null;',
    'for(var k=0;k<cands.length;k++){if(!best||(cands[k].textContent||"").length>(best.textContent||"").length)best=cands[k];}',
    'var metas="";var metaEls=document.querySelectorAll("head meta");',
    'for(var m=0;m<metaEls.length;m++)metas+=metaEls[m].outerHTML;',
    'var title=(document.title||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");',
    'html="<!doctype html><html><head><meta charset=\\"utf-8\\"><title>"+title+"</title>"+metas+"</head><body>"+(best?best.outerHTML:document.body.innerHTML)+"</body></html>";}',
    '}catch(e){show("Could not read this page: "+e.message);return;}',
    'fetch(ORIGIN+"/api/article/save",{method:"POST",headers:{"Content-Type":"application/json","X-Commonplace-Save-Token":TOKEN},body:JSON.stringify({url:location.href,html:html})})',
    '.then(function(r){return r.json().catch(function(){return{ok:false,message:"HTTP "+r.status}}).then(function(d){return{status:r.status,data:d}});})',
    '.then(function(res){var d=res.data;',
    'if(d&&d.ok){show((d.outcome==="upgraded"?"Upgraded existing article: ":d.existed?"Already saved, kept existing text: ":"Saved new article: ")+(d.title||"article"),d.readerPath);}',
    'else{show("Save failed: "+((d&&d.message)||("HTTP "+res.status)));}})',
    '.catch(function(e){show("Save failed: "+e.message);});',
    '})();',
  ].join('')
  return 'javascript:' + script
}
