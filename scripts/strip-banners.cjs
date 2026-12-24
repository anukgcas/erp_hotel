// Removes outage banners ("Internet is back", "cannot reach server") and versions the demo.css link.
const fs=require("fs"),path=require("path");
(function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,f.name);
 if(f.isDirectory())walk(p);else if(f.name==="index.html"){let h=fs.readFileSync(p,"utf8"),o=h;
 h=h.replace(/<div class="bg-amber-400 p-3 text-slate-900">Internet is back[\s\S]*?<\/div>/g,"")
  .replace(/<div role="alert" class="bg-red-(600|700)[^"]*">[\s\S]*?<\/div>/g,"")
  .replace(/\/demo\.css(\?v=\d+)?"/g,'/demo.css?v=5"').replace(/\/nav\.js(\?v=\d+)?"/g,'/nav.js?v=5"');
 if(h!==o)fs.writeFileSync(p,h);}}})(process.argv[2]||"static-demo/s");
